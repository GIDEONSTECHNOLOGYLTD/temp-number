const axios = require('axios');
const { isoTo5sim, getCountryName, getSupportedIsoCodes } = require('../utils/countries');

// 5sim.net provider — non-VoIP (SIM-backed) numbers, accepted by WhatsApp/Telegram/Google.
// Unlike Twilio there is no owned number pool and no webhooks:
// each activation = one order, and order status is polled (see services/lifecycle.js).
//
// Supports both 5sim key protocols, auto-detected from the key format:
//  - "5SIM protocol" key (JWT, starts with eyJ): REST API at 5sim.net/v1/user/*
//    with Bearer auth. Supports voice-call orders (voice=1) and order ban/finish.
//  - "API1 protocol" key (deprecated, ~32 hex chars): SMS-Activate-compatible
//    handler at api1.5sim.net/stubs/handler_api.php. SMS only — no voice calls.
class FiveSimProvider {
  constructor() {
    this.apiKey = process.env.FIVESIM_API_KEY;
    this.restBaseUrl = 'https://5sim.net/v1';
    this.api1BaseUrl = 'https://api1.5sim.net/stubs/handler_api.php';
    // Stored on Activation.provider — must match providerByName() keys and
    // the lifecycle poller's provider list ('fivesim', not '5sim').
    this.name = 'fivesim';
    this.numberCostUsd = 0.02; // varies by country/product; ~$0.014–0.10 typical
    this.smsCostUsd = 0;       // code included in activation price
    this.maxPoolSize = Infinity;
    // Country mapping moved to utils/countries.js — supports all 153 5sim countries
  }

  get configured() {
    return !!(this.apiKey && !this.apiKey.includes('your-'));
  }

  // eyJ... = JWT = 5SIM protocol; anything else (hex) = API1 protocol
  get protocol() {
    return this.apiKey && this.apiKey.startsWith('eyJ') ? 'rest' : 'api1';
  }

  get headers() {
    return { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' };
  }

  countryFor(cc) {
    const c = isoTo5sim(cc);
    if (!c) throw new Error(`Country ${cc} not supported by 5sim`);
    return c;
  }

  // List all supported countries with display names
  getSupportedCountries() {
    return getSupportedIsoCodes().map(iso => ({
      code: iso,
      name: getCountryName(iso),
      fiveSimName: isoTo5sim(iso),
    }));
  }

  // 5sim product names match our service ids for the main platforms
  productFor(serviceId) {
    return (serviceId || '').toLowerCase();
  }

  async acquireNumber(countryId, excludedNumbers = [], serviceId = 'whatsapp', opts = {}) {
    return this.protocol === 'rest'
      ? this._acquireRest(countryId, serviceId, opts)
      : this._acquireApi1(countryId, serviceId, opts);
  }

  async _acquireRest(countryId, serviceId, opts = {}) {
    const country = this.countryFor(countryId);
    const product = this.productFor(serviceId);
    const params = {};
    if (opts.channel === 'call') params.voice = '1';
    if (opts.maxPrice) params.maxPrice = opts.maxPrice;

    const { data } = await axios.get(
      `${this.restBaseUrl}/user/buy/activation/${country}/any/${product}`,
      { headers: this.headers, params }
    );
    // Buy returns an Order object; be tolerant of wrapped responses
    const order = data?.order || data;
    if (!order || !order.phone) throw new Error('5sim returned no number');
    return {
      number: order.phone.startsWith('+') ? order.phone : `+${order.phone}`,
      provider: this.name,
      providerOrderId: String(order.id),
      costUsd: order.price
    };
  }

  async _acquireApi1(countryId, serviceId, opts = {}) {
    if (opts.channel === 'call') {
      throw new Error('Voice-call verification requires a 5SIM-protocol API key (the deprecated API1 key is SMS-only)');
    }
    const country = this.countryFor(countryId);
    const service = this.productFor(serviceId);
    const { data } = await axios.get(this.api1BaseUrl, {
      params: { api_key: this.apiKey, action: 'getNumber', service, country }
    });
    // ACCESS_NUMBER:<orderId>:<phone>
    const text = String(data || '').trim();
    if (!text.startsWith('ACCESS_NUMBER')) throw new Error(`5sim API1 error: ${text}`);
    const [, orderId, phone] = text.split(':');
    if (!orderId || !phone) throw new Error('5sim API1 returned malformed number response');
    return {
      number: phone.startsWith('+') ? phone : `+${phone}`,
      provider: this.name,
      providerOrderId: orderId,
      costUsd: null
    };
  }

  // Poll order status — returns { status, code, text, sender, call }.
  // REST statuses: PENDING / RECEIVED / FINISHED / CANCELED / TIMEOUT / BANNED.
  // API1 statuses: STATUS_WAIT_CODE / STATUS_WAIT_RESEND / STATUS_WAIT_RETRY /
  // STATUS_OK:<code> / STATUS_CANCEL.
  async checkOrder(orderId) {
    return this.protocol === 'rest'
      ? this._checkRest(orderId)
      : this._checkApi1(orderId);
  }

  async _checkRest(orderId) {
    const { data } = await axios.get(`${this.restBaseUrl}/user/check/${orderId}`, { headers: this.headers });
    const smsList = Array.isArray(data.sms) ? data.sms : (data.sms ? [data.sms] : []);
    const sms = smsList[0] || null;

    // Defensive: some voice/dropped-call orders expose the caller number in
    // dedicated fields rather than the sms array.
    const callFrom = data.call?.from || data.call?.phone || data.caller || null;
    let code = sms?.code || null;
    let text = sms?.text || null;
    let sender = sms?.sender || null;

    if (!code && callFrom) {
      // Dropped-call verification: the code is the last digits of the caller's number
      const digits = String(callFrom).replace(/\D/g, '');
      if (digits.length >= 4) {
        code = digits.slice(-4);
        text = text || `Call received from ${callFrom} — last digits: ${code}`;
        sender = sender || callFrom;
      }
    }

    return {
      status: data.status,
      code,
      text,
      sender,
      phone: data.phone || null,
      raw: data
    };
  }

  async _checkApi1(orderId) {
    const { data } = await axios.get(this.api1BaseUrl, {
      params: { api_key: this.apiKey, action: 'getStatus', id: orderId }
    });
    const text = String(data || '').trim();
    if (text.startsWith('STATUS_OK')) {
      const code = text.includes(':') ? text.split(':').slice(1).join(':') : null;
      return { status: 'RECEIVED', code, text: code ? `Your code: ${code}` : text, sender: null };
    }
    if (text === 'STATUS_CANCEL') return { status: 'CANCELED', code: null, text: null, sender: null };
    if (text === 'NO_ACTIVATION') return { status: 'CANCELED', code: null, text: 'Order not found', sender: null };
    // STATUS_WAIT_CODE / STATUS_WAIT_RESEND / STATUS_WAIT_RETRY → still pending
    return { status: 'PENDING', code: null, text: null, sender: null };
  }

  async _setStatusApi1(orderId, status) {
    await axios.get(this.api1BaseUrl, {
      params: { api_key: this.apiKey, action: 'setStatus', id: orderId, status }
    });
  }

  async cancelOrder(orderId) {
    if (this.protocol === 'rest') {
      await axios.get(`${this.restBaseUrl}/user/cancel/${orderId}`, { headers: this.headers });
    } else {
      await this._setStatusApi1(orderId, 8); // sms-activate: 8 = cancel
    }
  }

  async finishOrder(orderId) {
    if (this.protocol === 'rest') {
      await axios.get(`${this.restBaseUrl}/user/finish/${orderId}`, { headers: this.headers });
    } else {
      await this._setStatusApi1(orderId, 6); // sms-activate: 6 = complete/finish
    }
  }

  async banOrder(orderId) {
    if (this.protocol === 'rest') {
      await axios.get(`${this.restBaseUrl}/user/ban/${orderId}`, { headers: this.headers }).catch(() => {});
    } else {
      // API1 has no ban; finishing is the closest equivalent
      await this.finishOrder(orderId).catch(() => {});
    }
  }

  async getBalance() {
    if (this.protocol === 'rest') {
      const { data } = await axios.get(`${this.restBaseUrl}/user/profile`, { headers: this.headers });
      return { balance: parseFloat(data.balance), currency: 'USD' };
    }
    const { data } = await axios.get(this.api1BaseUrl, {
      params: { api_key: this.apiKey, action: 'getBalance' }
    });
    const text = String(data || '');
    const balance = parseFloat(text.replace('ACCESS_BALANCE:', ''));
    if (Number.isNaN(balance)) throw new Error(`5sim API1 balance error: ${text}`);
    return { balance, currency: 'USD' };
  }

  // No owned pool on 5sim — orders are per-activation
  async listOwnedNumbers() {
    return [];
  }

  // 5sim has no usage-records API; local spend is tracked in our Transactions
  async getUsage() {
    return { records: [], total: 0 };
  }

  // Orders auto-cancel on 5sim side when they expire; nothing to release
  async release() {}
}

module.exports = FiveSimProvider;
