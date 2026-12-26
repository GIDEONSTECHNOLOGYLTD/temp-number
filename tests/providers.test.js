const crypto = require('crypto');

// Set env before requiring providers (they read process.env in constructor)
process.env.FIVESIM_API_KEY = 'test-fivesim-key';
process.env.TWILIO_ACCOUNT_SID = 'ACtest123';
process.env.TWILIO_AUTH_TOKEN = 'test-token';
process.env.APP_URL = 'https://example.com';

const FiveSimProvider = require('../providers/fivesim');
const TwilioProvider = require('../providers/twilio');

describe('FiveSimProvider', () => {
  const p = new FiveSimProvider();

  test('configured when API key set', () => {
    expect(p.configured).toBe(true);
  });

  test('placeholder key is not configured', () => {
    const q = new FiveSimProvider();
    q.apiKey = 'your-5sim-api-key-here';
    expect(q.configured).toBe(false);
  });

  test('maps our country codes to 5sim slugs', () => {
    expect(p.countryFor('us')).toBe('usa');
    expect(p.countryFor('GB')).toBe('england');
    expect(p.countryFor('AU')).toBe('australia');
  });

  test('rejects unsupported countries', () => {
    expect(() => p.countryFor('JP')).toThrow(/not supported/);
  });

  test('product name is lowercased service id', () => {
    expect(p.productFor('WhatsApp')).toBe('whatsapp');
    expect(p.productFor('telegram')).toBe('telegram');
  });
});

describe('TwilioProvider', () => {
  const p = new TwilioProvider();

  test('configured with SID + token', () => {
    expect(p.configured).toBe(true);
    expect(p.webhookUrl).toBe('https://example.com/api/webhooks/twilio');
  });

  test('unconfigured without credentials', () => {
    const q = new TwilioProvider();
    q.sid = null;
    expect(q.configured).toBe(false);
  });

  test('validateSignature accepts a correctly signed payload', () => {
    const url = 'https://example.com/api/webhooks/twilio';
    const params = { From: '+15551234567', To: '+15559876543', Body: 'code 123456' };
    const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
    const signature = crypto.createHmac('sha1', 'test-token').update(data).digest('base64');
    expect(p.validateSignature(url, params, signature)).toBe(true);
  });

  test('validateSignature rejects tampered payloads', () => {
    const url = 'https://example.com/api/webhooks/twilio';
    const params = { From: '+15551234567', Body: 'code 123456' };
    const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
    const signature = crypto.createHmac('sha1', 'test-token').update(data).digest('base64');
    expect(p.validateSignature(url, { ...params, Body: 'code 999999' }, signature)).toBe(false);
    expect(p.validateSignature(url, params, null)).toBe(false);
  });

  test('derives country from E.164 prefixes', () => {
    expect(p._countryFromNumber('+15551234567')).toBe('US');
    expect(p._countryFromNumber('+447911123456')).toBe('GB');
    expect(p._countryFromNumber('+4915112345678')).toBe('DE');
  });
});
