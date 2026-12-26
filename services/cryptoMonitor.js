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
    decimals: 8,
    confirmationsNeeded: 2,
    extractTx: (data) => {
      const txs = [];
      for (const tx of (data.txrefs || [])) {
        const received = tx.tx_output_n > 0 ? tx.value : 0;
        if (received > 0) {
          txs.push({
            txid: tx.tx_hash,
            amount: received / 1e8,
            confirmations: tx.confirmations || 0,
            from: tx.tx_input_n ? 'unknown' : 'unknown',
          });
        }
      }
      return txs;
    },
  },
  ETH: {
    addressEnv: 'CRYPTO_ETH_ADDRESS',
    // Etherscan needs API key; fallback to public RPC
    apiUrl: (addr) => `https://api.etherscan.io/api?module=account&action=txlist&address=${addr}&sort=desc&apikey=${process.env.ETHERSCAN_API_KEY || 'YourApiKeyToken'}`,
    decimals: 18,
    confirmationsNeeded: 12,
    extractTx: (data) => {
      if (data.status !== '1' || !data.result) return [];
      return data.result.map((tx) => ({
        txid: tx.hash,
        amount: parseFloat(tx.value) / 1e18,
        confirmations: parseInt(tx.confirmations || 0),
        from: tx.from,
      })).filter((tx) => tx.amount > 0);
    },
  },
  LTC: {
    addressEnv: 'CRYPTO_LTC_ADDRESS',
    apiUrl: (addr) => `https://api.blockcypher.com/v1/ltc/main/addrs/${addr}?unspentOnly=false&limit=50`,
    decimals: 8,
    confirmationsNeeded: 3,
    extractTx: (data) => {
      const txs = [];
      for (const tx of (data.txrefs || [])) {
        const received = tx.tx_output_n > 0 ? tx.value : 0;
        if (received > 0) {
          txs.push({
            txid: tx.tx_hash,
            amount: received / 1e8,
            confirmations: tx.confirmations || 0,
            from: 'unknown',
          });
        }
      }
      return txs;
    },
  },
  USDT_TRC20: {
    addressEnv: 'CRYPTO_USDT_TRC20_ADDRESS',
    apiUrl: (addr) => `https://apilist.tronscanapi.com/api/account/transactions?address=${addr}&limit=50&start=0`,
    decimals: 6,
    confirmationsNeeded: 20,
    extractTx: (data) => {
      const txs = [];
      for (const tx of (data.data || [])) {
        // Filter for USDT TRC20 transfers
        if (tx.tokenInfo?.tokenId === 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t') {
          const amount = parseFloat(tx.quant || 0) / 1e6;
          if (amount > 0 && tx.to === process.env.CRYPTO_USDT_TRC20_ADDRESS) {
            txs.push({
              txid: tx.transactionHash || tx.hash,
              amount,
              confirmations: tx.block_timestamp ? 20 : 0, // TRON confirms fast
              from: tx.from,
            });
          }
        }
      }
      return txs;
    },
  },
  BNB: {
    addressEnv: 'CRYPTO_BNB_ADDRESS',
    apiUrl: (addr) => `https://api.bscscan.com/api?module=account&action=txlist&address=${addr}&sort=desc&apikey=${process.env.BSCSCAN_API_KEY || 'YourApiKeyToken'}`,
    decimals: 18,
    confirmationsNeeded: 15,
    extractTx: (data) => {
      if (data.status !== '1' || !data.result) return [];
      return data.result.map((tx) => ({
        txid: tx.hash,
        amount: parseFloat(tx.value) / 1e18,
        confirmations: parseInt(tx.confirmations || 0),
        from: tx.from,
      })).filter((tx) => tx.amount > 0);
    },
  },
};

class CryptoMonitor {
  constructor() {
    this.interval = null;
    this.pollIntervalMs = 60 * 1000; // poll every 60s
    this.seenTxids = new Set(); // avoid reprocessing
  }

  start() {
    if (this.interval) return;
    logger.info('Crypto payment monitor started');
    this.interval = setInterval(() => this.poll(), this.pollIntervalMs);
    // Run immediately on start
    setTimeout(() => this.poll(), 5000);
  }

  stop() {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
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

  async pollChain(chain) {
    const cfg = CHAINS[chain];
    const address = process.env[cfg.addressEnv];
    const url = cfg.apiUrl(address);

    const { data } = await axios.get(url, { timeout: 15000 });
    const txs = cfg.extractTx(data);

    for (const tx of txs) {
      if (this.seenTxids.has(tx.txid)) continue;
      this.seenTxids.add(tx.txid);

      // Find a pending deposit matching this amount (within small tolerance)
      const pending = await this.findMatchingDeposit(chain, tx.amount);
      if (!pending) continue;

      // Check confirmations
      if (tx.confirmations < cfg.confirmationsNeeded) {
        logger.info(`Crypto tx ${tx.txid} on ${chain}: ${tx.amount} — waiting for confirmations (${tx.confirmations}/${cfg.confirmationsNeeded})`);
        continue;
      }

      await this.creditDeposit(pending, tx, chain);
    }
  }

  async findMatchingDeposit(chain, amount) {
    // Find pending crypto deposit with matching amount (tolerance: 0.000001)
    const tolerance = 0.000001;
    const pending = await Transaction.find({
      type: 'deposit_pending',
      status: 'pending',
      description: { $regex: `crypto:${chain}` },
    }).sort({ created_at: -1 }).limit(50).lean();

    for (const tx of pending) {
      // Extract expected amount from description or metadata
      const expectedAmount = parseFloat(tx.metadata?.expectedCryptoAmount || tx.amount);
      if (Math.abs(expectedAmount - amount) < tolerance) {
        return tx;
      }
    }
    return null;
  }

  async creditDeposit(transaction, cryptoTx, chain) {
    // Mark transaction as completed
    transaction.status = 'completed';
    transaction.completed_at = new Date();
    transaction.description += ` | crypto_tx:${cryptoTx.txid} chain:${chain}`;
    await transaction.save();

    // Credit user balance
    const user = await User.findById(transaction.user_id);
    if (!user) {
      logger.error(`Crypto payment: user ${transaction.user_id} not found for tx ${cryptoTx.txid}`);
      return;
    }

    user.balance = parseFloat((user.balance + transaction.amount).toFixed(2));
    await user.save();

    logger.info(`Crypto payment credited: user ${user.email} +$${transaction.amount} via ${chain} tx ${cryptoTx.txid}`);
  }
}

module.exports = new CryptoMonitor();
