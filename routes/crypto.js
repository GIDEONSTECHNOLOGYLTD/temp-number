/**
 * Self-hosted crypto payment routes.
 *
 * No third-party processor. We generate unique crypto amounts per deposit,
 * monitor our own wallet addresses, and credit users when payments confirm.
 *
 * Flow:
 *   1. User calls POST /api/crypto/create { amountUSD, chain }
 *   2. We compute a unique crypto amount (USD amount + unique fraction)
 *   3. Return the receiving address + exact amount to send
 *   4. cryptoMonitor polls the chain, matches the amount, credits the user
 *   5. User calls GET /api/crypto/status/:txId to check progress
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { authenticateToken } = require('./auth');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const cryptoMonitor = require('../services/cryptoMonitor');
const { getRate, getPrices } = require('../services/cryptoPrices');
const { depositBonus } = require('../utils/pricing');
const { buildPaymentUri } = require('../utils/paymentUri');
const hdWallet = require('../services/crypto/hdWallet');
const QRCode = require('qrcode');
const winston = require('winston');

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.simple(),
  transports: [new winston.transports.Console()],
});

const router = express.Router();

// Minimum/maximum deposit amounts (USD)
const MIN_DEPOSIT_USD = 5;
const MAX_DEPOSIT_USD = 10000;

// Chain decimals (on-chain precision)
// BTC/LTC: 8 decimals (satoshis)
// ETH/BNB: 18 decimals (wei) but we display/use 8 for practical purposes
// USDT-TRC20: 6 decimals
const CHAIN_DECIMALS = {
  BTC: 8,
  ETH: 8,        // We use 8 decimals for display; on-chain is 18 but 8 is enough precision
  LTC: 8,
  USDT_TRC20: 6,
  BNB: 8,        // Same as ETH — 8 decimals display precision
  MATIC: 8,      // Same as ETH — 8 decimals display precision
};

// Unique fraction range: adds a random fraction to make each deposit unique.
// For small deposits, we need a larger range to avoid collisions.
// Strategy: use 0.1%-5% of base amount for uniqueness (still small USD impact)
function generateUniqueAmount(baseCryptoAmount, chain) {
  const decimals = CHAIN_DECIMALS[chain];
  const factor = Math.pow(10, decimals);

  // Base amount in smallest unit
  const baseUnits = Math.floor(baseCryptoAmount * factor);

  // Unique fraction: 0.1% to 5% of base amount
  // For $5 BTC (~10000 satoshis): 10-500 satoshis range = 491 possible values
  // For $100 BTC (~200000 satoshis): 200-10000 satoshis range = 9801 possible values
  const minFrac = Math.max(1, Math.floor(baseUnits * 0.001)); // 0.1%
  const maxFrac = Math.max(minFrac * 10, Math.floor(baseUnits * 0.05)); // 5% (min 10x minFrac)
  const frac = minFrac + Math.floor(Math.random() * (maxFrac - minFrac + 1));

  const totalUnits = baseUnits + frac;
  const cryptoAmount = totalUnits / factor;

  return {
    cryptoAmount,
    cryptoAmountStr: cryptoAmount.toFixed(decimals),
    uniqueFraction: frac,
  };
}

// Convert USD to crypto amount with unique fraction.
// Retries until the amount doesn't collide with any pending deposit on the
// same chain — a collision would credit the wrong user or strand a payment.
async function usdToCryptoUnique(usdAmount, chain) {
  const rate = await getRate(chain, { forPricing: true });
  if (!rate) throw new Error(`Exchange rate temporarily unavailable for ${chain} — please try again in a moment`);

  const tolerance = 0.000005;
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = generateUniqueAmount(usdAmount / rate, chain);
    const clash = await Transaction.findOne({
      type: 'deposit_pending',
      status: 'pending',
      'metadata.chain': chain,
      'metadata.expectedCryptoAmount': {
        $gte: candidate.cryptoAmount - tolerance,
        $lte: candidate.cryptoAmount + tolerance,
      },
    }).lean();
    if (!clash) return { ...candidate, rate };
  }
  throw new Error('Could not generate a unique deposit amount — please try again');
}

// ── Create crypto deposit ────────────────────────────────────────────────────
router.post('/create', authenticateToken, async (req, res) => {
  try {
    const { amount } = req.body;
    const chain = String(req.body.chain || '').toUpperCase();
    const paidUSD = parseFloat(amount);

    if (!Number.isFinite(paidUSD) || paidUSD < MIN_DEPOSIT_USD) {
      return res.status(400).json({ error: `Minimum deposit is $${MIN_DEPOSIT_USD}` });
    }
    if (paidUSD > MAX_DEPOSIT_USD) {
      return res.status(400).json({ error: `Maximum deposit is $${MAX_DEPOSIT_USD}` });
    }

    const supportedChains = cryptoMonitor.getConfiguredChains();
    if (!supportedChains.includes(chain)) {
      return res.status(400).json({
        error: `Chain ${chain} not configured. Available: ${supportedChains.join(', ') || 'none'}`,
      });
    }

    const user = await User.findById(req.userId).lean();
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Cap pending deposits per user — prevents spam-farming deposit requests
    const pendingCount = await Transaction.countDocuments({
      user_id: req.userId, type: 'deposit_pending', status: 'pending',
    });
    if (pendingCount >= 10) {
      return res.status(429).json({ error: 'Too many pending deposits. Wait for existing ones to confirm or expire.' });
    }

    const bonusUSD = depositBonus(paidUSD);
    const creditUSD = parseFloat((paidUSD + bonusUSD).toFixed(2));

    const { cryptoAmount, cryptoAmountStr, rate } = await usdToCryptoUnique(creditUSD, chain);

    // HD mode: derive a unique deposit address per transaction when the
    // chain's xpub is configured. Falls back to the shared env address.
    const useHD = hdWallet.isHDEnabled(chain);
    const staticAddress = process.env[`CRYPTO_${chain}_ADDRESS`];
    let address = staticAddress;
    let hdIndex = null;
    let hdGroup = null;

    const txId = uuidv4();
    const txData = {
      _id: txId,
      user_id: req.userId,
      type: 'deposit_pending',
      amount: creditUSD,
      currency: 'USD',
      description: '', // set after address is known
      status: 'pending',
      metadata: {
        chain,
        address: null,
        expectedCryptoAmount: cryptoAmount,
        paidUSD,
        bonusUSD,
        exchangeRate: rate,
      },
    };

    if (useHD) {
      hdGroup = hdWallet.groupFor(chain);
      // Allocate the next index for this xpub group. Index 0 is reserved —
      // it's the main platform address. Retry on duplicate-key races.
      for (let attempt = 0; attempt < 5; attempt++) {
        const last = await Transaction.findOne(
          { 'metadata.hdGroup': hdGroup, 'metadata.hdIndex': { $exists: true } },
          { 'metadata.hdIndex': 1 }
        ).sort({ 'metadata.hdIndex': -1 }).lean();
        hdIndex = (last?.metadata?.hdIndex ?? 0) + 1;
        address = hdWallet.deriveAddress(chain, hdIndex);
        txData.metadata.address = address;
        txData.metadata.hdIndex = hdIndex;
        txData.metadata.hdGroup = hdGroup;
        txData.description = `Crypto deposit pending - chain:${chain} hd:${hdGroup}/${hdIndex} expected:${cryptoAmountStr} ${chain} address:${address}`;
        try {
          await Transaction.create(txData);
          break;
        } catch (err) {
          if (err.code !== 11000 || attempt === 4) throw err;
          // duplicate hdIndex — another request grabbed it, retry
        }
      }
    } else {
      txData.metadata.address = staticAddress;
      txData.description = `Crypto deposit pending - chain:${chain} expected:${cryptoAmountStr} ${chain} address:${staticAddress}`;
      await Transaction.create(txData);
    }

    // Payment deep-link + QR. Only encode URI schemes that wallet scanners
    // actually parse (BIP-21 / EIP-681). Non-standard schemes (tron:, bnb:,
    // polygon:) and token deposits (USDT-TRC20) get the bare address —
    // the user enters the exact amount shown on screen.
    const URI_QR_CHAINS = new Set(['BTC', 'LTC', 'ETH']);
    const paymentUri = buildPaymentUri(chain, address, cryptoAmountStr);
    const qrPayload = URI_QR_CHAINS.has(chain) ? (paymentUri || address) : address;
    let qrDataUrl = null;
    try {
      qrDataUrl = await QRCode.toDataURL(qrPayload, {
        width: 256, margin: 1, color: { dark: '#000000', light: '#ffffff' },
      });
    } catch (_) { /* QR is a convenience — never fail the deposit over it */ }

    res.json({
      transactionId: txId,
      chain,
      address,
      amountUSD: creditUSD,
      paidUSD,
      bonusUSD,
      cryptoAmount: cryptoAmountStr,
      cryptoCurrency: chain,
      exchangeRate: rate,
      exchangeRateSource: 'market',
      paymentUri: URI_QR_CHAINS.has(chain) ? paymentUri : null,
      qrPrefillsAmount: URI_QR_CHAINS.has(chain) && !!paymentUri,
      qrDataUrl,
      status: 'pending',
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), // matches cleanupExpired window
      instructions: `Send exactly ${cryptoAmountStr} ${chain} to the address above. Do not send from an exchange — use a personal wallet. The exact amount is critical for matching.`,
    });
  } catch (error) {
    logger.error('Crypto create error:', error.stack || error);
    const friendly = /exchange rate|unique deposit amount/i.test(error.message || '');
    res.status(500).json({ error: friendly ? error.message : 'Failed to create crypto payment' });
  }
});

// ── Check crypto payment status ──────────────────────────────────────────────
router.get('/status/:txId', authenticateToken, async (req, res) => {
  try {
    const tx = await Transaction.findById(req.params.txId).lean();
    if (!tx || tx.user_id !== req.userId) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    res.json({
      transactionId: tx._id,
      status: tx.status,
      amount: tx.amount,
      currency: 'USD',
      description: tx.description,
      completedAt: tx.completed_at,
      chain: tx.metadata?.chain,
      expectedCryptoAmount: tx.metadata?.expectedCryptoAmount,
      address: tx.metadata?.address,
      exchangeRate: tx.metadata?.exchangeRate,
      confirmations: tx.metadata?.confirmations ?? null,
      confirmationsRequired: tx.metadata?.confirmationsRequired ?? null,
      seenTxid: tx.metadata?.seenTxid || null,
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch status' });
  }
});

// ── Manual txid submission (fallback if auto-detection fails) ────────────────
router.post('/submit-txid', authenticateToken, async (req, res) => {
  try {
    const { transactionId, txid } = req.body;
    if (!transactionId || !txid) {
      return res.status(400).json({ error: 'transactionId and txid are required' });
    }

    const tx = await Transaction.findById(transactionId);
    if (!tx || tx.user_id !== req.userId) {
      return res.status(404).json({ error: 'Transaction not found' });
    }
    if (tx.status !== 'pending') {
      return res.status(400).json({ error: `Transaction already ${tx.status}` });
    }

    // Verify the txid exists on-chain for this chain
    const chain = tx.metadata?.chain;
    if (!chain) {
      return res.status(400).json({ error: 'Transaction chain not found' });
    }

    // Check if txid is valid format for the chain
    const txidPatterns = {
      BTC: /^[a-fA-F0-9]{64}$/,
      ETH: /^0x[a-fA-F0-9]{64}$/,
      LTC: /^[a-fA-F0-9]{64}$/,
      USDT_TRC20: /^[a-fA-F0-9]{64}$/,
      BNB: /^0x[a-fA-F0-9]{64}$/,
      MATIC: /^0x[a-fA-F0-9]{64}$/,
    };

    if (!txidPatterns[chain]?.test(txid)) {
      return res.status(400).json({ error: `Invalid transaction ID format for ${chain}` });
    }

    // Mark as submitted — monitor will verify on next poll cycle
    tx.description += ` | user_txid:${txid}`;
    tx.metadata = tx.metadata || {};
    tx.metadata.userSubmittedTxid = txid;
    await tx.save();

    res.json({
      message: 'Transaction ID submitted. Our system will verify it on-chain shortly.',
      status: 'pending',
      estimatedTime: '1-5 minutes'
    });
  } catch (error) {
    logger.error('Crypto submit-txid error:', error.message);
    res.status(500).json({ error: 'Failed to submit transaction ID' });
  }
});

// ── List available crypto chains with live rates ─────────────────────────────
router.get('/chains', async (req, res) => {
  try {
    const supportedChains = cryptoMonitor.getConfiguredChains();
    const prices = await getPrices();
    const result = {};

    for (const chain of supportedChains) {
      const hd = hdWallet.isHDEnabled(chain);
      result[chain] = {
        address: process.env[`CRYPTO_${chain}_ADDRESS`],
        uniqueAddressPerDeposit: hd, // true = HD-derived address per deposit
        minDeposit: MIN_DEPOSIT_USD,
        exchangeRate: prices[chain] || null,
        decimals: CHAIN_DECIMALS[chain],
      };
    }

    res.json({ chains: result, supported: supportedChains });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch chains' });
  }
});

module.exports = router;
