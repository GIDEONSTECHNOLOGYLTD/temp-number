# TempSMS Pro — VPS Deployment Guide

**VPS:** 144.172.119.113
**Subdomain:** tempsms.checkhousetype.xyz
**Port:** 3001

---

## What to Send the Deployer

1. **Project type:** Node.js app (Express + Socket.io + MongoDB)
2. **Port:** 3001
3. **Subdomain:** tempsms.checkhousetype.xyz
4. **Needs MongoDB** — either MongoDB Atlas (cloud, free) or MongoDB installed on the VPS
5. **WebSocket support** in nginx (Socket.io) — use `deploy-vps.conf` (not a basic proxy)

---

## Step-by-Step Deployment

### 1. Upload the project

```bash
# From your Mac:
scp -r /Users/gideonaina/CascadeProjects/temp-number-service root@144.172.119.113:/root/tempsms
```

Or push to GitHub and clone on the VPS:

```bash
# On the VPS:
cd /root
git clone https://github.com/GIDEONSTECHNOLOGYLTD/temp-number.git tempsms
cd tempsms
```

### 2. Install dependencies

```bash
cd /root/tempsms
npm install --production
```

### 3. Create .env file

```bash
cp .env.vps .env
nano .env
# Fill in: JWT_SECRET, MONGODB_URI, SMS_API_KEY, email, payment keys
```

**MongoDB options:**
- **Atlas (easiest):** Create free cluster at https://cloud.mongodb.com → get connection string → paste as `MONGODB_URI`
- **Local:** Install MongoDB on VPS → use `mongodb://localhost:27017/tempsms`

### 4. Start with PM2

```bash
npx pm2 start server.js --name tempsms
npx pm2 save
npx pm2 startup  # enable auto-restart on reboot
```

### 5. Configure nginx

```bash
# Copy the nginx config
cp deploy-vps.conf /etc/nginx/sites-available/tempsms
ln -s /etc/nginx/sites-available/tempsms /etc/nginx/sites-enabled/

# Test and reload
nginx -t
systemctl reload nginx
```

### 6. Open firewall

```bash
ufw allow 80/tcp
ufw allow 443/tcp
ufw reload
```

### 7. Set up DNS

Point `tempsms.checkhousetype.xyz` → `144.172.119.113` (A record).

### 8. Verify

```bash
# Check PM2 process
npx pm2 status

# Check logs
npx pm2 logs tempsms

# Test health endpoint
curl http://localhost:3001/api/health

# Test from outside
curl http://tempsms.checkhousetype.xyz/api/health
```

---

## Optional: SSL/HTTPS with Let's Encrypt

```bash
apt install certbot python3-certbot-nginx -y
certbot --nginx -d tempsms.checkhousetype.xyz
```

---

## Managing the App

| Action | Command |
|---|---|
| View status | `npx pm2 status` |
| View logs | `npx pm2 logs tempsms` |
| Restart | `npx pm2 restart tempsms` |
| Stop | `npx pm2 stop tempsms` |
| Update code | `git pull && npm install --production && npx pm2 restart tempsms` |

---

## Important Notes

- **WebSocket:** The nginx config in `deploy-vps.conf` includes WebSocket upgrade headers for `/socket.io/` — this is critical for real-time SMS delivery. A basic proxy without this will break the app.
- **MongoDB:** The app will not start without a valid `MONGODB_URI`. It seeds phone numbers and services on first run.
- **Port 3001:** Chosen to avoid conflicts. The app listens on whatever `PORT` is set in `.env`.
- **node_modules:** Don't upload `node_modules/` — run `npm install` on the VPS.
