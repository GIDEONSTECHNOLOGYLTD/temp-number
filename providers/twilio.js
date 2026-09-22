const axios = require('axios');
const crypto = require('crypto');

const PREFIX_COUNTRY = { '1': 'US', '44': 'GB', '49': 'DE', '33': 'FR', '61': 'AU', '31': 'NL' };

class TwilioProvider {
  constructor() {
    this.name = 'twilio';
    this.sid = process.env.TWILIO_ACCOUNT_SID;
    this.token = process.env.TWILIO_AUTH_TOKEN;
    this.webhookUrl = `${process.env.APP_URL || 'http://localhost:3000'}/api/webhooks/twilio`;
    this.baseUrl = this.sid ? `https://api.twilio.com/2010-04-01/Accounts/${this.sid}` : null;
    // Cost per number per month (US local). Used for profit tracking.
    this.numberCostUsd = 1.15;
    this.smsCostUsd = 0.0083;
    // Max owned numbers — hard cost ceiling (MAX_POOL_SIZE * $1.15/mo)
    this.maxPoolSize = parseInt(process.env.TWILIO_MAX_POOL_SIZE || '3', 10);
  }

  get configured() {
    return !!(this.sid && this.token);
  }

  get auth() {
    return { username: this.sid, password: this.token };
  }

  async buyNumber(countryCode = 'US') {
    const cc = (countryCode || 'US').toUpperCase();

    const candidate = await this._searchNumber(cc);
    if (!candidate) {
      throw new Error(`No Twilio numbers available for country ${cc}`);
    }

    const params = new URLSearchParams({
      PhoneNumber: candidate.phone_number,
      SmsUrl: this.webhookUrl,
      SmsMethod: 'POST'
    });

    const { data } = await axios.post(`${this.baseUrl}/IncomingPhoneNumbers.json`, params, {
      auth: this.auth,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });

    return {
      provider: this.name,
      providerOrderId: data.sid,
      number: data.phone_number,
      cost: this.numberCostUsd
    };
  }

  async _searchNumber(cc) {
    for (const type of ['Local', 'Mobile', 'TollFree']) {
      try {
        const { data } = await axios.get(
          `${this.baseUrl}/AvailablePhoneNumbers/${cc}/${type}.json?SmsEnabled=true&PageSize=1`,
          { auth: this.auth }
        );
        const found = data.available_phone_numbers?.[0];
        if (found) return found;
      } catch (err) {
        // Type not offered in this country — try next
        if (err.response?.status !== 404) throw err;
      }
    }
    return null;
  }

  // List all numbers currently owned on the Twilio account
  async listOwnedNumbers() {
    const { data } = await axios.get(`${this.baseUrl}/IncomingPhoneNumbers.json?PageSize=100`, { auth: this.auth });
    return (data.incoming_phone_numbers || []).map(n => ({
      sid: n.sid,
      number: n.phone_number,
      country: this._countryFromNumber(n.phone_number),
      smsEnabled: !!n.capabilities?.sms,
      webhookSet: !!n.sms_url && n.sms_url.includes('/api/webhooks/twilio')
    }));
  }

  _countryFromNumber(number) {
    const digits = String(number).replace('+', '');
    for (const len of [2, 1]) {
      const prefix = digits.substring(0, len);
      if (PREFIX_COUNTRY[prefix]) return PREFIX_COUNTRY[prefix];
    }
    return 'US';
  }

  // Point an owned number's inbound SMS webhook at this app
  async ensureWebhook(numberSid) {
    const params = new URLSearchParams({ SmsUrl: this.webhookUrl, SmsMethod: 'POST' });
    await axios.post(`${this.baseUrl}/IncomingPhoneNumbers/${numberSid}.json`, params, {
      auth: this.auth,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });
  }

  // Pool-aware acquisition: reuse an idle owned number first, buy only if pool is exhausted.
  // busyNumbers: array of phone number strings currently assigned to active activations.
  async acquireNumber(countryCode, busyNumbers = [], serviceId = null) {
    const cc = (countryCode || 'US').toUpperCase();
    const owned = await this.listOwnedNumbers();

    const idle = owned.find(n => n.country === cc && n.smsEnabled && !busyNumbers.includes(n.number));
    if (idle) {
      if (!idle.webhookSet) await this.ensureWebhook(idle.sid);
      return { provider: this.name, providerOrderId: idle.sid, number: idle.number, cost: 0, reused: true };
    }

    if (owned.length >= this.maxPoolSize) {
      throw new Error(`Number pool full (${owned.length}/${this.maxPoolSize}). All numbers busy — try again shortly.`);
    }

    return this.buyNumber(cc);
  }

  async getBalance() {
    const { data } = await axios.get(`${this.baseUrl}/Balance.json`, { auth: this.auth });
    return { balance: parseFloat(data.balance), currency: data.currency };
  }

  // Lifetime spend by category (numbers, sms, calls...) — for cost transparency
  async getUsage() {
    const { data } = await axios.get(`${this.baseUrl}/Usage/Records.json?PageSize=100`, { auth: this.auth });
    const records = (data.usage_records || [])
      .filter(r => parseFloat(r.price || 0) !== 0 && !r.category.includes('-inbound-local') && r.category !== 'calls' && r.category !== 'sms' && r.category !== 'phonenumbers-local')
      .map(r => ({ category: r.category, count: r.count, cost: Math.abs(parseFloat(r.price)) }))
      .sort((a, b) => b.cost - a.cost);
    const total = records.reduce((s, r) => s + r.cost, 0);
    return { records, total: parseFloat(total.toFixed(4)) };
  }

  async release(providerOrderId) {
    if (!providerOrderId) return;
    try {
      await axios.delete(`${this.baseUrl}/IncomingPhoneNumbers/${providerOrderId}.json`, { auth: this.auth });
    } catch (err) {
      // Already released or never owned — non-fatal
      if (err.response?.status !== 404) throw err;
    }
  }

  // Verify X-Twilio-Signature to ensure webhook genuinely came from Twilio
  validateSignature(url, params, signature) {
    if (!signature) return false;
    const data = Object.keys(params || {}).sort()
      .reduce((acc, key) => acc + key + params[key], url);
    const expected = crypto.createHmac('sha1', this.token).update(data).digest('base64');
    const a = Buffer.from(expected);
    const b = Buffer.from(String(signature));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
}

module.exports = TwilioProvider;
