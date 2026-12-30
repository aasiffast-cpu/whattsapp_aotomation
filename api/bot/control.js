const { getControl, setControl } = require('../_store');
const { isBotAuthorized, isDashboardAuthorized, setCors, readJsonBody, sendJson } = require('../_auth');

module.exports = async function handler(req, res) {
    setCors(res);
    if (req.method === 'OPTIONS') {
        res.statusCode = 204;
        return res.end();
    }

    try {
        if (req.method === 'GET') {
            // Allow either the authenticated dashboard or the authenticated bot worker to read control state
            if (!isDashboardAuthorized(req) && !isBotAuthorized(req)) {
                return sendJson(res, 401, { error: 'Unauthorized' });
            }
            const control = await getControl();
            return sendJson(res, 200, { control });
        }

        if (req.method === 'POST') {
            if (!isDashboardAuthorized(req)) {
                return sendJson(res, 401, { error: 'Unauthorized' });
            }
            const body = await readJsonBody(req);
            const control = await setControl(body);
            return sendJson(res, 200, { ok: true, control });
        }

        return sendJson(res, 405, { error: 'Method not allowed' });
    } catch (err) {
        console.error('api/bot/control error:', err.message);
        return sendJson(res, 500, { error: 'Server error', details: err.message });
    }
};
