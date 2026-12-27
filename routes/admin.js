const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { authenticateToken } = require('./auth');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Activation = require('../models/Activation');
const PhoneNumber = require('../models/PhoneNumber');
const Service = require('../models/Service');

const { getBestProvider, TwilioProvider } = require('../providers');

const router = express.Router();

async function adminAuth(req, res, next) {
  authenticateToken(req, res, async () => {
    try {
      // Check the DB, not just the JWT claim — a demoted/banned admin must
      // lose access immediately, not when their 15-min token expires.
      const user = await User.findById(req.userId).lean();
      if (!user || !user.isAdmin || user.isBanned) {
        return res.status(403).json({ error: 'Admin access required' });
      }
      next();
    } catch (e) {
      res.status(500).json({ error: 'Admin check failed' });
    }
  });
}

// ── Stats ─────────────────────────────────────────────────────────────────────
router.get('/stats', adminAuth, async (req, res) => {
  try {
    const [totalUsers, totalActivations, totalNumbers, activeActivations, revenue] = await Promise.all([
      User.countDocuments(),
      Activation.countDocuments(),
      PhoneNumber.countDocuments({ is_active: true }),
      Activation.countDocuments({ status: { $in: ['smsRequested', 'retryRequested'] } }),
      Transaction.aggregate([
        { $match: { type: 'deposit', status: 'completed' } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ])
    ]);

    const recentActivations = await Activation.find()
      .sort({ created_at: -1 }).limit(10)
      .populate('phone_number_id', 'number country_code')
      .populate('service_id', 'name')
      .populate('user_id', 'email name')
      .lean();

    res.json({
      totalUsers,
      totalActivations,
      totalNumbers,
      activeActivations,
      totalRevenue: revenue[0]?.total || 0,
      recentActivations: recentActivations.map(a => ({
        id: a._id,
        user: a.user_id?.email,
        number: a.phone_number_id?.number,
        service: a.service_id?.name,
        status: a.status,
        created_at: a.created_at
      }))
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

// ── Provider (Twilio) ─────────────────────────────────────────────────────────

// Live provider status: balance, owned numbers with busy state, cost & margin
router.get('/provider/status', adminAuth, async (req, res) => {
  try {
    const provider = await getBestProvider();
    if (!provider) return res.json({ configured: false, provider: 'simulation' });

    const [balanceInfo, owned, usage, busyPhoneIds, revenue, smsReceivedCount] = await Promise.all([
      provider.getBalance(),
      provider.listOwnedNumbers(),
      provider.getUsage().catch(() => ({ records: [], total: 0 })),
      Activation.distinct('phone_number_id', {
        status: { $in: ['smsRequested', 'retryRequested'] },
        expires_at: { $gt: new Date() }
      }),
      Transaction.aggregate([
        { $match: { type: 'purchase', status: 'completed' } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]),
      Activation.countDocuments({ status: 'smsReceived', provider: provider.name })
    ]);

    const busyDocs = await PhoneNumber.find({ _id: { $in: busyPhoneIds } }).lean();
    const busyNumbers = busyDocs.map(p => p.number);

    // Cost model: fixed monthly per number + per inbound SMS
    const monthlyNumberCost = owned.length * provider.numberCostUsd;
    const smsCost = smsReceivedCount * provider.smsCostUsd;
    const totalCost = monthlyNumberCost + smsCost;
    const totalRevenue = Math.abs(revenue[0]?.total || 0);

    res.json({
      configured: true,
      provider: provider.name,
      balance: balanceInfo.balance,
      currency: balanceInfo.currency,
      maxPoolSize: provider.maxPoolSize,
      usage,
      numbers: owned.map(n => ({ ...n, busy: busyNumbers.includes(n.number) })),
      economics: {
        monthlyNumberCost: parseFloat(monthlyNumberCost.toFixed(2)),
        smsCost: parseFloat(smsCost.toFixed(4)),
        totalCost: parseFloat(totalCost.toFixed(2)),
        totalRevenue: parseFloat(totalRevenue.toFixed(2)),
        grossMargin: parseFloat((totalRevenue - totalCost).toFixed(2)),
        // Activations per number per month needed to break even
        breakEvenPerNumber: owned.length ? Math.ceil(provider.numberCostUsd / 0.65) : 0
      }
    });
  } catch (error) {
    req.logger.error('Provider status error:', error.message);
    res.status(500).json({ error: 'Failed to fetch provider status' });
  }
});

// Sync Twilio-owned numbers into the local pool (e.g. pre-existing numbers)
router.post('/provider/sync', adminAuth, async (req, res) => {
  try {
    const provider = await getBestProvider();
    if (!provider) return res.status(400).json({ error: 'No provider configured' });

    const owned = await provider.listOwnedNumbers();
    let added = 0;
    for (const n of owned) {
      if (!n.smsEnabled) continue;
      const exists = await PhoneNumber.findOne({ number: n.number });
      if (!exists) {
        await PhoneNumber.create({
          _id: uuidv4(),
          number: n.number,
          country_code: n.country,
          country_name: n.country,
          is_active: true,
          provider: provider.name,
          provider_sid: n.sid
        });
        added++;
      }
    }
    res.json({ success: true, synced: owned.length, added });
  } catch (error) {
    res.status(500).json({ error: 'Sync failed' });
  }
});

// Manually buy a new pool number for a country
router.post('/provider/buy', adminAuth, async (req, res) => {
  try {
    const provider = await getBestProvider();
    if (!provider) return res.status(400).json({ error: 'No provider configured' });

    const country = (req.body.country || 'US').toUpperCase();
    const purchase = await provider.acquireNumber(country, []);
    res.json({ success: true, number: purchase.number, sid: purchase.providerOrderId, reused: !!purchase.reused });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Release (delete) a number from the Twilio account — stops its monthly charge
router.post('/provider/numbers/:sid/release', adminAuth, async (req, res) => {
  try {
    const provider = await getBestProvider();
    if (!provider) return res.status(400).json({ error: 'No provider configured' });

    await provider.release(req.params.sid);
    await PhoneNumber.updateOne({ provider_sid: req.params.sid }, { $set: { is_active: false } });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Release failed' });
  }
});

// ── Users ─────────────────────────────────────────────────────────────────────
router.get('/users', adminAuth, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const search = req.query.search || '';

    const filter = search ? { $or: [{ email: { $regex: search, $options: 'i' } }, { name: { $regex: search, $options: 'i' } }] } : {};
    const [users, total] = await Promise.all([
      User.find(filter).select('-password_hash -verificationToken -resetPasswordToken').sort({ created_at: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      User.countDocuments(filter)
    ]);

    res.json({ users: users.map(u => ({ ...u, id: u._id })), total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

router.put('/users/:id/ban', adminAuth, async (req, res) => {
  try {
    const { ban } = req.body;
    await User.updateOne({ _id: req.params.id }, { $set: { isBanned: !!ban } });
    res.json({ success: true, isBanned: !!ban });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update user' });
  }
});

router.put('/users/:id/balance', adminAuth, async (req, res) => {
  try {
    const { balance, reason } = req.body;
    if (balance == null || isNaN(balance)) return res.status(400).json({ error: 'Valid balance required' });

    const user = await User.findByIdAndUpdate(req.params.id, { $set: { balance: parseFloat(balance) } }, { new: true });
    if (!user) return res.status(404).json({ error: 'User not found' });

    await Transaction.create({
      _id: uuidv4(),
      user_id: req.params.id,
      type: 'admin_adjustment',
      amount: parseFloat(balance),
      description: reason || 'Admin balance adjustment',
      status: 'completed'
    });

    res.json({ success: true, newBalance: user.balance });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update balance' });
  }
});

router.put('/users/:id/make-admin', adminAuth, async (req, res) => {
  try {
    await User.updateOne({ _id: req.params.id }, { $set: { isAdmin: true } });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update user' });
  }
});

// ── Phone Numbers ─────────────────────────────────────────────────────────────
router.get('/numbers', adminAuth, async (req, res) => {
  try {
    const numbers = await PhoneNumber.find().sort({ country_code: 1, number: 1 }).lean();
    res.json(numbers.map(n => ({ ...n, id: n._id })));
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch numbers' });
  }
});

router.post('/numbers', adminAuth, async (req, res) => {
  try {
    const { number, country_code, country_name } = req.body;
    if (!number || !country_code || !country_name) return res.status(400).json({ error: 'number, country_code, and country_name required' });

    const doc = await PhoneNumber.create({ _id: uuidv4(), number, country_code: country_code.toUpperCase(), country_name });
    res.status(201).json({ ...doc.toObject(), id: doc._id });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: 'Number already exists' });
    res.status(500).json({ error: 'Failed to add number' });
  }
});

router.put('/numbers/:id', adminAuth, async (req, res) => {
  try {
    const { is_active } = req.body;
    await PhoneNumber.updateOne({ _id: req.params.id }, { $set: { is_active: !!is_active } });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update number' });
  }
});

router.delete('/numbers/:id', adminAuth, async (req, res) => {
  try {
    await PhoneNumber.deleteOne({ _id: req.params.id });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete number' });
  }
});

// ── Services ──────────────────────────────────────────────────────────────────
router.get('/services', adminAuth, async (req, res) => {
  try {
    const services = await Service.find().sort({ name: 1 }).lean();
    res.json(services.map(s => ({ ...s, id: s._id })));
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch services' });
  }
});

router.post('/services', adminAuth, async (req, res) => {
  try {
    const { id, name, price } = req.body;
    if (!id || !name || !price) return res.status(400).json({ error: 'id, name, and price required' });
    const doc = await Service.create({ _id: id.toLowerCase(), name, price: parseFloat(price) });
    res.status(201).json({ ...doc.toObject(), id: doc._id });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: 'Service ID already exists' });
    res.status(500).json({ error: 'Failed to add service' });
  }
});

router.put('/services/:id', adminAuth, async (req, res) => {
  try {
    const { name, price, is_active } = req.body;
    const update = {};
    if (name != null) update.name = name;
    if (price != null) update.price = parseFloat(price);
    if (is_active != null) update.is_active = !!is_active;
    await Service.updateOne({ _id: req.params.id }, { $set: update });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update service' });
  }
});

// ── Manual Crypto Deposits ────────────────────────────────────────────────────

// List pending manual crypto deposits
router.get('/crypto-pending', adminAuth, async (req, res) => {
  try {
    const pending = await Transaction.find({ type: { $in: ['crypto_manual_pending', 'deposit_pending'] }, status: 'pending' })
      .sort({ created_at: -1 })
      .lean();
    const users = await User.find({ _id: { $in: pending.map(p => p.user_id) } }).select('email name').lean();
    const byUser = Object.fromEntries(users.map(u => [u._id, u]));
    res.json(pending.map(p => ({
      id: p._id,
      user: byUser[p.user_id] || { email: 'Unknown' },
      amount: p.amount,
      type: p.type,
      description: p.description,
      // On-chain details needed to verify before confirming
      chain: p.metadata?.chain || null,
      address: p.metadata?.address || null,
      expectedCryptoAmount: p.metadata?.expectedCryptoAmount ?? null,
      userSubmittedTxid: p.metadata?.userSubmittedTxid || null,
      seenTxid: p.metadata?.seenTxid || null,
      confirmations: p.metadata?.confirmations ?? null,
      confirmationsRequired: p.metadata?.confirmationsRequired ?? null,
      created_at: p.created_at,
      status: p.status
    })));
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch pending deposits' });
  }
});

// Confirm a manual crypto deposit and credit the user
router.post('/crypto-pending/:id/confirm', adminAuth, async (req, res) => {
  try {
    // Atomically claim the deposit so the crypto monitor can't credit it
    // concurrently (which would double-credit the user).
    const tx = await Transaction.findOneAndUpdate(
      { _id: req.params.id, type: { $in: ['crypto_manual_pending', 'deposit_pending'] }, status: 'pending' },
      { $set: { status: 'completed' } },
      { new: true }
    );
    if (!tx) return res.status(404).json({ error: 'Pending deposit not found or already processed' });

    await User.updateOne(
      { _id: tx.user_id },
      [ { $set: { balance: { $round: [{ $add: ['$balance', tx.amount] }, 2] } } } ]
    );
    await Transaction.updateOne(
      { _id: tx._id },
      { $set: { description: (tx.description || '').replace(' - txid:', ' confirmed - txid:') } }
    );

    res.json({ success: true, credited: tx.amount, user_id: tx.user_id });
  } catch (error) {
    res.status(500).json({ error: 'Failed to confirm deposit' });
  }
});

// Reject a manual crypto deposit
router.post('/crypto-pending/:id/reject', adminAuth, async (req, res) => {
  try {
    const tx = await Transaction.findOne({ _id: req.params.id, type: { $in: ['crypto_manual_pending', 'deposit_pending'] }, status: 'pending' });
    if (!tx) return res.status(404).json({ error: 'Pending deposit not found' });

    tx.status = 'rejected';
    await tx.save();
    res.json({ success: true, rejected: tx._id });
  } catch (error) {
    res.status(500).json({ error: 'Failed to reject deposit' });
  }
});

// ── Activations ───────────────────────────────────────────────────────────────
router.get('/activations', adminAuth, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 30;
    const statusFilter = req.query.status ? { status: req.query.status } : {};

    const [activations, total] = await Promise.all([
      Activation.find(statusFilter)
        .sort({ created_at: -1 }).skip((page - 1) * limit).limit(limit)
        .populate('phone_number_id', 'number country_code')
        .populate('service_id', 'name price')
        .populate('user_id', 'email name')
        .lean(),
      Activation.countDocuments(statusFilter)
    ]);

    res.json({
      activations: activations.map(a => ({
        id: a._id,
        user: { email: a.user_id?.email, name: a.user_id?.name },
        number: a.phone_number_id?.number,
        country: a.phone_number_id?.country_code,
        service: a.service_id?.name,
        price: a.service_id?.price,
        status: a.status,
        code: a.code,
        message: a.message,
        created_at: a.created_at,
        expires_at: a.expires_at
      })),
      total,
      page,
      pages: Math.ceil(total / limit)
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch activations' });
  }
});

// ── Release all idle Twilio numbers to stop monthly billing ───────────────────

router.post('/provider/release-idle-twilio', adminAuth, async (req, res) => {
  try {
    const activeIds = await Activation.distinct('phone_number_id', {
      status: { $in: ['smsRequested', 'retryRequested'] },
      expires_at: { $gt: new Date() }
    });

    const twilioNumbers = await PhoneNumber.find({
      provider: 'twilio',
      is_active: true,
      _id: { $nin: activeIds }
    }).lean();

    if (twilioNumbers.length === 0) return res.json({ released: 0, message: 'No idle Twilio numbers to release' });

    const provider = new TwilioProvider();
    let released = 0;
    for (const n of twilioNumbers) {
      try {
        await provider.release(n.provider_sid);
        await PhoneNumber.updateOne({ _id: n._id }, { $set: { is_active: false } });
        released++;
      } catch (err) {
        req.logger.error(`Failed to release ${n.number}:`, err.message);
      }
    }

    res.json({ released, message: `Released ${released} idle Twilio number(s)` });
  } catch (error) {
    res.status(500).json({ error: 'Failed to release Twilio numbers' });
  }
});

// ── 5SIM status ───────────────────────────────────────────────────────────────

router.get('/provider/fivesim-status', adminAuth, async (req, res) => {
  try {
    const FiveSimProvider = require('../providers/fivesim');
    const fivesim = new FiveSimProvider();
    if (!fivesim.configured) return res.json({ configured: false });
    const { balance, currency } = await fivesim.getBalance();
    res.json({ configured: true, balance, currency, activeForActivations: balance > 0 });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch 5SIM status' });
  }
});

module.exports = router;
