# WhatsApp Polite AI Bot + Live Vercel Dashboard

A WhatsApp auto-reply assistant that **always replies politely with a strict zero-abuse policy** and logs every incoming message & reply to a **live Vercel Dashboard**.

## Key Features
- **Strictly Polite, Zero-Abuse Replies** (`lib/politeGuard.js`):
  - Matches sender language naturally (Roman Urdu, Urdu script, English).
  - Never swears, insults, or argues — even if the sender uses rude/abusive language.
  - Hard post-generation safety filter catches and replaces any unsafe output with a calm polite fallback.
  - Flags rude incoming messages as **Calmly De-escalated** on the dashboard.
- **Live Vercel Dashboard** (`public/index.html` + `api/`):
  - Shows **who sent the message** (name + phone number), **what they sent**, and **what polite reply was sent**.
  - Live stats: Total Replies, Today's Messages, Unique Contacts, Polite De-escalations.
  - **Pause / Resume** auto-replies remotely from the dashboard.
  - **Live QR Code Viewer** directly inside the dashboard when pairing your personal WhatsApp.
  - Search, filter (`All`, `Text`, `Voice`, `Calls`, `De-escalated`), auto-sync every 5s.
  - Optional **PIN lock** (`DASHBOARD_PIN`) so your private chats stay private.
  - Customizable **Owner Name**, **Voice Replies toggle**, and **Extra Polite Instruction**.
- **Two Deployment Modes**:
  1. **Personal WhatsApp (QR Scan)** — Dashboard on **Vercel**, Bot Worker (`index.js` / `Dockerfile`) on **Railway / Render / VPS / Local PC** (syncs live to Vercel).
  2. **100% Vercel (Official Meta WhatsApp Cloud API)** — Ready-to-use webhook at `/api/webhook/whatsapp`.

---

## Important Note About Vercel
Vercel is **serverless** and cannot keep a headless Chrome (`whatsapp-web.js`) session running 24/7.
- If you want to connect your **personal WhatsApp via QR code**: deploy the **Dashboard** on Vercel, and run `index.js` (or the included `Dockerfile`) on **Railway**, **Render**, a VPS, or your own PC with `DASHBOARD_URL` set.
- If you want **100% Vercel with zero worker**: use the built-in `/api/webhook/whatsapp` endpoint with an Official **Meta WhatsApp Cloud API** number.

---

## Quick Setup (Mode 1: Vercel Dashboard + Personal WhatsApp Bot)

### Step 1: Deploy Dashboard to Vercel
1. Push this repository to GitHub.
2. Import it into [Vercel](https://vercel.com/).
3. Attach a free **Upstash Redis** database (Vercel Marketplace → Upstash Redis, or create free at [upstash.com](https://upstash.com/)) so logs persist permanently.
4. Add these **Environment Variables** in Vercel:
   - `BOT_API_SECRET` — any strong random password/secret
   - `DASHBOARD_PIN` — PIN to lock your dashboard (e.g. `4829`)
   - `OWNER_NAME` — your name (default `Asif`)
   - `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN` (added automatically if using Vercel Upstash integration)
5. Deploy! Copy your live URL, e.g. `https://your-bot.vercel.app`.

### Step 2: Run WhatsApp Bot Worker (Railway / Render / Local PC)
Set these environment variables on Railway/Render or in your local `.env` file (see `.env.example`):
```env
GROQ_API_KEY=your_groq_api_key
OWNER_NAME=Asif
DASHBOARD_URL=https://your-bot.vercel.app
BOT_API_SECRET=the_same_secret_you_set_on_vercel
```
Run locally:
```bash
npm install
node index.js
```
(Or double-click `Launch_Bot.bat` on Windows.)

### Step 3: Scan QR Code
- Open your **Vercel Dashboard URL** (or `http://localhost:3000` locally)
- Scan the live QR code via WhatsApp → **Linked Devices** → **Link a Device**
- Done! Every incoming message and polite reply will appear live on your dashboard.

---

## Optional Setup (Mode 2: 100% Vercel via Meta WhatsApp Cloud API)
1. Deploy to Vercel (Step 1 above).
2. Add these env vars on Vercel:
   - `GROQ_API_KEY`
   - `WHATSAPP_VERIFY_TOKEN`
   - `WHATSAPP_ACCESS_TOKEN`
   - `WHATSAPP_PHONE_NUMBER_ID`
3. In Meta Developers → WhatsApp → Configuration, set the Webhook Callback URL to:
   `https://your-bot.vercel.app/api/webhook/whatsapp`
   with the same `WHATSAPP_VERIFY_TOKEN`, and subscribe to `messages`.

---

## Project Structure
```
whattsapp_aotomation/
├── api/
│   ├── _auth.js              # PIN & Bot secret authentication
│   ├── _store.js             # Upstash Redis / local file / memory adapter
│   ├── auth.js               # Dashboard PIN login/logout
│   ├── logs.js               # Message & reply logs + stats API
│   ├── bot/
│   │   ├── heartbeat.js      # Live online status & QR code sync
│   │   └── control.js        # Pause/Resume & polite settings API
│   └── webhook/
│       └── whatsapp.js       # Optional Official Meta Cloud API webhook
├── lib/
│   └── politeGuard.js        # Strictly polite prompt + anti-abuse filter
├── public/
│   └── index.html            # Live WhatsApp Dashboard UI
├── index.js                  # Personal WhatsApp QR worker + local dashboard
├── vercel.json               # Vercel deployment configuration
├── .vercelignore             # Keeps Vercel builds fast & clean
├── .env.example              # Environment variable template
└── Dockerfile                # Container setup for Railway / Render / VPS
```
