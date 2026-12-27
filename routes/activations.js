const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { body, validationResult } = require('express-validator');
const Database = require('../database');
const SMSGateway = require('../sms-gateway');
const { authenticateToken } = require('./auth');
const { getProviders, providerByName } = require('../providers');
const { getSellPrice } = require('../services/pricing');
const User = require('../models/User');
const Activation = require('../models/Activation');
const PhoneNumber = require('../models/PhoneNumber');

const COUNTRY_NAMES = {
  US: 'United States', GB: 'United Kingdom', CA: 'Canada',
  DE: 'Germany', FR: 'France', AU: 'Australia'
};

const router = express.Router();
const db = new Database();
const smsGateway = new SMSGateway();

// Request new activation (requires authentication)
router.post('/', authenticateToken, [
  body('serviceId').notEmpty().withMessage('Service ID is required'),
  body('countryId').isLength({ min: 2, max: 2 }).withMessage('Country ID must be 2 characters'),
  body('channel').optional().isIn(['sms', 'call']).withMessage('Channel must be sms or call'),
  body('webhook_url').optional().isURL({ require_protocol: true }).withMessage('webhook_url must be a valid URL')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const { serviceId, countryId, channel = 'sms', webhook_url } = req.body;
    const userId = req.userId;
    const io = req.io;
    const logger = req.logger;

    logger.info(`New activation request: ${serviceId} for ${countryId} by user ${userId}`);

    // Get service price — dynamic from 5sim, fallback to static
    const services = await db.getServices();
    const service = services.find(s => s.id === serviceId);
    if (!service) {
      return res.status(404).json({ error: 'Service not found' });
    }

    // Get dynamic price for this country/service
    const pricing = await getSellPrice(countryId.toUpperCase(), serviceId);
    const price = pricing ? pricing.sellPrice : service.price;
    const cost = pricing ? pricing.cost : 0;

    if (!pricing) {
      return res.status(404).json({ error: 'Service not available in this country' });
    }

    // Ordered usable providers — 5sim first, SMS-Activate as fallback.
    // We try each in turn so a country 5sim doesn't carry (e.g. Russia,
    // China) or a temporary 5sim outage doesn't block the sale.
    const providers = await getProviders(false);
    // Purchase from the same provider that priced this activation first —
    // quoting provider A's cost then buying from provider B can invert the
    // margin. Remaining providers stay as fallback for stock/outage races.
    if (pricing && pricing.provider) {
      providers.sort((a, b) =>
        (a.name === pricing.provider ? -1 : 0) - (b.name === pricing.provider ? -1 : 0));
    }
    // Simulation mode (fake SMS) must be explicitly enabled — never infer it
    // from NODE_ENV, since a missing/misconfigured NODE_ENV on a deployed
    // instance would sell fake activations for real money.
    const allowSimulation = process.env.ALLOW_SIMULATION === 'true' && process.env.NODE_ENV !== 'production';

    // Check user balance first — if they can't afford it, tell them to deposit
    const userCheck = await User.findById(userId);
    if (!userCheck || userCheck.balance < price) {
      return res.status(402).json({
        error: 'Insufficient balance. Please add funds to continue.',
        required: price,
        current: userCheck?.balance || 0
      });
    }

    if (providers.length === 0 && !allowSimulation) {
      // Provider unavailable — generic error, don't expose internal details
      return res.status(503).json({
        error: 'Service temporarily unavailable. Please try again in a few minutes or contact support.'
      });
    }

    // Static pool availability only matters in simulation mode —
    // a real provider purchases fresh numbers on demand.
    let availableNumbers = [];
    if (providers.length === 0) {
      const phoneNumbers = await db.getPhoneNumbers(countryId);
      const busyIds = await Activation.distinct('phone_number_id', {
        status: { $in: ['smsRequested', 'retryRequested'] },
        expires_at: { $gt: new Date() }
      });
      availableNumbers = phoneNumbers.filter(p => !busyIds.some(b => String(b) === String(p.id)));
      if (availableNumbers.length === 0) {
        return res.status(404).json({ error: 'No available numbers for this country' });
      }
    }

    // Atomically deduct balance only if sufficient funds (prevents double-spend race)
    const user = await User.findOneAndUpdate(
      { _id: userId, balance: { $gte: price } },
      { $inc: { balance: -price } },
      { new: true }
    );
    if (!user) {
      const existing = await db.getUserById(userId);
      if (!existing) return res.status(404).json({ error: 'User not found' });
      return res.status(402).json({
        error: 'Insufficient balance',
        required: price,
        current: existing.balance
      });
    }
    const newBalance = user.balance;

    const refundUser = async (reason) => {
      await User.updateOne({ _id: userId }, { $inc: { balance: price } });
      await db.addTransaction({
        id: uuidv4(),
        user_id: userId,
        type: 'refund',
        amount: price,
        description: `Refund: ${reason}`,
        status: 'completed'
      });
    };

    if (providers.length > 0) {
      // ── Real provider flow: reuse an idle pool number or buy one, SMS arrives via webhook ──
      try {
        const busyPhoneIds = await Activation.distinct('phone_number_id', {
          status: { $in: ['smsRequested', 'retryRequested'] },
          expires_at: { $gt: new Date() }
        });

        // A number that already delivered a code for THIS service is burned for it
        // (e.g. WhatsApp won't send a fresh registration code to a registered number).
        // It can still be sold for OTHER services.
        const burnedForServiceIds = await Activation.distinct('phone_number_id', {
          service_id: serviceId,
          status: 'smsReceived'
        });

        const excludedIds = [...new Set([...busyPhoneIds.map(String), ...burnedForServiceIds.map(String)])];
        const excludedDocs = await PhoneNumber.find({ _id: { $in: excludedIds } }).lean();
        const excludedNumbers = excludedDocs.map(p => p.number);

        // Try providers in priority order — 5sim first, SMS-Activate fallback.
        // A provider that doesn't carry this country/service throws and we move on.
        let purchase = null;
        let lastErr = null;
        for (const p of providers) {
          try {
            purchase = await p.acquireNumber(countryId, excludedNumbers, serviceId, { channel });
            break;
          } catch (err) {
            lastErr = err;
            logger.warn(`Provider ${p.name} failed for ${serviceId}/${countryId}: ${err.message}`);
          }
        }
        if (!purchase) throw lastErr || new Error('All providers failed');
        const cc = countryId.toUpperCase();

        let phoneDoc = await PhoneNumber.findOne({ number: purchase.number });
        if (!phoneDoc) {
          phoneDoc = await PhoneNumber.create({
            _id: uuidv4(),
            number: purchase.number,
            country_code: cc,
            country_name: COUNTRY_NAMES[cc] || cc,
            is_active: true,
            provider: purchase.provider,
            provider_sid: purchase.providerOrderId
          });
        } else if (!phoneDoc.is_active || phoneDoc.provider === 'pool') {
          phoneDoc.is_active = true;
          phoneDoc.provider = purchase.provider;
          phoneDoc.provider_sid = purchase.providerOrderId;
          await phoneDoc.save();
        }

        const id = uuidv4();
        const expires_at = new Date(Date.now() + 15 * 60 * 1000);
        await Activation.create({
          _id: id,
          user_id: userId,
          phone_number_id: phoneDoc._id,
          service_id: serviceId,
          expires_at,
          provider: purchase.provider,
          provider_order_id: purchase.providerOrderId,
          channel,
          webhook_url: webhook_url || null,
          price: price
        });

        await db.addTransaction({
          id: uuidv4(),
          user_id: userId,
          type: 'purchase',
          amount: -price,
          description: `Purchased ${service.name} number (${purchase.provider}${channel === 'call' ? ', voice call' : ''})`,
          status: 'completed'
        });

        logger.info(`Activation ${id}: bought ${purchase.number} via ${purchase.provider} for user ${userId}`);

        return res.json({
          id,
          number: purchase.number,
          status: 'smsRequested',
          expires_at,
          remaining_balance: newBalance,
          price: price,
          cost: cost
        });
      } catch (err) {
        logger.error('Provider purchase failed:', err.response?.data || err.message);
        await refundUser('number purchase failed');
        return res.status(502).json({ error: 'Could not acquire a number right now. Your balance was not charged.' });
      }
    }

    // ── Simulation fallback (no provider configured) ──
    if (availableNumbers.length === 0) {
      await refundUser('no numbers available');
      return res.status(404).json({ error: 'No available numbers for this country. Your balance was not charged.' });
    }

    const selectedNumber = availableNumbers[Math.floor(Math.random() * availableNumbers.length)];

    await db.addTransaction({
      id: uuidv4(),
      user_id: userId,
      type: 'purchase',
      amount: -price,
      description: `Purchased ${service.name} number`,
      status: 'completed'
    });

    const id = uuidv4();
    const expires_at = new Date(Date.now() + 15 * 60 * 1000);
    await Activation.create({
      _id: id,
      user_id: userId,
      phone_number_id: selectedNumber.id,
      service_id: serviceId,
      expires_at,
      provider: 'simulation',
      webhook_url: webhook_url || null,
      price: price
    });

    logger.info(`Activation created (simulation): ${id} with number ${selectedNumber.number} for user ${userId}`);

    smsGateway.processSMS(id, serviceId, selectedNumber.number, io).then(async (smsData) => {
      await db.updateActivationStatus(id, 'smsReceived', smsData.message, smsData.code);
      logger.info(`SMS delivered for activation ${id}: ${smsData.code}`);
    }).catch(error => {
      logger.error(`SMS processing failed for activation ${id}:`, error);
    });

    res.json({
      id,
      number: selectedNumber.number,
      status: 'smsRequested',
      expires_at,
      remaining_balance: newBalance,
      price: price
    });

  } catch (error) {
    req.logger.error('Error creating activation:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get activation data
router.get('/:activationId', authenticateToken, async (req, res) => {
  try {
    const { activationId } = req.params;
    const userId = req.userId;
    
    const activation = await db.getActivation(activationId);
    if (!activation) {
      return res.status(404).json({ error: 'Activation not found' });
    }

    // Verify user owns this activation
    if (activation.user_id !== userId) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Report expiry but DON'T write status='expired' here — the sweeper owns
    // that transition because it also issues the refund. If we mark it expired
    // first, the sweeper's status filter skips it and the user never gets
    // refunded.
    const now = new Date();
    const expiresAt = new Date(activation.expires_at);
    const effectiveStatus = (now > expiresAt && ['smsRequested', 'retryRequested'].includes(activation.status))
      ? 'expired'
      : activation.status;

    res.json({
      id: activation.id,
      status: effectiveStatus,
      message: activation.message,
      code: activation.code,
      number: activation.number,
      service: activation.service_name,
      channel: activation.channel || 'sms',
      created_at: activation.created_at,
      expires_at: activation.expires_at
    });

  } catch (error) {
    req.logger.error('Error getting activation:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Retry activation with new SMS
router.post('/:activationId/retry', authenticateToken, async (req, res) => {
  try {
    const { activationId } = req.params;
    const userId = req.userId;
    
    const activation = await db.getActivation(activationId);
    if (!activation) {
      return res.status(404).json({ error: 'Activation not found' });
    }

    // Verify user owns this activation
    if (activation.user_id !== userId) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Only pending activations may be retried — retrying a completed or
    // cancelled one would flip it back to pending and the sweeper would
    // refund a purchase the user already consumed (free-money exploit).
    if (!['smsRequested', 'retryRequested'].includes(activation.status)) {
      return res.status(400).json({ error: `Cannot retry an activation with status '${activation.status}'` });
    }

    // Update status to retry requested
    await db.updateActivationStatus(activationId, 'retryRequested');

    // With a real provider, the user must request a resend from the target service —
    // the SMS will arrive via webhook. Only simulate when no provider is configured.
    if (activation.provider && activation.provider !== 'simulation') {
      return res.json({
        id: activationId,
        status: 'retryRequested',
        message: 'Request a new code in the app you are verifying. It will appear here automatically.'
      });
    }

    // Simulate new SMS after delay
    setTimeout(async () => {
      const codes = ['2468', '1357', '9753', '8642', '1928'];
      const randomCode = codes[Math.floor(Math.random() * codes.length)];
      const message = `Your new verification code is: ${randomCode}`;
      
      await db.updateActivationStatus(activationId, 'smsReceived', message, randomCode);
    }, Math.random() * 15000 + 5000);

    res.json({
      id: activationId,
      status: 'retryRequested',
      message: 'New SMS requested'
    });

  } catch (error) {
    req.logger.error('Error retrying activation:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Cancel an activation — instant refund, number returns to the pool for reuse
router.post('/:activationId/cancel', authenticateToken, async (req, res) => {
  try {
    const { activationId } = req.params;
    const userId = req.userId;

    const activation = await Activation.findOne({ _id: activationId, user_id: userId });
    if (!activation) {
      return res.status(404).json({ error: 'Activation not found' });
    }

    if (!['smsRequested', 'retryRequested'].includes(activation.status)) {
      return res.status(400).json({ error: `Cannot cancel an activation with status '${activation.status}'` });
    }

    // Atomically claim refund AND cancel in one write — the status guard
    // means an SMS arriving mid-request can't be overwritten by 'cancelled'
    // (which would give the user a refund AND the code).
    let refunded = 0;
    const claimFilter = {
      _id: activationId, user_id: userId,
      status: { $in: ['smsRequested', 'retryRequested'] },
      ...(activation.price > 0 ? { refunded: { $ne: true } } : {}),
    };
    const claimUpdate = activation.price > 0
      ? { $set: { refunded: true, status: 'cancelled' } }
      : { $set: { status: 'cancelled' } };
    const claimed = await Activation.findOneAndUpdate(claimFilter, claimUpdate, { new: true });

    if (!claimed) {
      return res.status(409).json({ error: 'Activation state changed — refresh and try again' });
    }

    if (activation.price > 0) {
      await User.updateOne({ _id: userId }, { $inc: { balance: activation.price } });
      await db.addTransaction({
        id: uuidv4(),
        user_id: userId,
        type: 'refund',
        amount: activation.price,
        description: `Refund: activation cancelled (${activationId})`,
        status: 'completed'
      });
      refunded = activation.price;
    }

    // Cancel the upstream order so the provider stops reserving it
    if (activation.provider && activation.provider !== 'simulation' && activation.provider_order_id) {
      const provider = providerByName(activation.provider);
      provider?.cancelOrder?.(activation.provider_order_id).catch(() => {});
    }

    const user = await db.getUserById(userId);
    res.json({ success: true, status: 'cancelled', refunded, balance: user.balance });
  } catch (error) {
    req.logger.error('Error cancelling activation:', error);
    res.status(500).json({ error: 'Failed to cancel activation' });
  }
});

// Get activations history
router.get('/', authenticateToken, async (req, res) => {
  try {
    const userId = req.userId;
    const activations = await db.getUserActivations(userId);

    res.json(activations.map(activation => ({
      id: activation.id,
      status: activation.status,
      message: activation.message,
      code: activation.code,
      number: activation.number,
      service: activation.service_name,
      created_at: activation.created_at,
      expires_at: activation.expires_at
    })));

  } catch (error) {
    req.logger.error('Error getting activations history:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
