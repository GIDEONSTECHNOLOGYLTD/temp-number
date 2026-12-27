// Dynamic pricing service — fetches real 5sim costs and adds margin.
// Ensures we never sell below cost. Margin = max(30%, $0.15) to stay competitive.

const axios = require('axios');
const { isoTo5sim } = require('../utils/countries');

const CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const priceCache = new Map(); // key: `${country}/${service}` → { price, qty, ts }

// Tiered margin: cheap countries are already protected by the $2 sell floor,
// so the percentage only binds on expensive markets — charge a bit more there
// where buyers expect premium pricing and absolute profit per sale is higher.
const MARGIN_PERCENT = 0.4;  // 40% markup
const PREMIUM_COST_THRESHOLD = 2.0; // cost ≥ $2 → premium market
const PREMIUM_MARGIN_PERCENT = 0.45; // 45% on expensive countries
const MIN_MARGIN = 0.15;     // minimum $0.15 profit per activation
// Hard floor on sell price — guarantees a minimum revenue per activation
// even on the cheapest countries. Override with MIN_ACTIVATION_PRICE_USD.
const MIN_SELL_PRICE = parseFloat(process.env.MIN_ACTIVATION_PRICE_USD || '2.00') || 2.00;

function marginFor(cost) {
  const pct = cost >= PREMIUM_COST_THRESHOLD ? PREMIUM_MARGIN_PERCENT : MARGIN_PERCENT;
  return Math.max(cost * pct, MIN_MARGIN);
}

async function getFiveSimPrice(countryIso, serviceId) {
  const fiveSimCountry = isoTo5sim(countryIso);
  if (!fiveSimCountry) return null;

  const cacheKey = `${fiveSimCountry}/${serviceId}`;
  const cached = priceCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL) return cached;

  try {
    const { data } = await axios.get(
      `https://5sim.net/v1/guest/products/${fiveSimCountry}/any`,
      { timeout: 10000 }
    );
    const product = data[serviceId];
    if (!product || !product.Price) {
      priceCache.set(cacheKey, { price: null, qty: 0, ts: Date.now() });
      return { price: null, qty: 0 };
    }
    const entry = { price: product.Price, qty: product.Qty || 0, ts: Date.now() };
    priceCache.set(cacheKey, entry);
    return entry;
  } catch (e) {
    return { price: null, qty: 0 };
  }
}

async function smsActivateCost(countryIso, serviceId) {
  try {
    const SmsActivateProvider = require('../providers/smsactivate');
    const sa = new SmsActivateProvider();
    if (sa.configured) {
      const p = await sa.getPrice(countryIso, serviceId);
      if (p && p.price) return p;
    }
  } catch (_) { /* SMS-Activate unreachable */ }
  return null;
}

async function getProviderCost(countryIso, serviceId) {
  // Fetch both providers in parallel — pick the cheapest IN-STOCK option.
  // 5sim is primary (usually cheapest); SMS-Activate covers countries 5sim
  // doesn't carry AND acts as fallback when 5sim shows zero stock.
  const [fiveSim, sa] = await Promise.all([
    getFiveSimPrice(countryIso, serviceId),
    smsActivateCost(countryIso, serviceId),
  ]);

  const options = [];
  if (fiveSim.price) options.push({ ...fiveSim, provider: 'fivesim' });
  if (sa) options.push({ ...sa, provider: 'smsactivate' });
  if (!options.length) return fiveSim; // { price: null, qty: 0 }

  // In-stock beats out-of-stock; among stocked options, cheapest wins.
  const stocked = options.filter(o => (o.qty || 0) > 0);
  const pool = stocked.length ? stocked : options;
  pool.sort((a, b) => a.price - b.price);
  return pool[0];
}

// Get our sell price for a service in a country
async function getSellPrice(countryIso, serviceId) {
  const cost = await getProviderCost(countryIso, serviceId);
  if (!cost.price) return null;

  const margin = marginFor(cost.price);
  // Floor: never sell below MIN_SELL_PRICE — protects margin on cheap
  // countries where 35% of a $0.10 cost would be a $0.05 profit.
  const sellPrice = Math.max(parseFloat((cost.price + margin).toFixed(2)), MIN_SELL_PRICE);

  return {
    cost: cost.price,
    sellPrice,
    margin,
    qty: cost.qty,
    provider: cost.provider,
    profitable: sellPrice > cost.price,
  };
}

// Get prices for all services in a country
async function getCountryPrices(countryIso) {
  const services = ['whatsapp', 'telegram', 'google', 'facebook', 'instagram',
    'twitter', 'discord', 'tiktok', 'snapchat', 'linkedin', 'uber',
    'airbnb', 'amazon', 'microsoft', 'apple'];

  const prices = {};
  await Promise.all(services.map(async (svc) => {
    const p = await getSellPrice(countryIso, svc);
    if (p) prices[svc] = p;
  }));
  return prices;
}

module.exports = { getSellPrice, getCountryPrices, getFiveSimPrice };
