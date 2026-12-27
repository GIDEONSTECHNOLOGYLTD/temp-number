const express = require('express');
const { v4: uuidv4 } = require('uuid');
const User = require('../models/User');
const Activation = require('../models/Activation');
const PhoneNumber = require('../models/PhoneNumber');
const Transaction = require('../models/Transaction');
const Service = require('../models/Service');
const { getProviders, providerByName } = require('../providers');
const { getSellPrice } = require('../services/pricing');

// ─── SMS-Activate / HeroSMS-compatible API ────────────────────────────────────
// Lets the thousands of automation scripts orphaned by SMS-Activate's shutdown
// migrate to us by changing ONLY the base URL and api_key.
//
// Endpoint: GET /stubs/handler_api.php?api_key=KEY&action=...
// Supported actions: getBalance, getNumber, getStatus, setStatus, getPrices
// Response formats match the classic protocol (ACCESS_NUMBER:id:phone etc.)

const router = express.Router();

// Service short codes (SMS-Activate style) → our service ids
const SERVICE_CODES = {
  wa: 'whatsapp', tg: 'telegram', go: 'google', fb: 'facebook',
  ig: 'instagram', tw: 'twitter', ds: 'discord', tt: 'tiktok',
  nf: 'netflix', am: 'amazon'
};

// SMS-Activate country ids → our codes. NOTE: in the classic protocol
// id 0 = Russia, 1 = Ukraine, 2 = Kazakhstan — '0' was previously mis-mapped
// to 'us', which would have sold US numbers to Russian API users.
const COUNTRY_IDS = {
  '187': 'us', '16': 'gb', '56': 'ca', '43': 'de', '78': 'fr', '175': 'au',
  // Well-known SMS-Activate ids (0=Russia, 1=Ukraine, 2=Kazakhstan, 3=China,
  // 4=Philippines, 6=Indonesia, 7=Malaysia, 10=Vietnam)
  '0': 'ru', '1': 'ua', '2': 'kz', '3': 'cn', '4': 'ph', '6': 'id', '7': 'my', '10': 'vn',
};

async function getUserByKey(req, res) {
  const apiKey = req.query.api_key;
  if (!apiKey) { res.send('BAD_KEY'); return null; }
  const user = await User.findOne({ apiKey }).lean();
  if (!user || user.isBanned) { res.send('BAD_KEY'); return null; }
  return user;
}

router.get('/handler_api.php', async (req, res) => {
  res.type('text/plain');
  try {
    const user = await getUserByKey(req, res);
    if (!user) return;

    const action = req.query.action;

    switch (action) {
      case 'getBalance': {
        return res.send(`ACCESS_BALANCE:${user.balance.toFixed(2)}`);
      }

      case 'getPrices': {
        const services = await Service.find({ is_active: true }).lean();
        const out = {};
        for (const [cc, name] of Object.entries({ us: 'USA', gb: 'UK', ca: 'Canada', de: 'Germany', fr: 'France', au: 'Australia' })) {
          const countryId = Object.keys(COUNTRY_IDS).find(k => COUNTRY_IDS[k] === cc) || '187';
          out[countryId] = out[countryId] || {};
          for (const s of services) {
            const code = Object.keys(SERVICE_CODES).find(k => SERVICE_CODES[k] === s._id);
            if (code) {
              const p = await getSellPrice(cc.toUpperCase(), s._id);
              out[countryId][code] = { cost: (p ? p.sellPrice : s.price).toFixed(2), count: 1 };
            }
          }
        }
        return res.json(out);
      }

      case 'getNumber': {
        const serviceId = SERVICE_CODES[(req.query.service || '').toLowerCase()] || req.query.service;
        const countryId = COUNTRY_IDS[req.query.country] || (req.query.country || 'us').toLowerCase();

        const service = await Service.findOne({ _id: serviceId, is_active: true }).lean();
        if (!service) return res.send('BAD_SERVICE');

        // Dynamic pricing — 5sim first, SMS-Activate fallback. If neither
        // provider quotes a price we can't guarantee margin → refuse sale.
        const pricing = await getSellPrice(countryId.toUpperCase(), serviceId);
        if (!pricing) return res.send('NO_NUMBERS');
        const price = pricing.sellPrice;

        const providers = await getProviders(false);
        // Buy from the provider that priced this activation first — keeps the
        // quoted margin honest when providers differ in cost.
        if (pricing && pricing.provider) {
          providers.sort((a, b) =>
            (a.name === pricing.provider ? -1 : 0) - (b.name === pricing.provider ? -1 : 0));
        }
        if (providers.length === 0) return res.send('NO_NUMBERS');

        // Atomic balance deduction (prevents double-spend race)
        const freshUser = await User.findOneAndUpdate(
          { _id: user._id, balance: { $gte: price } },
          { $inc: { balance: -price } },
          { new: true }
        );
        if (!freshUser) return res.send('NO_BALANCE');

        try {
          const busyPhoneIds = await Activation.distinct('phone_number_id', {
            status: { $in: ['smsRequested', 'retryRequested'] },
            expires_at: { $gt: new Date() }
          });
          const burnedIds = await Activation.distinct('phone_number_id', {
            service_id: serviceId, status: 'smsReceived'
          });
          const excludedIds = [...new Set([...busyPhoneIds.map(String), ...burnedIds.map(String)])];
          const excludedDocs = await PhoneNumber.find({ _id: { $in: excludedIds } }).lean();
          const excludedNumbers = excludedDocs.map(p => p.number);

          // Provider failover: 5sim → SMS-Activate
          let purchase = null;
          let lastErr = null;
          for (const p of providers) {
            try {
              purchase = await p.acquireNumber(countryId, excludedNumbers, serviceId);
              break;
            } catch (err) {
              lastErr = err;
            }
          }
          if (!purchase) throw lastErr || new Error('All providers failed');

          let phoneDoc = await PhoneNumber.findOne({ number: purchase.number });
          if (!phoneDoc) {
            phoneDoc = await PhoneNumber.create({
              _id: uuidv4(), number: purchase.number,
              country_code: countryId.toUpperCase(), country_name: countryId.toUpperCase(),
              is_active: true, provider: purchase.provider, provider_sid: purchase.providerOrderId
            });
          }

          const webhookUrl = /^https?:\/\//i.test(req.query.webhook_url || '') ? req.query.webhook_url : null;
          const id = uuidv4();
          await Activation.create({
            _id: id, user_id: user._id, phone_number_id: phoneDoc._id,
            service_id: serviceId, expires_at: new Date(Date.now() + 15 * 60 * 1000),
            provider: purchase.provider, provider_order_id: purchase.providerOrderId,
            webhook_url: webhookUrl, price: price
          });
          await Transaction.create({
            _id: uuidv4(), user_id: user._id, type: 'purchase', amount: -price,
            description: `API purchase: ${serviceId} (${purchase.provider})`, status: 'completed'
          });

          return res.send(`ACCESS_NUMBER:${id}:${purchase.number.replace('+', '')}`);
        } catch (err) {
          // Refund on provider failure
          await User.updateOne({ _id: user._id }, { $inc: { balance: price } });
          return res.send('NO_NUMBERS');
        }
      }

      case 'getStatus': {
        const activation = await Activation.findOne({ _id: req.query.id, user_id: user._id }).lean();
        if (!activation) return res.send('NO_ACTIVATION');
        if (activation.status === 'smsReceived') return res.send(`STATUS_OK:${activation.code || activation.message}`);
        if (['smsRequested', 'retryRequested'].includes(activation.status)) return res.send('STATUS_WAIT_CODE');
        return res.send('STATUS_CANCEL');
      }

      case 'setStatus': {
        // status: 1 = ready (no-op), 3 = request another SMS, 6 = finish, 8 = cancel
        const activation = await Activation.findOne({ _id: req.query.id, user_id: user._id });
        if (!activation) return res.send('NO_ACTIVATION');
        const s = String(req.query.status);

        if (s === '8' && ['smsRequested', 'retryRequested'].includes(activation.status)) {
          // Atomic refund claim — status guard prevents cancelling an
          // activation that delivered/completed between our read and write.
          const claimed = await Activation.findOneAndUpdate(
            { _id: activation._id, refunded: { $ne: true }, status: { $in: ['smsRequested', 'retryRequested'] } },
            { $set: { refunded: true, status: 'cancelled' } },
            { new: true }
          );
          if (claimed) {
            await User.updateOne({ _id: user._id }, { $inc: { balance: activation.price } });
            await Transaction.create({
              _id: uuidv4(), user_id: user._id, type: 'refund', amount: activation.price,
              description: `Refund: API cancel (${activation._id})`, status: 'completed'
            });
          }
          // Tell the provider to release the order (stops further billing)
          if (activation.provider && activation.provider !== 'simulation' && activation.provider_order_id) {
            const p = providerByName(activation.provider);
            p?.cancelOrder?.(activation.provider_order_id).catch(() => {});
          }
          return res.send('ACCESS_CANCEL');
        }
        if (s === '6') {
          // Finish/complete the activation — tell provider we're done so it
          // stops waiting (and bills correctly for SMS-Activate orders).
          if (activation.provider && activation.provider !== 'simulation' && activation.provider_order_id) {
            const p = providerByName(activation.provider);
            p?.finishOrder?.(activation.provider_order_id).catch(() => {});
          }
          return res.send('ACCESS_ACTIVATION');
        }
        if (s === '1' || s === '3') return res.send('ACCESS_READY');
        return res.send('ERROR_SQL');
      }

      default:
        return res.send('BAD_ACTION');
    }
  } catch (err) {
    req.logger.error('Legacy API error:', err);
    return res.send('ERROR_SQL');
  }
});

module.exports = router;
