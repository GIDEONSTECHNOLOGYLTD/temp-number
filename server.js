const mongoose = require('mongoose');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { createServer } = require('http');
const { Server } = require('socket.io');
const morgan = require('morgan');
const winston = require('winston');
require('dotenv').config();

const fs = require('fs');
const connectDB = require('./config/db');
const { validateEnv } = require('./config/env');
const User = require('./models/User');

const Database = require('./database');
const { router: authRoutes, authenticateToken } = require('./routes/auth');
const activationRoutes = require('./routes/activations');
const userRoutes = require('./routes/user');
const serviceRoutes = require('./routes/services');
const webhookRoutes = require('./routes/webhooks');
const paymentRoutes = require('./routes/payments');
const cryptoRoutes = require('./routes/crypto');
const cryptoMonitor = require('./services/cryptoMonitor');
const adminRoutes = require('./routes/admin');
const legacyApiRoutes = require('./routes/legacyApi');
const aiRoutes = require('./routes/ai');
const { startSweeper } = require('./services/lifecycle');
const { startBot } = require('./services/telegramBot');

// Logger setup
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ filename: 'error.log', level: 'error' }),
    new winston.transports.File({ filename: 'combined.log' }),
    new winston.transports.Console({
      format: winston.format.simple()
    })
  ]
});

const app = express();
// Hostless (and most PaaS) terminate TLS at a proxy — trust X-Forwarded-For
// so rate limiting and logs see real client IPs instead of the proxy's.
app.set('trust proxy', 1);
const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});
const PORT = process.env.PORT || 3000;

// Initialize database
const db = new Database();

// Logging middleware
app.use(morgan('combined', { stream: { write: message => logger.info(message.trim()) } }));

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://telegram.org"],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "https:", "'unsafe-inline'"],
      fontSrc: ["'self'", "https:", "data:"],
      imgSrc: ["'self'", "data:", "https://flagcdn.com"],
      connectSrc: ["'self'", "ws:", "wss:"],
      upgradeInsecureRequests: null
    }
  }
}));
app.use(cors());

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  message: { error: 'Too many requests from this IP, please try again later.' }
});
app.use('/api/', limiter);

// Body parsing middleware
app.use(express.json({
  limit: '10mb',
  // Keep the raw body for webhook signature verification (Paystack signs raw bytes)
  verify: (req, res, buf) => { req.rawBody = buf; }
}));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Serve static files
app.use(express.static('public'));

// Make io and db available to routes
app.use((req, res, next) => {
  req.io = io;
  req.db = db;
  req.logger = logger;
  req.authenticateToken = authenticateToken;
  next();
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/activations', activationRoutes);
app.use('/api/user', userRoutes);
app.use('/api/services', serviceRoutes);
app.use('/api/webhooks', webhookRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/crypto', cryptoRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/ai', aiRoutes);
app.use('/stubs', legacyApiRoutes);

// App routes — never cache HTML pages so users always get the latest version
const sendPage = (res, file) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(__dirname + '/public/' + file);
};

app.get('/', (req, res) => sendPage(res, 'app.html'));
app.get('/app', (req, res) => sendPage(res, 'app.html'));
app.get('/app/', (req, res) => sendPage(res, 'app.html'));
app.get('/dashboard', (req, res) => sendPage(res, 'dashboard.html'));
app.get('/admin', (req, res) => sendPage(res, 'admin.html'));
app.get('/app/funds', (req, res) => sendPage(res, 'funds.html'));
app.get('/app/settings', (req, res) => sendPage(res, 'settings.html'));
app.get('/app/create-account', (req, res) => sendPage(res, 'create-account.html'));
app.get('/reset-password', (req, res) => sendPage(res, 'reset-password.html'));
app.get('/developers', (req, res) => sendPage(res, 'developers.html'));
app.get('/api-docs', (req, res) => res.redirect('/developers'));

// Health check
app.get('/api/public/numbers', async (req, res) => {
  try {
    const numbers = await req.db.getPublicNumbers();
    res.json(numbers);
  } catch (error) {
    req.logger.error('Error fetching public numbers:', error);
    res.status(500).json({ error: 'Failed to fetch public numbers' });
  }
});

app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    memory: process.memoryUsage()
  });
});

const jwt = require('jsonwebtoken');
const Activation = require('./models/Activation');
const JWT_SECRET = process.env.JWT_SECRET;

// WebSocket connection handling — authenticated so activation rooms can't be
// joined by strangers to eavesdrop on private verification codes.
io.on('connection', (socket) => {
  logger.info(`Client connected: ${socket.id}`);

  // Authenticate via JWT in the handshake (same token as REST API)
  try {
    const token = socket.handshake.auth?.token;
    if (token) {
      const decoded = jwt.verify(token, JWT_SECRET);
      socket.userId = decoded.userId;
    }
  } catch (_) { /* unauthenticated sockets may still receive public-sms */ }

  // This is for the private number activation feature
  socket.on('join-activation', async (activationId) => {
    try {
      // Only the activation's owner may join its room
      const activation = await Activation.findById(activationId).select('user_id').lean();
      if (!activation || !socket.userId || activation.user_id !== socket.userId) {
        logger.warn(`Rejected join-activation ${activationId} for socket ${socket.id}`);
        return;
      }
      socket.join(`activation-${activationId}`);
      logger.info(`Client ${socket.id} joined activation ${activationId}`);
    } catch (err) {
      logger.error('join-activation error:', err.message);
    }
  });

  socket.on('disconnect', () => {
    logger.info(`Client disconnected: ${socket.id}`);
  });
});

// Global error handling
process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception:', error);
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

// Error handling middleware
app.use((err, req, res, next) => {
  logger.error('Express error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

const startServer = async () => {
  const { warnings } = validateEnv();
  warnings.forEach(w => logger.warn(`Env: ${w}`));

  await connectDB();
  await db.init();

  // Admin bootstrap: promote ADMIN_EMAIL on every boot (idempotent)
  if (process.env.ADMIN_EMAIL) {
    const adminEmail = process.env.ADMIN_EMAIL.toLowerCase();
    const res = await User.updateOne({ email: adminEmail }, { $set: { isAdmin: true } });
    if (res.matchedCount) {
      logger.info(`Admin bootstrap: ${adminEmail} is an admin`);
    } else {
      logger.warn(`ADMIN_EMAIL=${adminEmail} set but no user with that email exists yet`);
    }
  }
  server.listen(PORT, () => {
    logger.info(`🚀 TempSMS Pro running on port ${PORT}`);
    logger.info(`📱 Access: http://localhost:${PORT}`);
    logger.info(`🔌 WebSocket enabled for real-time updates`);
    startSweeper(io, logger);
    startBot(logger);
    cryptoMonitor.start();

    // Optional HTTPS listener (Telegram Mini Apps + secure access)
    if (process.env.TLS_CERT && process.env.TLS_KEY &&
        fs.existsSync(process.env.TLS_CERT) && fs.existsSync(process.env.TLS_KEY)) {
      const https = require('https');
      const tlsServer = https.createServer({
        cert: fs.readFileSync(process.env.TLS_CERT),
        key: fs.readFileSync(process.env.TLS_KEY)
      }, app);
      io.attach(tlsServer);
      tlsServer.listen(process.env.TLS_PORT || 8443, () => {
        logger.info(`🔐 HTTPS enabled on port ${process.env.TLS_PORT || 8443}`);
      });
    }
  });
};

startServer().catch((err) => {
  logger.error('Failed to start server:', err);
  process.exit(1);
});

// Graceful shutdown — finish in-flight requests, close sockets, disconnect DB
function shutdown(signal) {
  logger.info(`${signal} received — shutting down gracefully`);
  server.close(async () => {
    try {
      cryptoMonitor.stop();
      io.close();
      await mongoose.connection.close();
      logger.info('Clean shutdown complete');
      process.exit(0);
    } catch (err) {
      logger.error('Shutdown error:', err);
      process.exit(1);
    }
  });
  // Force-exit if connections don't drain in 10s
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

module.exports = { app, server, io };
