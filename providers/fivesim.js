const axios = require('axios');

// 5sim.net provider — non-VoIP (SIM-backed) numbers, accepted by WhatsApp/Telegram/Google.
// Unlike Twilio there is no owned number pool and no webhooks:
// each activation = one order, and order status is polled (see services/lifecycle.js).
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

  async acquireNumber(countryId, excludedNumbers = [], serviceId = 'whatsapp') {
    const country = this.countryFor(countryId);
    const product = this.productFor(serviceId);
    const { data } = await axios.get(
      `${this.baseUrl}/guest/buy/activation/${country}/any/${product}`,
      { headers: this.headers }
    );
    if (!data || !data.phone) throw new Error('5sim returned no number');
    return {
      number: `+${data.phone}`,
      provider: this.name,
      providerOrderId: String(data.id),
      costUsd: data.price
    };
  }

  // Poll order status — returns { status, code, text } (5sim status: PENDING/RECEIVED/FINISHED/CANCELED)
  async checkOrder(orderId) {
    const { data } = await axios.get(`${this.baseUrl}/guest/check/${orderId}`, { headers: this.headers });
    const sms = Array.isArray(data.sms) && data.sms.length ? data.sms[0] : null;
    return {
      status: data.status,
      code: sms?.code || null,
      text: sms?.text || null,
      sender: sms?.sender || null
    };
  }

  async cancelOrder(orderId) {
    await axios.get(`${this.baseUrl}/guest/cancel/${orderId}`, { headers: this.headers });
  }

  async finishOrder(orderId) {
    await axios.get(`${this.baseUrl}/guest/finish/${orderId}`, { headers: this.headers });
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
