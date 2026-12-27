const express = require('express');
const SMSGateway = require('../sms-gateway');
const Database = require('../database');
const { TwilioProvider } = require('../providers');

const router = express.Router();
const db = new Database();
const smsGateway = new SMSGateway();

// Twilio webhook endpoint
router.post('/twilio', async (req, res) => {
  try {
    // Verify the request genuinely came from Twilio whenever Twilio
    // credentials are configured — regardless of which provider is currently
    // active for activations. Without this, anyone could forge an SMS and
    // mark activations as received with fake codes.
    const twilio = new TwilioProvider();
    if (twilio.configured) {
      const url = `${process.env.APP_URL}/api/webhooks/twilio`;
      const signature = req.headers['x-twilio-signature'];
      if (!twilio.validateSignature(url, req.body, signature)) {
        req.logger.warn('Twilio webhook rejected: invalid signature');
        return res.status(403).send('Forbidden');
      }
    } else {
      // No Twilio account configured → no legitimate Twilio traffic can exist.
      req.logger.warn('Twilio webhook rejected: provider not configured');
      return res.status(403).send('Forbidden');
    }

    const smsData = smsGateway.processTwilioWebhook(req.body);
    
    // Find activation by phone number
    const phoneNumbers = await db.getPhoneNumbers();
    const phoneNumber = phoneNumbers.find(p => p.number === smsData.to);
    
    if (phoneNumber) {
      // Find active activation for this number
      const activation = await db.getActiveActivationByPhone(phoneNumber.id);
      
      if (activation) {
        // Extract verification code from message
        const codeMatch = smsData.body.match(/\b\d{4,8}\b/);
        const code = codeMatch ? codeMatch[0] : null;
        
        await db.updateActivationStatus(activation.id, 'smsReceived', smsData.body, code);
        
        // Emit via WebSocket
        req.io.to(`activation-${activation.id}`).emit('activation-sms', {
          id: activation.id,
          from: smsData.from || activation.service_id,
          message: smsData.body,
          code,
          timestamp: new Date().toISOString()
        });
        
        req.logger.info(`Real SMS processed for activation ${activation.id}`);

        // Notify API consumers via per-activation webhook
        if (activation.webhook_url) {
          const axios = require('axios');
          axios.post(activation.webhook_url, {
            event: 'sms.received',
            activationId: activation.id,
            status: 'smsReceived',
            code,
            message: smsData.body,
            phoneNumber: smsData.to,
            service: activation.service_id,
            timestamp: new Date().toISOString(),
          }, { timeout: 10000 }).catch(() => {});
        }

        // Broadcast to all clients for the public feed
        req.io.emit('public-sms', {
          from: smsData.from,
          to: smsData.to,
          message: smsData.body,
          service: activation.service_name, // Assuming service name is on activation
          country_code: phoneNumber.country_code,
          timestamp: new Date().toISOString()
        });
      }
    }
    
    res.status(200).send('OK');
  } catch (error) {
    req.logger.error('Twilio webhook error:', error);
    res.status(500).send('Error');
  }
});

// Vonage webhook endpoint — no Vonage provider exists, so this is gated
// behind an optional shared secret. Without VONAGE_WEBHOOK_SECRET set the
// endpoint is disabled to prevent forged-SMS injection.
router.post('/vonage', async (req, res) => {
  try {
    const secret = process.env.VONAGE_WEBHOOK_SECRET;
    if (!secret || req.headers['x-webhook-secret'] !== secret) {
      req.logger.warn('Vonage webhook rejected: not configured or bad secret');
      return res.status(403).send('Forbidden');
    }

    const smsData = smsGateway.processVonageWebhook(req.body);
    
    // Similar processing as Twilio
    const phoneNumbers = await db.getPhoneNumbers();
    const phoneNumber = phoneNumbers.find(p => p.number === smsData.to);
    
    if (phoneNumber) {
      const activation = await db.getActiveActivationByPhone(phoneNumber.id);
      
      if (activation) {
        const codeMatch = smsData.body.match(/\b\d{4,8}\b/);
        const code = codeMatch ? codeMatch[0] : null;
        
        await db.updateActivationStatus(activation.id, 'smsReceived', smsData.body, code);
        
        req.io.to(`activation-${activation.id}`).emit('activation-sms', {
          id: activation.id,
          from: smsData.from || activation.service_id,
          message: smsData.body,
          code,
          timestamp: new Date().toISOString()
        });
        
        req.logger.info(`Real SMS processed for activation ${activation.id}`);

        // Broadcast to all clients for the public feed
        req.io.emit('public-sms', {
          from: smsData.from,
          to: smsData.to,
          message: smsData.body,
          service: activation.service_name, // Assuming service name is on activation
          country_code: phoneNumber.country_code,
          timestamp: new Date().toISOString()
        });
      }
    }
    
    res.status(200).send('OK');
  } catch (error) {
    req.logger.error('Vonage webhook error:', error);
    res.status(500).send('Error');
  }
});

module.exports = router;
