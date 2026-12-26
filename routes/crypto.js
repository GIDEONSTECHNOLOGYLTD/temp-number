/**
 * Self-hosted crypto payment routes.
 *
 * No third-party processor. We generate unique crypto amounts per deposit,
 * monitor our own wallet addresses, and credit users when payments confirm.
 *
 * Flow:
 *   1. User calls POST /api/crypto/create { amountUSD, chain }
 *   2. We compute a unique crypto amount (USD amount + random fraction)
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
const { depositBonus } = require('../utils/pricing');
const winston = require('winston');

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.simple(),
  transports: [new winston.transports.Console()],
});

const router = express.Router();

// Crypto/USD exchange rates (simplified — in production use a price API)
// These are fallback rates; ideally fetch from CoinGecko/CoinPaprika
const FALLBACK_RATES = {
  BTC: 95000,      // 1 BTC = $95,000
  ETH: 3500,       // 1 ETH = $3,500
  LTC: 100,        // 1 LTC = $100
  USDT_TRC20: 1,   // 1 USDT = $1
  BNB: 600,        // 1 BNB = $600
};

// Minimum/maximum deposit amounts
const MIN_DEPOSIT_USD = 5;
const MAX_DEPOSIT_USD = 10000;

// Unique fraction generator: adds 0.000001–0.000999 to make each deposit unique
function uniqueFraction() {
  return Math.floor(Math.random() * 999) + 1; // 1–999
}

// Convert USD to crypto amount with unique fraction
function usdToCrypto(usdAmount, chain) {
  const rate = FALLBACK_RATES[chain];
  if (!rate) throw new Error(`Unsupported chain: ${chain}`);
  const base = usdAmount / rate;
  const decimals = chain === 'USDT_TRC20' ? 6 : (chain === 'ETH' || chain === 'BNB' ? 8 : 8);
  const factor = Math.pow(10, decimals);
  const baseUnits = Math.floor(base * factor);
  const frac = uniqueFraction() % factor; // add unique fraction
  const totalUnits = baseUnits + frac;
  return {
    cryptoAmount: totalUnits / factor,
    cryptoAmountStr: (totalUnits / factor).toFixed(decimals),
  };
}

// ── Create crypto deposit ────────────────────────────────────────────────────
router.post('/create', authenticateToken, async (req, res) => {
  try {
    const { amount, chain } = req.body;

    if (!amount || amount < MIN_DEPOSIT_USD) {
      return res.status(400).json({ error: `Minimum deposit is $${MIN_DEPOSIT_USD}` });
    }
    if (amount > MAX_DEPOSIT_USD) {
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

    const paidUSD = parseFloat(amount);
    const bonusUSD = depositBonus(paidUSD);
    const creditUSD = parseFloat((paidUSD + bonusUSD).toFixed(2));

    const { cryptoAmount, cryptoAmountStr } = usdToCrypto(creditUSD, chain);
    const address = process.env[`CRYPTO_${chain}_ADDRESS`];

    const txId = uuidv4();

    // Create pending transaction
    await Transaction.create({
      _id: txId,
      user_id: req.userId,
      type: 'deposit_pending',
      amount: creditUSD,
      currency: 'USD',
      description: `Crypto deposit pending - chain:${chain} expected:${cryptoAmountStr} ${chain} address:${address}`,
      status: 'pending',
      metadata: {
        chain,
        address,
        expectedCryptoAmount: cryptoAmount,
        paidUSD,
        bonusUSD,
      },
    });

    res.json({
      transactionId: txId,
      chain,
      address,
      amountUSD: creditUSD,
      paidUSD,
      bonusUSD,
      cryptoAmount: cryptoAmountStr,
      cryptoCurrency: chain,
      exchangeRate: FALLBACK_RATES[chain],
      status: 'pending',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(), // 1 hour
      instructions: `Send exactly ${cryptoAmountStr} ${chain} to the address above. Do not send from an exchange — use a personal wallet. The exact amount is critical for matching.`,
    });
  } catch (error) {
    logger.error('Crypto create error:', error.message);
    res.status(500).json({ error: 'Failed to create crypto payment' });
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
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch status' });
  }
});

// ── List available crypto chains ─────────────────────────────────────────────
router.get('/chains', (req, res) => {
  const supportedChains = cryptoMonitor.getConfiguredChains();
  const chains = Object.keys(cryptoMonitor.constructor.prototype.constructor.name === 'CryptoMonitor' ? {} : {});
  // Return configured chains with their info
  const result = {};
  for (const chain of supportedChains) {
    result[chain] = {
      address: process.env[`CRYPTO_${chain}_ADDRESS`],
      minDeposit: MIN_DEPOSIT_USD,
      exchangeRate: FALLBACK_RATES[chain],
    };
  }
  res.json({ chains: result, supported: supportedChains });
});

module.exports = router;
