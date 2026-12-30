// Storage adapter supporting:
// 1. Upstash Redis / Vercel KV via REST (persistent on Vercel, zero extra dependencies)
// 2. Local JSON file (when LOCAL_DATA_DIR is set, e.g. standalone node index.js)
// 3. In-memory fallback (for quick testing before attaching KV/Redis)

const fs = require('fs');
const path = require('path');

const MAX_LOGS = 500;
const KEYS = {
    logs: 'wa_bot:logs',
    heartbeat: 'wa_bot:heartbeat',
    control: 'wa_bot:control'
};

const DEFAULT_CONTROL = {
    paused: false,
    ownerName: process.env.OWNER_NAME || 'Asif',
    customNote: '',
    voiceReplies: true,
    updatedAt: null
};

const DEFAULT_HEARTBEAT = {
    status: 'offline', // offline | waiting_qr | ready | paused
    phone: null,
    pushname: null,
    qrDataUrl: null,
    mode: 'worker', // worker | cloud_api
    lastSeen: null,
    note: 'Bot worker se connection ka intezar hai.'
};

// Module-level fallback store (kept across warm serverless invocations)
const memoryStore = global.__waBotMemoryStore || (global.__waBotMemoryStore = {
    logs: [],
    heartbeat: { ...DEFAULT_HEARTBEAT },
    control: { ...DEFAULT_CONTROL }
});

function getRedisConfig() {
    const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
    const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
    if (url && token) {
        return { url: url.replace(/\/+$/, ''), token };
    }
    return null;
}

function getLocalFilePath() {
    if (!process.env.LOCAL_DATA_FILE) return null;
    return path.resolve(process.env.LOCAL_DATA_FILE);
}

function getStorageMode() {
    if (getRedisConfig()) return 'redis';
    if (getLocalFilePath()) return 'file';
    return 'memory';
}

async function redisCommand(...args) {
    const cfg = getRedisConfig();
    if (!cfg) throw new Error('Redis is not configured');
    const res = await fetch(`${cfg.url}`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${cfg.token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(args)
    });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Redis error (${res.status}): ${text}`);
    }
    const data = await res.json();
    if (data.error) throw new Error(`Redis command error: ${data.error}`);
    return data.result;
}

function readLocalFile() {
    const filePath = getLocalFilePath();
    if (!filePath || !fs.existsSync(filePath)) {
        return {
            logs: [],
            heartbeat: { ...DEFAULT_HEARTBEAT },
            control: { ...DEFAULT_CONTROL }
        };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        return {
            logs: Array.isArray(parsed.logs) ? parsed.logs : [],
            heartbeat: { ...DEFAULT_HEARTBEAT, ...(parsed.heartbeat || {}) },
            control: { ...DEFAULT_CONTROL, ...(parsed.control || {}) }
        };
    } catch {
        return {
            logs: [],
            heartbeat: { ...DEFAULT_HEARTBEAT },
            control: { ...DEFAULT_CONTROL }
        };
    }
}

function writeLocalFile(state) {
    const filePath = getLocalFilePath();
    if (!filePath) return;
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf8');
}

async function getLogs() {
    const mode = getStorageMode();
    if (mode === 'redis') {
        const rawList = await redisCommand('LRANGE', KEYS.logs, 0, MAX_LOGS - 1);
        if (!Array.isArray(rawList)) return [];
        return rawList.map((item) => {
            try {
                return typeof item === 'string' ? JSON.parse(item) : item;
            } catch {
                return null;
            }
        }).filter(Boolean);
    }
    if (mode === 'file') {
        return readLocalFile().logs;
    }
    return memoryStore.logs;
}

async function addLog(entry) {
    const logItem = {
        id: entry.id || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        senderId: String(entry.senderId || ''),
        senderName: String(entry.senderName || entry.senderPhone || 'Unknown'),
        senderPhone: String(entry.senderPhone || ''),
        incomingMessage: String(entry.incomingMessage || ''),
        replyMessage: String(entry.replyMessage || ''),
        type: String(entry.type || 'text'), // text | voice | forward | call
        flaggedAbusive: Boolean(entry.flaggedAbusive),
        timestamp: entry.timestamp || new Date().toISOString()
    };

    const mode = getStorageMode();
    if (mode === 'redis') {
        await redisCommand('LPUSH', KEYS.logs, JSON.stringify(logItem));
        await redisCommand('LTRIM', KEYS.logs, 0, MAX_LOGS - 1);
        return logItem;
    }
    if (mode === 'file') {
        const state = readLocalFile();
        state.logs.unshift(logItem);
        state.logs = state.logs.slice(0, MAX_LOGS);
        writeLocalFile(state);
        return logItem;
    }
    memoryStore.logs.unshift(logItem);
    memoryStore.logs = memoryStore.logs.slice(0, MAX_LOGS);
    return logItem;
}

async function clearLogs() {
    const mode = getStorageMode();
    if (mode === 'redis') {
        await redisCommand('DEL', KEYS.logs);
        return true;
    }
    if (mode === 'file') {
        const state = readLocalFile();
        state.logs = [];
        writeLocalFile(state);
        return true;
    }
    memoryStore.logs = [];
    return true;
}

async function getHeartbeat() {
    const mode = getStorageMode();
    let hb;
    if (mode === 'redis') {
        const raw = await redisCommand('GET', KEYS.heartbeat);
        hb = raw ? JSON.parse(raw) : { ...DEFAULT_HEARTBEAT };
    } else if (mode === 'file') {
        hb = readLocalFile().heartbeat;
    } else {
        hb = memoryStore.heartbeat;
    }

    // Auto-mark worker offline if last heartbeat is older than 45 seconds
    const merged = { ...DEFAULT_HEARTBEAT, ...hb };
    if (merged.mode !== 'cloud_api' && merged.lastSeen) {
        const ageMs = Date.now() - new Date(merged.lastSeen).getTime();
        if (ageMs > 45000 && merged.status !== 'offline') {
            merged.status = 'offline';
            merged.note = 'Worker offline hai ya last 45s se signal nahi aya.';
        }
    }
    return merged;
}

async function setHeartbeat(update) {
    const current = await getHeartbeat();
    const next = {
        ...current,
        ...update,
        lastSeen: update.lastSeen || new Date().toISOString()
    };

    const mode = getStorageMode();
    if (mode === 'redis') {
        await redisCommand('SET', KEYS.heartbeat, JSON.stringify(next));
        return next;
    }
    if (mode === 'file') {
        const state = readLocalFile();
        state.heartbeat = next;
        writeLocalFile(state);
        return next;
    }
    memoryStore.heartbeat = next;
    return next;
}

async function getControl() {
    const mode = getStorageMode();
    if (mode === 'redis') {
        const raw = await redisCommand('GET', KEYS.control);
        return raw ? { ...DEFAULT_CONTROL, ...JSON.parse(raw) } : { ...DEFAULT_CONTROL };
    }
    if (mode === 'file') {
        return { ...DEFAULT_CONTROL, ...readLocalFile().control };
    }
    return { ...DEFAULT_CONTROL, ...memoryStore.control };
}

async function setControl(update) {
    const current = await getControl();
    const next = {
        ...current,
        paused: typeof update.paused === 'boolean' ? update.paused : current.paused,
        ownerName: typeof update.ownerName === 'string' && update.ownerName.trim()
            ? update.ownerName.trim().slice(0, 60)
            : current.ownerName,
        customNote: typeof update.customNote === 'string'
            ? update.customNote.trim().slice(0, 600)
            : current.customNote,
        voiceReplies: typeof update.voiceReplies === 'boolean' ? update.voiceReplies : current.voiceReplies,
        updatedAt: new Date().toISOString()
    };

    const mode = getStorageMode();
    if (mode === 'redis') {
        await redisCommand('SET', KEYS.control, JSON.stringify(next));
        return next;
    }
    if (mode === 'file') {
        const state = readLocalFile();
        state.control = next;
        writeLocalFile(state);
        return next;
    }
    memoryStore.control = next;
    return next;
}

function computeStats(logs) {
    const total = logs.length;
    const todayPrefix = new Date().toISOString().slice(0, 10);
    let today = 0;
    let voice = 0;
    let calls = 0;
    let deescalated = 0;
    const contacts = new Set();

    for (const item of logs) {
        if (String(item.timestamp || '').startsWith(todayPrefix)) today += 1;
        if (item.type === 'voice') voice += 1;
        if (item.type === 'call') calls += 1;
        if (item.flaggedAbusive) deescalated += 1;
        if (item.senderId || item.senderPhone) contacts.add(item.senderId || item.senderPhone);
    }

    return {
        total,
        today,
        voice,
        calls,
        deescalated,
        uniqueContacts: contacts.size
    };
}

module.exports = {
    getStorageMode,
    getLogs,
    addLog,
    clearLogs,
    getHeartbeat,
    setHeartbeat,
    getControl,
    setControl,
    computeStats
};
