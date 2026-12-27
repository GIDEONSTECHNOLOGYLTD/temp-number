const express = require('express');
const Database = require('../database');
const { getSupportedIsoCodes, getCountryName, isoTo5sim, COUNTRY_NAMES, isoNameToCode } = require('../utils/countries');
const FiveSimProvider = require('../providers/fivesim');
const { getSellPrice, getCountryPrices } = require('../services/pricing');

const router = express.Router();
const db = new Database();
const fivesim = new FiveSimProvider();

// Public success-rate stats per service — the transparency competitors lack.
// rate = delivered codes / completed attempts (cancelled before delivery still counts as attempt)
router.get('/stats', async (req, res) => {
  try {
    const Activation = require('../models/Activation');
    const rows = await Activation.aggregate([
      { $group: {
        _id: '$service_id',
        total: { $sum: 1 },
        received: { $sum: { $cond: [{ $eq: ['$status', 'smsReceived'] }, 1, 0] } }
      } }
    ]);
    const stats = {};
    for (const r of rows) {
      stats[r._id] = {
        total: r.total,
        received: r.received,
        rate: r.total > 0 ? Math.round((r.received / r.total) * 100) : null
      };
    }
    res.json(stats);
  } catch (error) {
    req.logger.error('Error getting stats:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get all services
router.get('/', async (req, res) => {
  try {
    const services = await db.getServices();
    res.json(services);
  } catch (error) {
    req.logger.error('Error getting services:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get all countries — union of 5sim's list and SMS-Activate's (adds Russia,
// China and other markets 5sim doesn't carry). `providers` field shows which
// backends can serve each country.
router.get('/countries', async (req, res) => {
  try {
    const isoSet = new Set(getSupportedIsoCodes());
    const providerMap = {}; // iso -> [providers]
    for (const iso of isoSet) providerMap[iso] = ['fivesim'];

    // Merge SMS-Activate countries (best-effort — provider may be unconfigured
    // or unreachable; the 5sim list still returns in that case)
    try {
      const SmsActivateProvider = require('../providers/smsactivate');
      const sa = new SmsActivateProvider();
      if (sa.configured) {
        const { engToId } = await sa.getCountries();
        // Resolve SMS-Activate eng names → ISO: first our display names,
        // then Intl.DisplayNames (covers countries outside 5sim's list).
        const nameToIso = {};
        for (const [iso, name] of Object.entries(COUNTRY_NAMES)) {
          nameToIso[name.toLowerCase()] = iso;
        }
        for (const engName of engToId.keys()) {
          if (!nameToIso[engName]) {
            const iso = isoNameToCode(engName);
            if (iso) nameToIso[engName] = iso;
          }
        }
        const seenIso = new Set();
        for (const [engName, saId] of engToId) {
          const iso = nameToIso[engName];
          if (iso && !seenIso.has(iso)) {
            seenIso.add(iso);
            isoSet.add(iso);
            providerMap[iso] = [...new Set([...(providerMap[iso] || []), 'smsactivate'])];
          }
        }
      }
    } catch (_) { /* SMS-Activate catalog unavailable — 5sim list suffices */ }

    const countries = [...isoSet].map(iso => ({
      code: iso.toLowerCase(),
      name: getCountryName(iso),
      fiveSimName: isoTo5sim(iso),
      providers: providerMap[iso] || [],
      availableNumbers: 0, // providers supply numbers on-demand per activation
    })).sort((a, b) => a.name.localeCompare(b.name));

    res.json(countries);
  } catch (error) {
    req.logger.error('Error getting countries:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get pricelist by services — dynamic pricing from 5sim
router.get('/pricelist', async (req, res) => {
  try {
    const services = await db.getServices();
    const isoCodes = getSupportedIsoCodes();

    // Get prices for a representative country (US) as base
    // Individual country prices available via /:serviceId/countries/:countryId
    const pricelist = services.map(service => ({
      serviceId: service.id,
      serviceName: service.name,
      basePrice: service.price, // fallback if 5sim unavailable
      countries: isoCodes.map(iso => ({
        countryId: iso.toLowerCase(),
        countryName: getCountryName(iso),
        price: service.price, // will be overridden by dynamic pricing
        available: true,
      }))
    }));

    res.json(pricelist);
  } catch (error) {
    req.logger.error('Error getting pricelist:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get pricelist by countries — all 5sim countries
router.get('/pricelist/countries', async (req, res) => {
  try {
    const services = await db.getServices();
    const isoCodes = getSupportedIsoCodes();

    const pricelist = isoCodes.map(iso => ({
      countryId: iso.toLowerCase(),
      countryName: getCountryName(iso),
      services: services.map(service => ({
        serviceId: service.id,
        serviceName: service.name,
        price: service.price,
        available: true,
      }))
    }));

    res.json(pricelist);
  } catch (error) {
    req.logger.error('Error getting country pricelist:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get single service price and availability — dynamic pricing from 5sim
router.get('/:serviceId/countries/:countryId', async (req, res) => {
  try {
    const { serviceId, countryId } = req.params;

    const services = await db.getServices();
    const service = services.find(s => s.id === serviceId);

    if (!service) {
      return res.status(404).json({ error: 'Service not found' });
    }

    // Get dynamic price — tries 5sim first, then SMS-Activate (covers
    // countries like Russia/China that 5sim doesn't carry)
    const pricing = await getSellPrice(countryId.toUpperCase(), serviceId);
    if (!pricing) {
      return res.status(404).json({ error: 'Service not available in this country' });
    }

    res.json({
      serviceId: service.id,
      serviceName: service.name,
      countryId: countryId.toLowerCase(),
      price: pricing.sellPrice,
      cost: pricing.cost,
      margin: pricing.margin,
      available: pricing.qty > 0,
      availableNumbers: pricing.qty,
    });
  } catch (error) {
    req.logger.error('Error getting service availability:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
