/**
 * Crypto payment monitoring service.
 *
 * Polls blockchain APIs for incoming transactions to our receiving addresses.
 * Matches payments to pending deposits using the unique-amount method:
 *   - Each deposit request gets a unique fractional amount (e.g. 0.00123456 BTC)
 *   - When a transaction arrives with that exact amount, we credit the user.
 *
 * This avoids needing per-user addresses or payment IDs/memos.
 *
 * Supported chains: BTC, ETH, LTC, USDT (TRC20), BNB.
 * Each chain has its own free public API for address transaction history.
 */

const axios = require('axios');
const { v4: uuidv4 } = require('uuid');
const Transaction = require('../models/Transaction');
const User = require('../models/User');
const winston = require('winston');

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.simple(),
  transports: [new winston.transports.Console()],
});

// ── Chain configs ────────────────────────────────────────────────────────────
const CHAINS = {
  BTC: {
    addressEnv: 'CRYPTO_BTC_ADDRESS',
    apiUrl: (addr) => `https://api.blockcypher.com/v1/btc/main/addrs/${addr}?unspentOnly=false&limit=50`,
    // BlockCypher txrefs carry block_height, not a confirmations count —
    // we fetch the chain tip to compute confirmations ourselves.
    tipUrl: 'https://api.blockcypher.com/v1/btc/main',
    decimals: 8,
    confirmationsNeeded: 2,
    extractTx: (data, ctx) => {
      const txs = [];
      for (const tx of (data.txrefs || [])) {
        // tx_output_n >= 0 means THIS address received in that output.
        // Index 0 is valid — the old "> 0" check silently dropped the most
        // common payment position (first output of a tx).
        const received = tx.tx_output_n >= 0 ? tx.value : 0;
        if (received > 0) {
          const confirmations = tx.block_height && ctx.tipHeight
            ? ctx.tipHeight - tx.block_height + 1
            : 0;
          txs.push({
            txid: tx.tx_hash,
            // Unique per output — one tx can pay us in multiple outputs
            ref: `${tx.tx_hash}:${tx.tx_output_n}`,
            amount: received / 1e8,
            confirmations,
            from: 'unknown',
          });
        }
      }
      return txs;
    },
  },
  ETH: {
    addressEnv: 'CRYPTO_ETH_ADDRESS',
    apiUrl: (addr) => `https://api.etherscan.io/api?module=account&action=txlist&address=${addr}&sort=desc&apikey=${process.env.ETHERSCAN_API_KEY || ''}`,
    // No-key fallback — Blockscout exposes an Etherscan-compatible API
    fallbackApiUrl: (addr) => `https://eth.blockscout.com/api?module=account&action=txlist&address=${addr}&sort=desc`,
    decimals: 18,
    confirmationsNeeded: 12,
    extractTx: (data, ctx) => {
      if (data.status !== '1' || !data.result) return [];
      const ours = (ctx.address || '').toLowerCase();
      return data.result
        .filter((tx) => (tx.to || '').toLowerCase() === ours)
        .map((tx) => ({
          txid: tx.hash,
          amount: parseFloat(tx.value) / 1e18,
          confirmations: parseInt(tx.confirmations || 0),
          from: tx.from,
        }))
        .filter((tx) => tx.amount > 0);
    },
  },
  LTC: {
    addressEnv: 'CRYPTO_LTC_ADDRESS',
    apiUrl: (addr) => `https://api.blockcypher.com/v1/ltc/main/addrs/${addr}?unspentOnly=false&limit=50`,
    tipUrl: 'https://api.blockcypher.com/v1/ltc/main',
    decimals: 8,
    confirmationsNeeded: 3,
    extractTx: (data, ctx) => {
      const txs = [];
      for (const tx of (data.txrefs || [])) {
        const received = tx.tx_output_n >= 0 ? tx.value : 0;
        if (received > 0) {
          const confirmations = tx.block_height && ctx.tipHeight
            ? ctx.tipHeight - tx.block_height + 1
            : 0;
          txs.push({
            txid: tx.tx_hash,
            ref: `${tx.tx_hash}:${tx.tx_output_n}`,
            amount: received / 1e8,
            confirmations,
            from: 'unknown',
          });
        }
      }
      return txs;
    },
  },
  USDT_TRC20: {
    addressEnv: 'CRYPTO_USDT_TRC20_ADDRESS',
    // TronGrid official API for TRC20 token transfers
    apiUrl: (addr) => `https://api.trongrid.io/v1/accounts/${addr}/transactions/trc20?limit=50&only_confirmed=true`,
    decimals: 6,
    confirmationsNeeded: 20,
    extractTx: (data, ctx) => {
      const USDT_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
      const txs = [];
      const ourAddress = ctx.address;
      for (const tx of (data.data || [])) {
        const contract = tx.token_info?.address || tx.contract_address;
        const to = tx.to;
        const from = tx.from;
        const amount = parseFloat(tx.value || 0) / 1e6;

        if (contract === USDT_CONTRACT && to === ourAddress && amount > 0) {
          txs.push({
            txid: tx.transaction_id,
            amount,
            confirmations: 20, // TronGrid only returns confirmed txs
            from,
          });
        }
      }
      return txs;
    },
  },
  BNB: {
    addressEnv: 'CRYPTO_BNB_ADDRESS',
    apiUrl: (addr) => `https://api.bscscan.com/api?module=account&action=txlist&address=${addr}&sort=desc&apikey=${process.env.BSCSCAN_API_KEY || ''}`,
    // Routescan offers a free Etherscan-compatible API — no key needed
    fallbackApiUrl: (addr) => `https://api.routescan.io/v2/network/mainnet/evm/56/etherscan/api?module=account&action=txlist&address=${addr}&sort=desc`,
    decimals: 18,
    confirmationsNeeded: 15,
    extractTx: (data, ctx) => {
      if (data.status !== '1' || !data.result) return [];
      const ours = (ctx.address || '').toLowerCase();
      return data.result
        .filter((tx) => (tx.to || '').toLowerCase() === ours)
        .map((tx) => ({
          txid: tx.hash,
          amount: parseFloat(tx.value) / 1e18,
          confirmations: parseInt(tx.confirmations || 0),
          from: tx.from,
        }))
        .filter((tx) => tx.amount > 0);
    },
  },
  MATIC: {
    addressEnv: 'CRYPTO_MATIC_ADDRESS',
    apiUrl: (addr) => `https://api.polygonscan.com/api?module=account&action=txlist&address=${addr}&sort=desc&apikey=${process.env.POLYGONSCAN_API_KEY || ''}`,
    fallbackApiUrl: (addr) => `https://api.routescan.io/v2/network/mainnet/evm/137/etherscan/api?module=account&action=txlist&address=${addr}&sort=desc`,
    decimals: 18,
    confirmationsNeeded: 50,
    extractTx: (data, ctx) => {
      if (data.status !== '1' || !data.result) return [];
      const ours = (ctx.address || '').toLowerCase();
      return data.result
        .filter((tx) => (tx.to || '').toLowerCase() === ours)
        .map((tx) => ({
          txid: tx.hash,
          amount: parseFloat(tx.value) / 1e18,
          confirmations: parseInt(tx.confirmations || 0),
          from: tx.from,
        }))
        .filter((tx) => tx.amount > 0);
    },
  },
};

class CryptoMonitor {
  constructor() {
    this.interval = null;
    this.pollIntervalMs = 60 * 1000; // poll every 60s
    this.seenTxids = new Set(); // avoid reprocessing
    this.cleanupInterval = null;
  }

  start() {
    if (this.interval) return;
    logger.info('Crypto payment monitor started');
    this.interval = setInterval(() => this.poll(), this.pollIntervalMs);
    // Run immediately on start
    setTimeout(() => this.poll(), 5000);

    // Cleanup expired deposits every 5 minutes
    this.cleanupInterval = setInterval(() => this.cleanupExpired(), 5 * 60 * 1000);
    setTimeout(() => this.cleanupExpired(), 10000);
  }

  stop() {
    if (this.interval) clearInterval(this.interval);
    if (this.cleanupInterval) clearInterval(this.cleanupInterval);
    this.interval = null;
    this.cleanupInterval = null;
  }

  // Expire pending AUTO-CRYPTO deposits older than 24 hours.
  // Only touches deposits that carry metadata.chain (created by /api/crypto/create).
  // Manual deposit requests and NOWPayments deposits share type 'deposit_pending'
  // but have no metadata.chain — they must NOT be auto-expired (admin reviews them).
  async cleanupExpired() {
    try {
      const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000); // 24 hours ago
      const result = await Transaction.updateMany(
        {
          type: 'deposit_pending',
          status: 'pending',
          'metadata.chain': { $exists: true },
          created_at: { $lt: cutoff },
        },
        {
          $set: {
            status: 'expired',
            description: 'Deposit expired — payment not received within 24 hours',
          },
        }
      );
      if (result.modifiedCount > 0) {
        logger.info(`Crypto cleanup: expired ${result.modifiedCount} old pending deposits`);
      }
    } catch (err) {
      logger.error('Crypto cleanup error:', err.message);
    }
  }

  getConfiguredChains() {
    return Object.keys(CHAINS).filter((chain) => {
      const addr = process.env[CHAINS[chain].addressEnv];
      return addr && addr.length > 10;
    });
  }

  async poll() {
    for (const chain of this.getConfiguredChains()) {
      try {
        await this.pollChain(chain);
      } catch (err) {
        logger.error(`Crypto poll error (${chain}):`, err.message);
      }
    }
  }

  // All addresses we must watch on a chain: the main env address plus every
  // address assigned to a live pending deposit (HD-derived per-deposit
  // addresses). Capped to bound API call volume.
  async getWatchAddresses(chain, mainAddr) {
    const addrs = new Set(mainAddr ? [mainAddr] : []);
    try {
      const maxWatch = parseInt(process.env.HD_WATCH_MAX || '50', 10);
      const depositAddrs = await Transaction.distinct('metadata.address', {
        type: 'deposit_pending',
        status: 'pending',
        'metadata.chain': chain,
        'metadata.address': { $exists: true, $ne: mainAddr || null },
        created_at: { $gt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
      });
      for (const a of depositAddrs.slice(0, maxWatch)) if (a) addrs.add(a);
    } catch (err) {
      logger.error(`getWatchAddresses(${chain}):`, err.message);
    }
    return [...addrs];
  }

  async pollChain(chain) {
    const cfg = CHAINS[chain];
    const mainAddress = process.env[cfg.addressEnv];
    const watchAddresses = await this.getWatchAddresses(chain, mainAddress);
    if (watchAddresses.length === 0) return;

    // For UTXO chains (BTC/LTC) fetch the tip height so extractTx can
    // compute real confirmation counts from block_height.
    let tipHeight = null;
    if (cfg.tipUrl) {
      try {
        const { data: tip } = await axios.get(cfg.tipUrl, { timeout: 15000 });
        tipHeight = tip.latest_block?.height || tip.height || null;
      } catch (e) {
        logger.warn(`Tip height fetch failed for ${chain}: ${e.message}`);
      }
    }

    const allTxs = [];
    for (const address of watchAddresses) {
      // Fetch tx history — try primary explorer, fall back to the no-key
      // compatible endpoint when the primary rejects (missing/invalid API key).
      // Etherscan-family APIs signal key errors as { status:'0', result:'<string>' }.
      const url = cfg.apiUrl(address);
      const urls = [url];
      if (cfg.fallbackApiUrl) urls.push(cfg.fallbackApiUrl(address));
      let data = null;
      for (const u of urls) {
        try {
          const res = await axios.get(u, { timeout: 15000 });
          const d = res.data;
          const isApiError = d && typeof d === 'object' && d.status === '0' && typeof d.result === 'string';
          if (!isApiError) { data = d; break; }
          logger.warn(`Explorer rejected ${chain} query (${d.result?.slice(0, 60)}) — trying fallback`);
        } catch (e) {
          logger.warn(`Explorer fetch failed for ${chain}: ${e.message}`);
        }
      }
      if (data == null) {
        logger.error(`All explorers failed for ${chain}/${address} — skipping this address`);
        continue;
      }
      const txs = cfg.extractTx(data, { address, tipHeight });
      for (const tx of txs) tx.address = address;
      allTxs.push(...txs);
    }

    for (const tx of allTxs) {
      const dedupeKey = tx.ref || tx.txid;
      if (this.seenTxids.has(dedupeKey)) continue;

      // Find a pending deposit matching this payment's address + amount
      const pending = await this.findMatchingDeposit(chain, tx.amount, tx.address);
      if (!pending) {
        // No deposit expects this payment — log loudly so support can
        // manually credit over/underpayments. Amounts are unique per
        // deposit, so it can never match a future one either.
        logger.warn(`UNMATCHED crypto tx ${tx.txid} on ${chain}: ${tx.amount} to ${tx.address} — no pending deposit matched. May be an over/underpayment needing manual review.`);
        this.seenTxids.add(dedupeKey);
        continue;
      }

      // Check confirmations — do NOT mark seen yet, or the tx would be
      // skipped forever once it confirms.
      if (tx.confirmations < cfg.confirmationsNeeded) {
        logger.info(`Crypto tx ${tx.txid} on ${chain}: ${tx.amount} — waiting for confirmations (${tx.confirmations}/${cfg.confirmationsNeeded})`);
        // Surface progress to the user via /api/crypto/status
        Transaction.updateOne(
          { _id: pending._id, status: 'pending' },
          {
            $set: {
              'metadata.seenTxid': tx.txid,
              'metadata.confirmations': tx.confirmations,
              'metadata.confirmationsRequired': cfg.confirmationsNeeded,
            },
          }
        ).catch(() => {});
        continue;
      }

      await this.creditDeposit(pending, tx, chain);
      this.seenTxids.add(dedupeKey);
      // Cap the set — it grows forever otherwise (memory leak on busy chains)
      if (this.seenTxids.size > 10000) {
        const first = this.seenTxids.values().next().value;
        this.seenTxids.delete(first);
      }
    }

    // Also check user-submitted txids that might not match by amount
    await this.checkSubmittedTxids(chain, allTxs);
  }

  // Verify user-submitted txids that didn't match by amount.
  // SECURITY: the tx must pay THIS deposit's address AND roughly its
  // expected amount — otherwise anyone could submit a stranger's txid
  // and claim free credit.
  async checkSubmittedTxids(chain, chainTxs) {
    try {
      const pending = await Transaction.find({
        type: 'deposit_pending',
        status: 'pending',
        'metadata.chain': chain,
        'metadata.userSubmittedTxid': { $exists: true, $ne: null },
      }).lean();

      for (const dep of pending) {
        const submittedTxid = dep.metadata.userSubmittedTxid;
        const chainTx = chainTxs.find(t => t.txid === submittedTxid);
        if (!chainTx) continue;

        // Must be a payment TO this deposit's address
        if (dep.metadata?.address && chainTx.address && chainTx.address !== dep.metadata.address) {
          logger.warn(`Submitted txid ${submittedTxid} pays ${chainTx.address}, not deposit address ${dep.metadata.address} — rejected`);
          continue;
        }
        // Amount must cover the expected crypto amount (small tolerance)
        const expected = parseFloat(dep.metadata?.expectedCryptoAmount || 0);
        const tolerance = { BTC: 0.000005, LTC: 0.000005, ETH: 0.000005, BNB: 0.000005, MATIC: 0.000005, USDT_TRC20: 0.005 }[chain] || 0.000005;
        if (expected > 0 && chainTx.amount < expected - tolerance) {
          logger.warn(`Submitted txid ${submittedTxid} amount ${chainTx.amount} < expected ${expected} — rejected`);
          continue;
        }

        const cfg = CHAINS[chain];
        if (chainTx.confirmations >= cfg.confirmationsNeeded) {
          logger.info(`User-submitted txid verified: ${submittedTxid} for deposit ${dep._id}`);
          await this.creditDeposit(dep, chainTx, chain);
        }
      }
    } catch (err) {
      logger.error('checkSubmittedTxids error:', err.message);
    }
  }

  async findMatchingDeposit(chain, amount, address) {
    // Tolerance absorbs float/rounding error only — payments are matched by
    // EXACT expected amount, so underpayment beyond this never credits and
    // overpayment always does (user can't lose funds by sending extra).
    const tolerances = {
      BTC: 0.000005,     // 500 satoshis
      ETH: 0.000005,
      LTC: 0.000005,
      USDT_TRC20: 0.005, // half a cent
      BNB: 0.000005,
      MATIC: 0.000005,
    };
    const tolerance = tolerances[chain] || 0.000005;
    if (!address) return null; // never match without knowing our receiving address

    // Find pending crypto deposits for this chain
    // Oldest first — deposits closest to expiry get first claim on a payment.
    // Limit raised: >50 pending deposits on one chain would otherwise make
    // older deposits unmatchable.
    const pending = await Transaction.find({
      type: 'deposit_pending',
      status: 'pending',
      'metadata.chain': chain,
    }).sort({ created_at: 1 }).limit(200).lean();

    let best = null;
    for (const tx of pending) {
      const expectedAddress = tx.metadata?.address;
      const expectedAmount = parseFloat(tx.metadata?.expectedCryptoAmount || 0);
      if (!expectedAddress || !expectedAmount) continue;

      // Address MUST match — amount-only matching could credit the wrong
      // user when two pending deposits have similar amounts (birthday-paradox
      // collisions are realistic at $5 deposits).
      if (expectedAddress !== address) continue;

      // Credit when received >= expected - tolerance. Overpayments credit
      // fully; small underpayments within tolerance also credit (wallet
      // rounding), larger underpayments never match → user can claim support.
      if (amount >= expectedAmount - tolerance) {
        // All users share one address per chain, so amounts disambiguate.
        // Pick the CLOSEST expected amount — an exact/near-exact match beats
        // an overpayment match against a different pending deposit.
        const diff = Math.abs(amount - expectedAmount);
        if (!best || diff < best.diff) best = { tx, diff };
      }
    }
    return best ? best.tx : null;
  }

  async creditDeposit(transaction, cryptoTx, chain) {
    // Atomically claim the deposit — the match query returns lean objects,
    // and this prevents double-crediting from concurrent polls or an
    // admin manually confirming at the same time.
    const claimed = await Transaction.findOneAndUpdate(
      { _id: transaction._id, status: 'pending' },
      {
        $set: {
          status: 'completed',
          completed_at: new Date(),
          description: `${transaction.description || ''} | crypto_tx:${cryptoTx.txid} chain:${chain}`.trim(),
        },
      },
      { new: true }
    );
    if (!claimed) return; // already credited/rejected/expired

    // Credit user balance (atomic increment; round to cents)
    const user = await User.findOneAndUpdate(
      { _id: transaction.user_id },
      [
        { $set: { balance: { $round: [{ $add: ['$balance', transaction.amount] }, 2] } } },
      ],
      { new: true }
    );
    if (!user) {
      // Revert the claim so the deposit stays pending and shows up in the
      // admin Deposits page — funds arrived but couldn't be credited.
      logger.error(`Crypto payment ORPHANED: user ${transaction.user_id} not found for tx ${cryptoTx.txid} — deposit ${transaction._id} left pending for manual review`);
      await Transaction.updateOne(
        { _id: transaction._id },
        { $set: { status: 'pending' } }
      ).catch(() => {});
      return;
    }

    logger.info(`Crypto payment credited: user ${user.email} +$${transaction.amount} via ${chain} tx ${cryptoTx.txid}`);
  }
}

module.exports = new CryptoMonitor();
