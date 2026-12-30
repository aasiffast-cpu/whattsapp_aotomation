const {
    getDashboardPin,
    safeEqual,
    createSessionToken,
    isDashboardAuthorized,
    setCors,
    readJsonBody,
    sendJson
} = require('./_auth');

module.exports = async function handler(req, res) {
    setCors(res);
    if (req.method === 'OPTIONS') {
        res.statusCode = 204;
        return res.end();
    }

    const pinConfigured = Boolean(getDashboardPin());

    if (req.method === 'GET') {
        return sendJson(res, 200, {
            pinRequired: pinConfigured,
            authenticated: isDashboardAuthorized(req)
        });
    }

    if (req.method === 'POST') {
        const body = await readJsonBody(req);

        if (body.action === 'logout') {
            res.setHeader('Set-Cookie', 'wa_dash_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
            return sendJson(res, 200, { ok: true });
        }

        if (!pinConfigured) {
            return sendJson(res, 200, { ok: true, pinRequired: false, authenticated: true });
        }

        if (!safeEqual(body.pin || '', getDashboardPin())) {
            return sendJson(res, 401, { ok: false, error: 'Galat PIN enter kiya gaya hai.' });
        }

        const token = createSessionToken();
        const isSecure = req.headers?.['x-forwarded-proto'] === 'https';
        res.setHeader(
            'Set-Cookie',
            `wa_dash_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 60 * 60}${isSecure ? '; Secure' : ''}`
        );
        return sendJson(res, 200, { ok: true, token, authenticated: true });
    }

    return sendJson(res, 405, { error: 'Method not allowed' });
};
