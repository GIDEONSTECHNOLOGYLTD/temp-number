# 📱 TempSMS Pro - Temporary Phone Number Service

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Node](https://img.shields.io/badge/node-%3E%3D16.0.0-brightgreen.svg)
![Status](https://img.shields.io/badge/status-production--ready-success.svg)

A **modern, full-stack temporary phone number service** with real-time SMS reception, user authentication, payment integration, and a premium dark-themed UI. Built with Node.js, Express, Socket.IO, and MongoDB.

## ✨ Features

### 🔥 Core Functionality
- **15+ Services**: WhatsApp, Telegram, Instagram, Facebook, Twitter, Google, Discord, TikTok, Snapchat, LinkedIn, Uber, Airbnb, Amazon, Microsoft, Apple ID
- **6+ Countries**: US, UK, Germany, France, Canada, Australia with realistic number pools
- **Real-time SMS**: WebSocket-powered instant delivery (3-15 second response)
- **Smart Code Extraction**: Automatic verification code parsing
- **User Authentication**: JWT-based auth with bcrypt password hashing
- **Payment System**: Card payments via Paystack + crypto deposits (NOWPayments or manual wallet)
- **Balance Management**: User wallets with transaction history

### 🎨 Premium UI/UX
- **Modern Design**: Glass morphism effects with floating animations
- **Responsive**: Mobile-first design with touch-optimized interactions
- **Real-time Updates**: Live status indicators and progress animations
- **Toast Notifications**: Professional feedback system
- **Copy-to-Clipboard**: One-click number and code copying

### 🛡️ Enterprise Security
- **Rate Limiting**: Multi-tier protection (API: 1000/15min, Auth: 5/15min, SMS: 10/min)
- **Input Validation**: Express-validator with comprehensive sanitization
- **Security Headers**: Helmet.js with CSP, XSS protection
- **Error Handling**: Winston logging with structured error tracking
- **Health Monitoring**: Built-in health checks and metrics

### 🏗️ Production Architecture
- **WebSocket**: Real-time bidirectional communication
- **Database**: MongoDB (Mongoose) — works with Atlas or self-hosted
- **Real-time**: Socket.IO with HTTP polling fallback if the socket drops
- **Load Balancing**: Nginx reverse proxy with SSL termination
- **Containerization**: Docker + Docker Compose for easy deployment

## �️ Tech Stack

**Backend:**
- Node.js & Express.js
- Socket.IO (WebSocket)
- MongoDB (Atlas or self-hosted)
- JWT Authentication
- Bcrypt password hashing
- Winston logging

**Frontend:**
- Vanilla JavaScript (ES6+)
- Modern CSS (Glass morphism, animations)
- Font Awesome icons
- Plus Jakarta Sans font

**Security & Performance:**
- Helmet.js security headers
- Express Rate Limiting
- CORS configuration
- Input validation & sanitization

## � Quick Start

### Prerequisites
- Node.js 16+ installed
- npm or yarn

### Installation

1. **Clone the repository**
```bash
git clone https://github.com/GIDEONSTECHNOLOGYLTD/temp-number.git
cd temp-number
```

2. **Install dependencies**
```bash
npm install
```

3. **Setup environment variables**
```bash
cp .env.example .env
```

Edit `.env` and set your configurations (especially `JWT_SECRET`)

4. **Start the development server**
```bash
npm start
# or for auto-reload during development
npm run dev
```

5. **Access the application**
```
http://localhost:3000
```

### First Time Setup

1. Navigate to `/app/create-account`
2. Create an account using email/password
3. Add funds to your account (demo mode for development)
4. Select a service and country
5. Get your temporary number
6. Receive SMS in real-time!

## 📡 API Endpoints

### Authentication
- `POST /api/auth/register` - Create new account
- `POST /api/auth/login` - User login
- `GET /api/auth/me` - Get current user (requires token)

### User Management
- `GET /api/user/profile` - Get user profile
- `GET /api/user/balance` - Get account balance
- `GET /api/user/transactions` - Get transaction history
- `POST /api/user/add-funds` - Add funds to account

### Activations
- `POST /api/activations` - Request new number
- `GET /api/activations/:id` - Get activation details
- `POST /api/activations/:id/retry` - Retry SMS request
- `GET /api/activations` - List user activations

### Services & Countries
- `GET /api/services` - Get available services
- `GET /api/countries` - Get supported countries

### Example: Request Number
```javascript
const response = await fetch('/api/activations', {
  method: 'POST',
  headers: { 
    'Content-Type': 'application/json',
    'Authorization': 'Bearer YOUR_JWT_TOKEN'
  },
  body: JSON.stringify({
    serviceId: 'whatsapp',
    countryId: 'us'
  })
});

const { id, number, cost } = await response.json();
```

### Example: Real-time SMS via WebSocket
```javascript
const socket = io();
socket.emit('join-activation', activationId);
socket.on('sms-received', (data) => {
  console.log(`SMS: ${data.message}`);
  console.log(`Code: ${data.code}`);
});
```

## 📁 Project Structure

```
temp-number-service/
├── public/                 # Frontend files
│   ├── app.html           # Main dashboard
│   ├── create-account.html # Auth page
│   ├── funds.html         # Payment page
│   ├── app-script.js      # Main app logic (socket + polling fallback)
│   └── auth-script.js     # Authentication logic
├── routes/                # API routes (auth, user, activations, services, payments, webhooks, admin, legacy API)
├── models/                # Mongoose schemas (User, Activation, Transaction, ...)
├── providers/             # SMS number providers (5sim primary, Twilio fallback)
├── services/              # Lifecycle sweeper (refunds, 5sim polling) + Telegram bot
├── config/                # Mongo connection, email, env validation
├── utils/                 # Shared helpers (deposit bonus pricing)
├── scripts/               # Ops scripts (make-admin)
├── tests/                 # Jest unit tests
├── database.js           # Database facade over Mongoose models
├── sms-gateway.js        # SMS simulation/integration
├── hostless.yaml         # Hostless Cloud infra-as-code
├── server.js             # Express + Socket.IO server
├── package.json          # Dependencies
├── .env.example          # Environment template
├── .gitignore           # Git ignore rules
├── README.md            # This file
└── DEPLOYMENT.md        # Deployment guide
```

## 🏭 Production Features

### SMS Gateway Integration
- **Twilio**: Enterprise SMS delivery with webhooks
- **Vonage**: Global SMS coverage with API integration
- **Webhook Endpoints**: `/api/webhooks/twilio`, `/api/webhooks/vonage`

### Monitoring & Logging
- **Winston**: Structured JSON logging with file rotation
- **Health Checks**: Docker health monitoring
- **Error Tracking**: Comprehensive error capture and reporting
- **Performance Metrics**: Request timing and success rates

### Scalability
- **Horizontal Scaling**: Load balancer ready
- **Database Pooling**: Connection management
- **Caching Layer**: Ready for Redis if needed (not currently used)
- **CDN Ready**: Static asset optimization

## 🔧 Configuration

### Environment Variables
See `.env.example` for the full list. Required in production:

```bash
NODE_ENV=production
JWT_SECRET=<random 32+ chars>          # validated at boot — placeholders rejected
MONGODB_URI=mongodb+srv://...          # Atlas or self-hosted
APP_URL=https://your-domain.com        # payment callbacks, emails, Telegram links
ADMIN_EMAIL=you@example.com            # auto-promoted to admin on boot

# Integrations (optional but recommended)
FIVESIM_API_KEY=...                    # real SMS numbers (~$0.02/activation)
PAYSTACK_SECRET_KEY=sk_live_...        # card deposits
TELEGRAM_BOT_TOKEN=...                 # bot + Mini App
EMAIL_USER=... / EMAIL_PASS=...        # verification & reset emails
```

### Docker Deployment
```bash
docker-compose up -d   # app only — point MONGODB_URI at Atlas or your Mongo
```

### Hostless Cloud (recommended)
`hostless.yaml` is committed — connect the GitHub repo in the Hostless
dashboard and every push auto-deploys. Pinned to 1 replica (sweeper, Telegram
bot polling and Socket.IO rooms require a single process).

## 📊 Service Comparison

| Feature | TempSMS Pro | temp-number.org |
|---------|-------------|-----------------|
| Real-time Updates | ✅ WebSocket | ❌ Polling only |
| Service Coverage | 15+ services | 10+ services |
| UI/UX Quality | ✅ Premium | ⚠️ Basic |
| Production Ready | ✅ Full stack | ⚠️ Limited |
| API Documentation | ✅ Complete | ⚠️ Basic |
| Deployment | ✅ Docker | ❌ Manual |

## 🎯 Production Checklist

- ✅ Modern responsive UI with animations
- ✅ Real-time WebSocket communication
- ✅ Production-grade error handling
- ✅ Comprehensive logging system
- ✅ Docker containerization
- ✅ Nginx reverse proxy configuration
- ✅ Database migration scripts
- ✅ Health monitoring endpoints
- ✅ API documentation
- ✅ Security best practices

## 🚀 Deployment

For detailed deployment instructions, see [DEPLOYMENT.md](./DEPLOYMENT.md)

**Quick Deploy Options:**
- **Hostless Cloud**: connect repo → auto-deploys on every push (`hostless.yaml`)
- **Development**: `npm start` (runs on http://localhost:3000)
- **Production VPS**: PM2 + Nginx + SSL (see DEPLOYMENT.md / VPS-DEPLOY.md)
- **Docker**: `docker-compose up -d` with `MONGODB_URI` pointing at Atlas

## 🧪 Testing

```bash
npm test        # Jest unit tests (providers, pricing, env validation)
```

**Test the full workflow:**
1. Create account at `/app/create-account`
2. Login with your credentials
3. Add funds via Paystack or crypto deposit
4. Select service (WhatsApp recommended)
5. Choose country (US has most numbers)
6. Click "Get Number"
7. Watch real-time SMS delivery (socket + 4s polling fallback)
8. Copy verification code automatically

## 🤝 Contributing

Contributions are welcome! Please follow these steps:

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/AmazingFeature`)
3. Commit your changes (`git commit -m 'Add some AmazingFeature'`)
4. Push to the branch (`git push origin feature/AmazingFeature`)
5. Open a Pull Request

## 📝 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## 🙏 Acknowledgments

- Built with modern web technologies
- Inspired by services like temp-number.org
- UI design influenced by modern SaaS applications

## 📧 Contact & Support

- **GitHub Issues**: [Report bugs or request features](https://github.com/GIDEONSTECHNOLOGYLTD/temp-number/issues)
- **Documentation**: Check this README and DEPLOYMENT.md
- **Email**: support@gideonstech.com

## 🔐 Security

If you discover a security vulnerability, please email security@gideonstech.com instead of using the issue tracker.

---

**Made with ❤️ by Gideon's Technology Ltd**

⭐ Star this repo if you find it useful!
