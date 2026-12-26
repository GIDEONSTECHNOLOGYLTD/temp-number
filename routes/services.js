const express = require('express');
const Database = require('../database');
const { getSupportedIsoCodes, getCountryName, isoTo5sim } = require('../utils/countries');
const FiveSimProvider = require('../providers/fivesim');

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

// Get all countries — sourced from 5sim's supported country list
router.get('/countries', async (req, res) => {
  try {
    const isoCodes = getSupportedIsoCodes();
    const countries = isoCodes.map(iso => ({
      code: iso.toLowerCase(),
      name: getCountryName(iso),
      fiveSimName: isoTo5sim(iso),
      availableNumbers: 0, // 5sim provides numbers on-demand per activation
    })).sort((a, b) => a.name.localeCompare(b.name));

    res.json(countries);
  } catch (error) {
    req.logger.error('Error getting countries:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get pricelist by services — all 5sim countries
router.get('/pricelist', async (req, res) => {
  try {
    const services = await db.getServices();
    const isoCodes = getSupportedIsoCodes();
    const countries = isoCodes.map(iso => ({
      code: iso.toLowerCase(),
      name: getCountryName(iso),
    }));

    const pricelist = services.map(service => ({
      serviceId: service.id,
      serviceName: service.name,
      countries: countries.map(country => ({
        countryId: country.code,
        countryName: country.name,
        price: service.price,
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

// Get single service price and availability
router.get('/:serviceId/countries/:countryId', async (req, res) => {
  try {
    const { serviceId, countryId } = req.params;

    const services = await db.getServices();
    const service = services.find(s => s.id === serviceId);

    if (!service) {
      return res.status(404).json({ error: 'Service not found' });
    }

    // Check if country is supported by 5sim
    const fiveSimCountry = isoTo5sim(countryId.toUpperCase());
    if (!fiveSimCountry) {
      return res.status(404).json({ error: 'Country not supported' });
    }

    res.json({
      serviceId: service.id,
      serviceName: service.name,
      countryId: countryId.toLowerCase(),
      price: service.price,
      available: true,
      availableNumbers: 0, // 5sim provides on-demand
    });
  } catch (error) {
    req.logger.error('Error getting service availability:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
