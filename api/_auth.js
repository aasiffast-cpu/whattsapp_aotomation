// Lightweight authentication helpers for Dashboard PIN & Bot Worker Secret
const crypto = require('crypto');

function getDashboardPin() {
    return (process.env.DASHBOARD_PIN || '').trim();
}

function getBotSecret() {
    return (process.env.BOT_API_SECRET || '').trim();
}

function getSigningSecret() {
    return getBotSecret() || getDashboardPin() || 'local-dev-wa-bot-secret';
}

function safeEqual(a, b) {
    const bufA = Buffer.from(String(a || ''));
    const bufB = Buffer.from(String(b || ''));
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function createSessionToken() {
    const pin = getDashboardPin();
    const payload = Buffer.from(JSON.stringify({
        ok: true,
        exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
        v: crypto.createHash('sha256').update(pin).digest('hex').slice(0, 12)
    })).toString('base64url');

    const sig = crypto
        .createHmac('sha256', getSigningSecret())
        .update(payload)
        .digest('base64url');
    return `${payload}.${sig}`;
}

function verifySessionToken(token) {
    const pin = getDashboardPin();
    if (!pin) return true; // PIN protection not enabled
    if (!token || typeof token !== 'string' || !token.includes('.')) return false;

    const [payload, sig] = token.split('.');
    const expectedSig = crypto
        .createHmac('sha256', getSigningSecret())
        .update(payload)
        .digest('base64url');

    if (!safeEqual(sig, expectedSig)) return false;

    try {
        const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (!parsed.ok || Date.now() > Number(parsed.exp || 0)) return false;
        const expectedVersion = crypto.createHash('sha256').update(pin).digest('hex').slice(0, 12);
        return safeEqual(parsed.v, expectedVersion);
    } catch {
        return false;
    }
}

function parseCookies(req) {
    const header = req.headers?.cookie || '';
    const out = {};
    header.split(';').forEach((part) => {
        const idx = part.indexOf('=');
        if (idx === -1) return;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        out[k] = decodeURIComponent(v);
    });
    return out;
}

function isBotAuthorized(req) {
    const secret = getBotSecret();
    if (!secret) return true;
    const provided = req.headers?.['x-bot-secret']
        || req.headers?.['x-api-key']
        || (req.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim();
    return Boolean(provided) && safeEqual(provided, secret);
}

function isDashboardAuthorized(req) {
    if (!getDashboardPin()) return true;
    const cookies = parseCookies(req);
    const token = req.headers?.['x-dashboard-token'] || cookies.wa_dash_token || '';
    return verifySessionToken(token);
}

function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-bot-secret, x-api-key, x-dashboard-token');
}

function readJsonBody(req) {
    if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
    if (typeof req.body === 'string') {
        try { return Promise.resolve(JSON.parse(req.body)); } catch { return Promise.resolve({}); }
    }
    return new Promise((resolve) => {
        let raw = '';
        req.on('data', (chunk) => { raw += chunk; });
        req.on('end', () => {
            if (!raw) return resolve({});
            try { resolve(JSON.parse(raw)); } catch { resolve({}); }
        });
        req.on('error', () => resolve({}));
    });
}

function sendJson(res, status, data) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(data));
}

module.exports = {
    getDashboardPin,
    getBotSecret,
    safeEqual,
    createSessionToken,
    verifySessionToken,
    isBotAuthorized,
    isDashboardAuthorized,
    setCors,
    readJsonBody,
    sendJson
};
