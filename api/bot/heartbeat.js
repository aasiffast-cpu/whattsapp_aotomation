const { getHeartbeat, setHeartbeat, getStorageMode } = require('../_store');
const { isBotAuthorized, isDashboardAuthorized, setCors, readJsonBody, sendJson } = require('../_auth');

module.exports = async function handler(req, res) {
    setCors(res);
    if (req.method === 'OPTIONS') {
        res.statusCode = 204;
        return res.end();
    }

    try {
        if (req.method === 'GET') {
            if (!isDashboardAuthorized(req)) {
                return sendJson(res, 401, { error: 'Unauthorized' });
            }
            const heartbeat = await getHeartbeat();
            return sendJson(res, 200, {
                heartbeat,
                storageMode: getStorageMode()
            });
        }

        if (req.method === 'POST') {
            if (!isBotAuthorized(req)) {
                return sendJson(res, 401, { error: 'Unauthorized bot secret' });
            }
            const body = await readJsonBody(req);
            const saved = await setHeartbeat({
                status: body.status || 'ready',
                phone: body.phone ?? null,
                pushname: body.pushname ?? null,
                qrDataUrl: body.qrDataUrl === undefined ? undefined : body.qrDataUrl,
                mode: body.mode || 'worker',
                note: body.note || ''
            });
            return sendJson(res, 200, { ok: true, heartbeat: saved });
        }

        return sendJson(res, 405, { error: 'Method not allowed' });
    } catch (err) {
        console.error('api/bot/heartbeat error:', err.message);
        return sendJson(res, 500, { error: 'Server error', details: err.message });
    }
};
