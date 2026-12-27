const { v4: uuidv4 } = require('uuid');
const Activation = require('../models/Activation');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const PhoneNumber = require('../models/PhoneNumber');

// Refund a single activation if it never received an SMS.
// The refunded flag is claimed atomically so concurrent sweeps/cancels
// can never double-refund the same activation.
async function refundActivation(activation, io, logger) {
  if (!activation.price || activation.price <= 0) return;

  const claimed = await Activation.findOneAndUpdate(
    {
      _id: activation._id,
      refunded: { $ne: true },
      // Status guard: never refund an activation that delivered an SMS
      // between the sweep's find() and this claim.
      status: { $in: ['smsRequested', 'retryRequested'] },
    },
    { $set: { refunded: true, status: 'expired' } },
    { new: true }
  );
  if (!claimed) return; // someone else already refunded

  await User.updateOne({ _id: activation.user_id }, { $inc: { balance: activation.price } });
  await Transaction.create({
    _id: uuidv4(),
    user_id: activation.user_id,
    type: 'refund',
    amount: activation.price,
    description: `Auto-refund: no SMS received (activation ${activation._id})`,
    status: 'completed'
  });

  logger?.info(`Refunded $${activation.price} to user ${activation.user_id} (activation ${activation._id})`);
}

// Expire stale activations: refund the user, notify the client.
// Numbers are NOT released — they stay in the pool and get reused by future
// activations (this is what makes the unit economics profitable).
async function sweepExpired(io, logger) {
  const expired = await Activation.find({
    status: { $in: ['smsRequested', 'retryRequested'] },
    expires_at: { $lt: new Date() }
  }).lean();

  for (const activation of expired) {
    try {
      // Race guard: an SMS may have arrived between expires_at and this sweep.
      // Check the provider order first — if the code already landed, deliver
      // it instead of refunding (otherwise we'd pay the provider AND refund).
      if (['fivesim', '5sim', 'smsactivate'].includes(activation.provider) && activation.provider_order_id) {
        const { providerByName } = require('../providers');
        const provider = providerByName(activation.provider);
        if (provider && provider.configured) {
          try {
            const order = await provider.checkOrder(activation.provider_order_id);
            if (order.status === 'RECEIVED' && order.code) {
              await Activation.updateOne({ _id: activation._id }, {
                $set: {
                  status: 'smsReceived',
                  code: order.code,
                  message: order.text || `Your code: ${order.code}`
                }
              });
              io?.to(`activation-${activation._id}`).emit('activation-sms', {
                id: activation._id,
                from: order.sender || activation.service_id,
                message: order.text || `Your code: ${order.code}`,
                code: order.code,
                channel: activation.channel || 'sms',
                timestamp: new Date().toISOString()
              });
              await provider.finishOrder(activation.provider_order_id).catch(() => {});
              logger?.info(`Late SMS delivered for expired-window activation ${activation._id}`);
              continue;
            }
          } catch (_) { /* fall through to normal expiry */ }

          // No code arrived — cancel the order so 5sim stops reserving it
          // (and refunds us if the provider supports it).
          await provider.cancelOrder(activation.provider_order_id).catch(() => {});
        }
      }

      await refundActivation(activation, io, logger);
      // Only mark expired if still pending — a concurrent SMS delivery or
      // cancel must not be overwritten.
      await Activation.updateOne(
        { _id: activation._id, status: { $in: ['smsRequested', 'retryRequested'] } },
        { $set: { status: 'expired' } }
      );

      io?.to(`activation-${activation._id}`).emit('activation-expired', {
        id: activation._id,
        status: 'expired',
        refunded: activation.price > 0
      });
    } catch (err) {
      logger?.error(`Sweep failed for activation ${activation._id}:`, err.message);
    }
  }
}

// Poll active provider orders for incoming SMS (providers have no webhooks).
// On RECEIVED: complete the activation, push the code over WebSocket, finish the order.
async function pollProviderOrders(io, logger) {
  const { providerByName } = require('../providers');

  const active = await Activation.find({
    provider: { $in: ['fivesim', '5sim', 'smsactivate'] },
    status: { $in: ['smsRequested', 'retryRequested'] },
    expires_at: { $gt: new Date() }
  });

  // Group by provider name to reuse one instance per provider
  const providers = {};
  const getProvider = (name) => {
    if (!providers[name]) providers[name] = providerByName(name);
    return providers[name];
  };

  for (const activation of active) {
    try {
      const provider = getProvider(activation.provider);
      if (!provider || !provider.configured) continue;
      const order = await provider.checkOrder(activation.provider_order_id);
      if (order.status === 'RECEIVED' && order.code) {
        // Atomic status transition — if the user cancelled or the sweeper
        // expired this activation concurrently, don't resurrect it (which
        // would deliver a code AND keep the refund = double payout).
        const updated = await Activation.findOneAndUpdate(
          { _id: activation._id, status: { $in: ['smsRequested', 'retryRequested'] } },
          {
            $set: {
              status: 'smsReceived',
              code: order.code,
              message: order.text || `Your code: ${order.code}`,
            }
          },
          { new: true }
        );
        if (!updated) continue;
        activation.status = 'smsReceived';
        activation.code = order.code;
        activation.message = updated.message;

        const isCall = activation.channel === 'call';
        const eventName = isCall ? 'activation-call' : 'activation-sms';
        const displayMessage = isCall
          ? `📞 Voice call received — your code: ${order.code}`
          : activation.message;

        io?.to(`activation-${activation._id}`).emit(eventName, {
          id: activation._id,
          from: isCall ? 'Voice Call' : (order.sender || activation.service_id),
          message: displayMessage,
          code: order.code,
          channel: activation.channel || 'sms',
          timestamp: new Date().toISOString()
        });

        // Public dashboard feed — same shape as the Twilio/Vonage webhook emits
        const phone = await PhoneNumber.findById(activation.phone_number_id).lean();
        io?.emit('public-sms', {
          from: isCall ? 'Voice Call' : (order.sender || activation.service_id),
          to: phone?.number,
          message: displayMessage,
          service: activation.service_id,
          country_code: phone?.country_code,
          timestamp: new Date().toISOString()
        });

        await provider.finishOrder(activation.provider_order_id).catch(() => {});
        logger?.info(`${activation.provider} SMS received for activation ${activation._id}: code ${order.code}`);

        // Notify API consumers via their per-activation webhook URL
        if (activation.webhook_url) {
          const axios = require('axios');
          axios.post(activation.webhook_url, {
            event: 'sms.received',
            activationId: activation._id,
            status: 'smsReceived',
            code: order.code,
            message: activation.message,
            phoneNumber: phone?.number,
            service: activation.service_id,
            timestamp: new Date().toISOString(),
          }, { timeout: 10000 }).catch(err =>
            logger?.warn(`Activation webhook failed for ${activation._id}: ${err.message}`)
          );
        }
      }
    } catch (err) {
      logger?.error(`Provider order poll failed for ${activation.provider_order_id}:`, err.message);
    }
  }
}

async function sweepCryptoDeposits(logger) {
  try {
    const stale = await Transaction.find({
      type: 'crypto_manual_pending',
      status: 'pending',
      created_at: { $lt: new Date(Date.now() - 24 * 60 * 60 * 1000) }
    });
    for (const tx of stale) {
      tx.status = 'expired';
      await tx.save();
      logger?.info(`Expired stale manual crypto deposit ${tx._id}`);
    }
  } catch (err) {
    logger?.error('Crypto deposit sweep error:', err.message);
  }
}

function startSweeper(io, logger, intervalMs = 60000) {
  setInterval(() => {
    sweepExpired(io, logger).catch(err => logger?.error('Sweeper error:', err.message));
  }, intervalMs);
  setInterval(() => {
    pollProviderOrders(io, logger).catch(err => logger?.error('Provider order poller error:', err.message));
  }, 20000);
  setInterval(() => {
    sweepCryptoDeposits(logger).catch(err => logger?.error('Crypto sweep error:', err.message));
  }, 15 * 60 * 1000);
  logger?.info('Activation lifecycle sweeper started');
}

module.exports = { startSweeper, sweepExpired, refundActivation, pollProviderOrders, pollFiveSimOrders: pollProviderOrders };

