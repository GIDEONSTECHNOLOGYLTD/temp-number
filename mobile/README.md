# TempSMS Pro — Mobile App (Expo / React Native)

Native Android (and iOS) client for the TempSMS Pro API.

## Features (v1.0)

- Email login / registration (tokens stored on device)
- Live balance display
- One-tap activation: pick a service → get a number instantly
- Live SMS polling with code extraction
- **Cancel & Refund** button (instant, matches web behavior)
- Auto-refund on expiry reflected in balance

## Run locally (dev)

```bash
cd mobile
npm install
npx expo start        # scan QR with Expo Go app on your phone
```

Your phone and this Mac must be on the same network, and the API
(`http://144.172.119.113:3001`) must be reachable from the phone.

## Build for Google Play (Android)

You are already logged into Expo/EAS on this machine (`eas whoami` to check).

```bash
cd mobile
npm install
npx eas-cli build -p android --profile production   # produces .aab
```

First run will ask to generate a keystore (let EAS manage it) and to create
the project on your Expo account. Then upload the `.aab` in the
Google Play Console (play.google.com/console).

To build a testable APK instead of an AAB:

```bash
npx eas-cli build -p android --profile preview
```

Add to `app.json` if needed:

```json
"eas": { "projectId": "<filled automatically by eas init>" },
"build": { "preview": { "android": { "buildType": "apk" } } }
```

## Before public release

- [ ] Move API to HTTPS with a real domain (required by Play policies and removes `usesCleartextTraffic`)
- [ ] Add app icon + splash image assets
- [ ] Wire payments (Google Play Billing or web top-up link)
- [ ] Push notifications for incoming SMS (Expo push + server hook)
