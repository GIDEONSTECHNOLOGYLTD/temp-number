const express = require('express');
const axios = require('axios');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { authenticateToken } = require('./auth');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const { depositBonus } = require('../utils/pricing');
const { verifyPaystackKey } = require('../services/paystack');

const router = express.Router();

// Which deposit methods are actually live — public, no auth.
// Card is only reported enabled when the Paystack key is a VERIFIED live
// (sk_live_) key that Paystack's API accepts — never assumed.
router.get('/methods', async (req, res) => {
  const paystack = await verifyPaystackKey();
  const cardEnabled = paystack.enabled === true;
  const cryptoEnabled = true; // self-custody crypto is always available
  res.json({
    crypto: cryptoEnabled,
    card: cardEnabled,
    cardProvider: cardEnabled ? 'paystack' : null,
    cardStatus: cardEnabled ? 'live' : paystack.reason || 'unavailable',
    methods: [
      ...(cryptoEnabled ? [{ id: 'crypto', label: 'Cryptocurrency', enabled: true }] : []),
      ...(cardEnabled ? [{ id: 'card', label: 'Credit / Debit Card', enabled: true }] : []),
    ],
  });
});

// Block card init when the key isn't a verified live key — defense in depth
// so a test/misconfigured key can never take real card payments.
router.use('/paystack', async (req, res, next) => {
  // Webhook stays reachable — its HMAC signature is the auth, and gating it
  // could drop a legitimate charge.success during a transient API outage.
  if (req.path === '/webhook') return next();
  const paystack = await verifyPaystackKey();
  if (!paystack.enabled) {
    return res.status(503).json({
      error: 'Card payments are not enabled. Please use cryptocurrency.',
      reason: paystack.reason,
    });
  }
  next();
});

// ── Paystack ──────────────────────────────────────────────────────────────────

router.post('/paystack/initialize', authenticateToken, async (req, res) => {
  try {
    const { amount } = req.body;
    if (!amount || amount < 1) return res.status(400).json({ error: 'Minimum deposit is $1' });

    const user = await User.findById(req.userId).lean();
    if (!user) return res.status(404).json({ error: 'User not found' });

    const amountKobo = Math.round(parseFloat(amount) * 100);
    const reference = `TSMS-${uuidv4().replace(/-/g, '').substring(0, 16).toUpperCase()}`;

    // Promo bonus advertised on /app/funds — credited on top of the paid amount
    const paidUSD = parseFloat(amount);
    const bonusUSD = depositBonus(paidUSD);
    const creditUSD = parseFloat((paidUSD + bonusUSD).toFixed(2));

    const { data } = await axios.post(
      'https://api.paystack.co/transaction/initialize',
      {
        email: user.email,
        amount: amountKobo,
        reference,
        callback_url: `${process.env.APP_URL || 'http://localhost:3000'}/api/payments/paystack/verify/${reference}`,
        metadata: { userId: req.userId, amountUSD: creditUSD, paidUSD, bonusUSD }
      },
      { headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' } }
    );

    res.json({ authorizationUrl: data.data.authorization_url, reference });
  } catch (error) {
    req.logger.error('Paystack init error:', error.response?.data || error.message);
    res.status(500).json({ error: 'Payment initialization failed' });
  }
});

router.get('/paystack/verify/:reference', async (req, res) => {
  try {
    const { reference } = req.params;
    const { data } = await axios.get(
      `https://api.paystack.co/transaction/verify/${reference}`,
      { headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` } }
    );

    if (data.data.status !== 'success') return res.redirect('/app/funds?status=failed');

    const { userId, amountUSD } = data.data.metadata;

    // Idempotency: never credit the same reference twice (webhook may have already credited)
    const already = await Transaction.findOne({ description: { $regex: reference } });
    if (!already) {
      await User.findByIdAndUpdate(
        userId,
        { $inc: { balance: parseFloat(amountUSD) } },
        { new: true }
      );

      await Transaction.create({
        _id: uuidv4(),
        user_id: userId,
        type: 'deposit',
        amount: parseFloat(amountUSD),
        description: `Paystack deposit - ref: ${reference}`,
        status: 'completed'
      });
    }

    res.redirect('/app/funds?status=success');
  } catch (error) {
    req.logger.error('Paystack verify error:', error.response?.data || error.message);
    res.redirect('/app/funds?status=error');
  }
});

router.post('/paystack/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    // Paystack signs the raw request body — prefer the captured rawBody
    const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body);
    const hash = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY)
      .update(rawBody).digest('hex');
    if (hash !== req.headers['x-paystack-signature']) return res.status(401).send('Invalid signature');

    const event = req.body;
    if (event.event === 'charge.success') {
      const { userId, amountUSD } = event.data.metadata;
      const reference = event.data.reference;

      const already = await Transaction.findOne({ description: { $regex: reference } });
      if (!already) {
        await User.findByIdAndUpdate(userId, { $inc: { balance: parseFloat(amountUSD) } });
        await Transaction.create({
          _id: uuidv4(),
          user_id: userId,
          type: 'deposit',
          amount: parseFloat(amountUSD),
          description: `Paystack webhook - ref: ${reference}`,
          status: 'completed'
        });
      }
    }
    res.sendStatus(200);
  } catch (error) {
    req.logger.error('Paystack webhook error:', error);
    res.sendStatus(500);
  }
});

// ── Crypto via NOWPayments ────────────────────────────────────────────────────

router.post('/crypto/create', authenticateToken, async (req, res) => {
  try {
    const { amount, currency } = req.body;
    const supportedCurrencies = ['btc', 'eth', 'usdt', 'ltc', 'bnb', 'trx'];

    if (!amount || amount < 1) return res.status(400).json({ error: 'Minimum deposit is $1' });
    if (!supportedCurrencies.includes((currency || '').toLowerCase())) {
      return res.status(400).json({ error: `Supported currencies: ${supportedCurrencies.join(', ')}` });
    }

    const user = await User.findById(req.userId).lean();
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { data } = await axios.post(
      'https://api.nowpayments.io/v1/payment',
      {
        price_amount: parseFloat(amount),
        price_currency: 'usd',
        pay_currency: currency.toLowerCase(),
        order_id: `TSMS-${req.userId}-${Date.now()}`,
        order_description: `TempSMS Pro balance top-up for ${user.email}`,
        ipn_callback_url: `${process.env.APP_URL || 'http://localhost:3000'}/api/payments/crypto/webhook`
      },
      { headers: { 'x-api-key': process.env.NOWPAYMENTS_API_KEY, 'Content-Type': 'application/json' } }
    );

    await Transaction.create({
      _id: uuidv4(),
      user_id: req.userId,
      type: 'deposit_pending',
      amount: parseFloat(amount),
      description: `Crypto deposit pending - paymentId: ${data.payment_id} - currency: ${currency.toUpperCase()}`,
      status: 'pending'
    });

    res.json({
      paymentId: data.payment_id,
      payAddress: data.pay_address,
      payAmount: data.pay_amount,
      payCurrency: data.pay_currency,
      priceAmount: data.price_amount,
      priceCurrency: 'USD',
      status: data.payment_status,
      expiresAt: data.expiration_estimate_date
    });
  } catch (error) {
    req.logger.error('NOWPayments create error:', error.response?.data || error.message);
    res.status(500).json({ error: 'Crypto payment creation failed' });
  }
});

router.get('/crypto/status/:paymentId', authenticateToken, async (req, res) => {
  try {
    const { data } = await axios.get(
      `https://api.nowpayments.io/v1/payment/${req.params.paymentId}`,
      { headers: { 'x-api-key': process.env.NOWPAYMENTS_API_KEY } }
    );
    res.json({ paymentId: data.payment_id, status: data.payment_status, payAmount: data.pay_amount, payCurrency: data.pay_currency });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch payment status' });
  }
});

router.post('/crypto/webhook', async (req, res) => {
  try {
    const sig = req.headers['x-nowpayments-sig'];

    // Fail closed: if no IPN secret is configured, reject all webhooks
    if (!process.env.NOWPAYMENTS_IPN_SECRET) {
      req.logger.error('NOWPayments webhook received but NOWPAYMENTS_IPN_SECRET is not configured');
      return res.status(503).send('Webhook not configured');
    }

    // NOWPayments signs the IPN body with keys sorted recursively.
    // JSON.stringify's replacer-array form is NOT equivalent — it whitelists
    // keys at every level and drops nested fields, producing false rejects.
    const sortKeysDeep = (obj) => {
      if (Array.isArray(obj)) return obj.map(sortKeysDeep);
      if (obj && typeof obj === 'object') {
        return Object.keys(obj).sort().reduce((acc, k) => {
          acc[k] = sortKeysDeep(obj[k]);
          return acc;
        }, {});
      }
      return obj;
    };
    const sorted = JSON.stringify(sortKeysDeep(req.body));
    const expected = crypto.createHmac('sha512', process.env.NOWPAYMENTS_IPN_SECRET)
      .update(sorted).digest('hex');

    if (sig !== expected) {
      return res.status(401).send('Invalid signature');
    }

    const { payment_status, order_id, price_amount, payment_id } = req.body;
    if (['finished', 'confirmed'].includes(payment_status)) {
      const userIdMatch = order_id?.match(/TSMS-([^-]+-[^-]+-[^-]+-[^-]+-[^-]+)-\d+/);
      if (userIdMatch) {
        const userId = userIdMatch[1];
        // Atomically claim the pending deposit before crediting — prevents
        // double-credit on webhook retries or concurrent deliveries.
        const claimed = await Transaction.findOneAndUpdate(
          { description: { $regex: `paymentId: ${payment_id}` }, status: 'pending' },
          { $set: { status: 'completed', description: `Crypto deposit confirmed - paymentId: ${payment_id}` } },
          { new: true }
        );
        if (claimed) {
          await User.findByIdAndUpdate(userId, { $inc: { balance: parseFloat(price_amount) } });
        }
      }
    }
    res.sendStatus(200);
  } catch (error) {
    req.logger.error('Crypto webhook error:', error);
    res.sendStatus(500);
  }
});

// ── Manual Crypto Deposit (admin wallet) ─────────────────────────────────────

const MANUAL_CRYPTO = {
  bitcoin: process.env.MANUAL_CRYPTO_BTC,
  ethereum: process.env.MANUAL_CRYPTO_ETH,
  usdt_erc20: process.env.MANUAL_CRYPTO_USDT_ERC20,
  avax: process.env.MANUAL_CRYPTO_AVAX,
  pol: process.env.MANUAL_CRYPTO_POL,
  usdt_polygon: process.env.MANUAL_CRYPTO_USDT_POLYGON
};

router.get('/crypto/address/:currency', authenticateToken, async (req, res) => {
  try {
    const currency = (req.params.currency || '').toLowerCase();
    const address = MANUAL_CRYPTO[currency];
    if (!address) return res.status(400).json({ error: 'Manual address not configured for this currency' });
    res.json({ currency, address });
  } catch (error) {
    res.status(500).json({ error: 'Could not load crypto address' });
  }
});

router.post('/crypto/manual', authenticateToken, async (req, res) => {
  try {
    const { amount, currency, txid } = req.body;
    if (!amount || amount < 1) return res.status(400).json({ error: 'Minimum deposit is $1' });
    if (!MANUAL_CRYPTO[(currency || '').toLowerCase()]) return res.status(400).json({ error: 'Unsupported currency' });
    if (!txid || txid.length < 8) return res.status(400).json({ error: 'Valid transaction ID is required' });

    const user = await User.findById(req.userId).lean();
    if (!user) return res.status(404).json({ error: 'User not found' });

    await Transaction.create({
      _id: uuidv4(),
      user_id: req.userId,
      type: 'crypto_manual_pending',
      amount: parseFloat(amount),
      description: `Manual ${currency.toUpperCase()} deposit - txid: ${txid}`,
      status: 'pending'
    });

    res.json({ success: true, message: 'Deposit submitted. It will be credited after confirmation.' });
  } catch (error) {
    req.logger.error('Manual crypto deposit error:', error.message);
    res.status(500).json({ error: 'Failed to submit deposit' });
  }
});

module.exports = router;
