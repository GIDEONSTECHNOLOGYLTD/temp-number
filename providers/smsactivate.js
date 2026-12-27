const axios = require('axios');
const { getCountryName, getSupportedIsoCodes } = require('../utils/countries');

// SMS-Activate provider — fallback + coverage extension (Russia, China and
// ~200 countries that 5sim doesn't carry). Speaks the classic
// handler_api.php protocol — the same one our legacyApi exposes to clients.
//
// Country and service IDs are resolved at runtime via getCountries /
// getPrices and cached for 24h, so we never hardcode a table that can drift.
//
// Env:
//   SMSACTIVATE_API_KEY   — account API key (required to enable)
//   SMSACTIVATE_API_URL   — optional base-URL override (default below)

const DEFAULT_BASE = 'https://api.sms-activate.io/stubs/handler_api.php';

// Our service ids → SMS-Activate service codes (short names).
// Unknown services fall back to the raw service id.
const SERVICE_CODES = {
  whatsapp: 'wa',
  telegram: 'tg',
  google: 'go',
  facebook: 'fb',
  instagram: 'ig',
  twitter: 'tw',
  discord: 'ds',
  tiktok: 'tt',
  snapchat: 'sn',
  linkedin: 'li',
  uber: 'ub',
  airbnb: 'ag',
  amazon: 'am',
  microsoft: 'mm',
  apple: 'ap',
  netflix: 'nf',
  viber: 'vi',
  signal: 'sg',
  wechat: 'wb',
  whatsapp_business: 'wb',
};

// Name mismatches between our display names and SMS-Activate's eng names.
const NAME_ALIASES = {
  'united states': ['usa', 'united states of america', 'america'],
  'united kingdom': ['uk', 'great britain', 'britain', 'england'],
  'russia': ['russian federation'],
  'south korea': ['korea', 'korea republic of', 'republic of korea'],
  'north korea': [],
  'ivory coast': ["cote d'ivoire", 'côte d’ivoire'],
  'czech republic': ['czechia'],
  'turkey': ['turkiye', 'türkiye'],
  'bolivia': ['bolivia plurinational state of'],
  'venezuela': ['venezuela bolivarian republic of'],
  'tanzania': ['united republic of tanzania'],
  'iran': ['iran islamic republic of'],
  'syria': ['syrian arab republic'],
  'laos': ["lao people's democratic republic", 'lao pdr'],
  'vietnam': ['viet nam'],
  'brunei': ['brunei darussalam'],
  'macedonia': ['north macedonia'],
  'swaziland': ['eswatini'],
  'cape verde': ['cabo verde'],
  'east timor': ['timor-leste'],
  'moldova': ['moldova republic of'],
  'palestine': ['state of palestine'],
  'hong kong': ['hongkong'],
  'macau': ['macao'],
  'taiwan': ['taiwan province of china', 'province of china'],
};

function normalizeName(s) {
  return (s || '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

class SmsActivateProvider {
  constructor() {
    this.apiKey = process.env.SMSACTIVATE_API_KEY;
    this.baseUrl = process.env.SMSACTIVATE_API_URL || DEFAULT_BASE;
    this.name = 'smsactivate';
    this.numberCostUsd = 0.05;
    this.smsCostUsd = 0;
    this.maxPoolSize = Infinity;

    // Runtime caches
    this._countriesCache = null;   // { ts, engToId: Map, idToEng: Map }
    this._pricesCache = null;      // { ts, data }
    this._balanceCache = { balance: null, ts: 0 };
  }

  get configured() {
    return !!(this.apiKey && !this.apiKey.includes('your-'));
  }

  async call(action, params = {}) {
    const { data } = await axios.get(this.baseUrl, {
      params: { api_key: this.apiKey, action, ...params },
      timeout: 20000,
      responseType: 'text',
      transformResponse: [(d) => d], // keep raw text — API returns plain text
    });
    return String(data || '').trim();
  }

  // ── Catalog ──────────────────────────────────────────────────────────────

  async getCountries() {
    const CACHE_TTL = 24 * 60 * 60 * 1000;
    if (this._countriesCache && Date.now() - this._countriesCache.ts < CACHE_TTL) {
      return this._countriesCache;
    }

    const raw = await this.call('getCountries');
    let list;
    try {
      list = JSON.parse(raw);
    } catch {
      throw new Error(`SMS-Activate getCountries parse error: ${raw.slice(0, 120)}`);
    }
    if (!Array.isArray(list)) throw new Error('SMS-Activate getCountries returned non-array');

    const engToId = new Map();
    const idToEng = new Map();
    for (const c of list) {
      const eng = c.eng || c.name_en || c.name || '';
      if (c.id == null || !eng) continue;
      engToId.set(normalizeName(eng), c.id);
      idToEng.set(String(c.id), eng);
    }

    this._countriesCache = { ts: Date.now(), engToId, idToEng, list };
    return this._countriesCache;
  }

  // ISO code → SMS-Activate numeric country id (or null if unsupported)
  async countryIdFor(isoCode) {
    const { engToId } = await this.getCountries();
    const name = normalizeName(getCountryName(isoCode));
    if (engToId.has(name)) return engToId.get(name);
    for (const alias of NAME_ALIASES[name] || []) {
      const id = engToId.get(normalizeName(alias));
      if (id != null) return id;
    }
    return null;
  }

  // ISO code → does SMS-Activate carry this country at all?
  async supportsCountry(isoCode) {
    return (await this.countryIdFor(isoCode)) != null;
  }

  serviceCodeFor(serviceId) {
    return SERVICE_CODES[(serviceId || '').toLowerCase()] || (serviceId || '').toLowerCase();
  }

  // ── Pricing ──────────────────────────────────────────────────────────────

  // getPrices returns { "<countryId>": { "<serviceCode>": { cost, count } } }
  async getPrice(countryIso, serviceId) {
    const CACHE_TTL = 10 * 60 * 1000;
    if (!this._pricesCache || Date.now() - this._pricesCache.ts > CACHE_TTL) {
      const raw = await this.call('getPrices');
      this._pricesCache = { ts: Date.now(), data: JSON.parse(raw) };
    }
    const countryId = await this.countryIdFor(countryIso);
    if (countryId == null) return null;
    const svc = this.serviceCodeFor(serviceId);
    const entry = this._pricesCache.data?.[String(countryId)]?.[svc]
      || this._pricesCache.data?.[String(countryId)]?.[(serviceId || '').toLowerCase()];
    if (!entry) return null;
    return { price: parseFloat(entry.cost), qty: parseInt(entry.count || entry.physicalCount || 0), countryId };
  }

  // ── Balance ──────────────────────────────────────────────────────────────

  async getBalance() {
    if (this._balanceCache.balance != null && Date.now() - this._balanceCache.ts < 60000) {
      return { balance: this._balanceCache.balance, currency: 'USD' };
    }
    const text = await this.call('getBalance');
    const balance = parseFloat(String(text).replace('ACCESS_BALANCE:', ''));
    if (Number.isNaN(balance)) throw new Error(`SMS-Activate balance error: ${text}`);
    this._balanceCache = { balance, ts: Date.now() };
    return { balance, currency: 'USD' };
  }

  // ── Orders ───────────────────────────────────────────────────────────────

  async acquireNumber(countryId, excludedNumbers = [], serviceId = 'whatsapp', opts = {}) {
    const saCountry = await this.countryIdFor(countryId);
    if (saCountry == null) throw new Error(`Country ${countryId} not supported by SMS-Activate`);
    const service = this.serviceCodeFor(serviceId);

    const text = await this.call('getNumber', { service, country: saCountry });
    // ACCESS_NUMBER:<activationId>:<phone>
    if (!text.startsWith('ACCESS_NUMBER')) {
      const errMap = {
        NO_NUMBERS: 'No numbers available for this service/country',
        NO_BALANCE: 'SMS-Activate account has insufficient funds',
        BAD_SERVICE: `Unknown service code: ${service}`,
        BAD_COUNTRY: `Unknown country id: ${saCountry}`,
        BAD_KEY: 'SMS-Activate API key invalid',
      };
      throw new Error(errMap[text] || `SMS-Activate error: ${text}`);
    }
    const [, orderId, phone] = text.split(':');
    if (!orderId || !phone) throw new Error('SMS-Activate returned malformed response');
    return {
      number: phone.startsWith('+') ? phone : `+${phone}`,
      provider: this.name,
      providerOrderId: orderId,
      costUsd: null,
    };
  }

  // Normalized to the same shape as FiveSimProvider.checkOrder:
  // { status: 'PENDING'|'RECEIVED'|'CANCELED', code, text, sender }
  async checkOrder(orderId) {
    const text = await this.call('getStatus', { id: orderId });
    if (text.startsWith('STATUS_OK')) {
      const code = text.includes(':') ? text.split(':').slice(1).join(':') : null;
      return { status: 'RECEIVED', code, text: code ? `Your code: ${code}` : text, sender: null };
    }
    if (text === 'STATUS_CANCEL') return { status: 'CANCELED', code: null, text: 'Order cancelled/expired', sender: null };
    if (text === 'NO_ACTIVATION') return { status: 'CANCELED', code: null, text: 'Order not found', sender: null };
    // STATUS_WAIT_RETRY:<code> = SMS arrived but flagged for retry — the code
    // is real, deliver it rather than dropping it.
    if (text.startsWith('STATUS_WAIT_RETRY')) {
      const code = text.includes(':') ? text.split(':').slice(1).join(':') : null;
      if (code) return { status: 'RECEIVED', code, text: `Your code: ${code}`, sender: null };
    }
    // STATUS_WAIT_CODE / STATUS_WAIT_RESEND / STATUS_WAIT_RETRY
    return { status: 'PENDING', code: null, text: null, sender: null };
  }

  async cancelOrder(orderId) {
    await this.call('setStatus', { id: orderId, status: 8 });
  }

  async finishOrder(orderId) {
    await this.call('setStatus', { id: orderId, status: 6 });
  }

  async banOrder(orderId) {
    await this.call('setStatus', { id: orderId, status: 8 }).catch(() => {});
  }

  // No owned pool
  async listOwnedNumbers() { return []; }
  async getUsage() { return { records: [], total: 0 }; }
  async release() {}
}

module.exports = SmsActivateProvider;
