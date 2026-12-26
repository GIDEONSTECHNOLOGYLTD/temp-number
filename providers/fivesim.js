const axios = require('axios');

// 5sim.net provider — non-VoIP (SIM-backed) numbers, accepted by WhatsApp/Telegram/Google.
// Unlike Twilio there is no owned number pool and no webhooks:
// each activation = one order, and order status is polled (see services/lifecycle.js).
//
// Uses the current /v1/user API (Bearer auth). The legacy /guest endpoints are
// deprecated and don't support the `voice` buy option used for call verification.
class FiveSimProvider {
  constructor() {
    this.apiKey = process.env.FIVESIM_API_KEY;
    this.baseUrl = 'https://5sim.net/v1';
    this.name = '5sim';
    this.numberCostUsd = 0.02; // varies by country/product; ~$0.014–0.10 typical
    this.smsCostUsd = 0;       // code included in activation price
    this.maxPoolSize = Infinity;
    this.countryCodes = {
      US: 'usa', GB: 'england', CA: 'canada',
      DE: 'germany', FR: 'france', AU: 'australia'
    };
  }

  get configured() {
    return !!(this.apiKey && !this.apiKey.includes('your-'));
  }

  get headers() {
    return { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' };
  }

  countryFor(cc) {
    const c = this.countryCodes[(cc || '').toUpperCase()];
    if (!c) throw new Error(`Country ${cc} not supported by 5sim mapping yet`);
    return c;
  }

  // 5sim product names match our service ids for the main platforms
  productFor(serviceId) {
    return (serviceId || '').toLowerCase();
  }

  // opts.channel: 'sms' (default) or 'call' — voice=1 requests a number that can
  // receive a verification call from 5sim's robot (voice-bot reads the code).
  async acquireNumber(countryId, excludedNumbers = [], serviceId = 'whatsapp', opts = {}) {
    const country = this.countryFor(countryId);
    const product = this.productFor(serviceId);
    const params = {};
    if (opts.channel === 'call') params.voice = '1';
    if (opts.maxPrice) params.maxPrice = opts.maxPrice;

    const { data } = await axios.get(
      `${this.baseUrl}/user/buy/activation/${country}/any/${product}`,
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

  // Poll order status — returns { status, code, text, sender, call }.
  // 5sim status: PENDING / RECEIVED / FINISHED / CANCELED / TIMEOUT / BANNED.
  // For voice orders the robot call result is surfaced through the same sms
  // array (sender = calling number for dropped-call style verifications).
  async checkOrder(orderId) {
    const { data } = await axios.get(`${this.baseUrl}/user/check/${orderId}`, { headers: this.headers });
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

  async cancelOrder(orderId) {
    await axios.get(`${this.baseUrl}/user/cancel/${orderId}`, { headers: this.headers });
  }

  async finishOrder(orderId) {
    await axios.get(`${this.baseUrl}/user/finish/${orderId}`, { headers: this.headers });
  }

  async banOrder(orderId) {
    await axios.get(`${this.baseUrl}/user/ban/${orderId}`, { headers: this.headers }).catch(() => {});
  }

  async getBalance() {
    const { data } = await axios.get(`${this.baseUrl}/user/profile`, { headers: this.headers });
    return { balance: parseFloat(data.balance), currency: 'USD' };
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
