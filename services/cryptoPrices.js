/**
 * Real-time crypto price feed using CoinGecko free API.
 * Caches prices for 60 seconds to avoid rate limits.
 */

const axios = require('axios');

// CoinGecko IDs for our supported chains
const COINGECKO_IDS = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  LTC: 'litecoin',
  BNB: 'binancecoin',
  MATIC: 'matic-network',
  USDT_TRC20: 'tether', // USDT ≈ $1, but we use CoinGecko for accuracy
};

let cache = { prices: {}, timestamp: 0 };
const CACHE_TTL = 60 * 1000; // 60 seconds

async function getPrices() {
  if (Date.now() - cache.timestamp < CACHE_TTL && Object.keys(cache.prices).length > 0) {
    return cache.prices;
  }

  try {
    const ids = Object.values(COINGECKO_IDS).join(',');
    const { data } = await axios.get(
      `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd`,
      { timeout: 10000 }
    );

    const prices = {};
    for (const [chain, cgId] of Object.entries(COINGECKO_IDS)) {
      prices[chain] = data[cgId]?.usd || null;
    }

    cache = { prices, timestamp: Date.now() };
    return prices;
  } catch (err) {
    console.error('CoinGecko price fetch failed:', err.message);
    // Return cached prices even if stale, or fallback
    return cache.prices;
  }
}

// Fallback rates if CoinGecko is down (updated periodically)
const FALLBACK_RATES = {
  BTC: 95000,
  ETH: 3500,
  LTC: 100,
  USDT_TRC20: 1,
  BNB: 600,
  MATIC: 0.5,
};

async function getRate(chain) {
  const prices = await getPrices();
  return prices[chain] || FALLBACK_RATES[chain];
}

module.exports = { getPrices, getRate, FALLBACK_RATES };
