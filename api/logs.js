const {
    getLogs,
    addLog,
    clearLogs,
    computeStats,
    getStorageMode
} = require('./_store');
const {
    isBotAuthorized,
    isDashboardAuthorized,
    getBotSecret,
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

    try {
        if (req.method === 'GET') {
            if (!isDashboardAuthorized(req)) {
                return sendJson(res, 401, { error: 'Unauthorized. Please unlock dashboard.' });
            }

            const url = new URL(req.url || '/api/logs', 'http://localhost');
            const search = (url.searchParams.get('search') || '').trim().toLowerCase();
            const typeFilter = (url.searchParams.get('type') || 'all').trim().toLowerCase();
            const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '200', 10) || 200, 1), 500);

            const allLogs = await getLogs();
            const stats = computeStats(allLogs);

            let filtered = allLogs;
            if (typeFilter === 'deescalated') {
                filtered = filtered.filter((item) => item.flaggedAbusive);
            } else if (typeFilter !== 'all') {
                filtered = filtered.filter((item) => item.type === typeFilter);
            }

            if (search) {
                filtered = filtered.filter((item) => {
                    const haystack = [
                        item.senderName,
                        item.senderPhone,
                        item.senderId,
                        item.incomingMessage,
                        item.replyMessage
                    ].join(' ').toLowerCase();
                    return haystack.includes(search);
                });
            }

            return sendJson(res, 200, {
                logs: filtered.slice(0, limit),
                stats,
                storageMode: getStorageMode(),
                botSecretConfigured: Boolean(getBotSecret())
            });
        }

        if (req.method === 'POST') {
            if (!isBotAuthorized(req)) {
                return sendJson(res, 401, { error: 'Unauthorized bot secret' });
            }
            const body = await readJsonBody(req);
            if (!body.incomingMessage && !body.replyMessage) {
                return sendJson(res, 400, { error: 'incomingMessage or replyMessage is required' });
            }
            const saved = await addLog(body);
            return sendJson(res, 201, { ok: true, log: saved });
        }

        if (req.method === 'DELETE') {
            if (!isDashboardAuthorized(req)) {
                return sendJson(res, 401, { error: 'Unauthorized' });
            }
            await clearLogs();
            return sendJson(res, 200, { ok: true });
        }

        return sendJson(res, 405, { error: 'Method not allowed' });
    } catch (err) {
        console.error('api/logs error:', err.message);
        return sendJson(res, 500, { error: 'Server error', details: err.message });
    }
};
