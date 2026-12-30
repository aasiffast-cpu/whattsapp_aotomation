const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const QRCode = require('qrcode');
const path = require('path');
const fs = require('fs');
const http = require('http');
const Groq = require('groq-sdk');
const googleTTS = require('google-tts-api');
const axios = require('axios');
const ffmpeg = require('fluent-ffmpeg');
require('dotenv').config();

// Enable persistent local JSON storage when running standalone dashboard locally
if (!process.env.LOCAL_DATA_FILE) {
    process.env.LOCAL_DATA_FILE = path.join(__dirname, 'data', 'dashboard_data.json');
}

const {
    isUrduScript,
    isRudeOrAbusive,
    buildPoliteSystemPrompt,
    getPoliteFallback,
    sanitizePoliteReply,
    getPoliteCallReply
} = require('./lib/politeGuard');

const localStore = require('./api/_store');
const logsHandler = require('./api/logs');
const heartbeatHandler = require('./api/bot/heartbeat');
const controlHandler = require('./api/bot/control');
const authHandler = require('./api/auth');

// Try to use static ffmpeg if available (for local Windows), otherwise use system path (for Railway/Linux)
try {
    const ffmpegPath = require('ffmpeg-static');
    const ffprobePath = require('ffprobe-static').path;

    if (ffmpegPath && ffprobePath) {
        process.env.FFMPEG_PATH = ffmpegPath;
        ffmpeg.setFfmpegPath(ffmpegPath);
        ffmpeg.setFfprobePath(ffprobePath);
        console.log(`FFmpeg Path: ${ffmpegPath}`);
    } else {
        throw new Error('Static binaries not properly loaded');
    }
} catch {
    console.log('Using system FFmpeg/FFprobe (static binaries not found).');
}

const DASHBOARD_URL = (process.env.DASHBOARD_URL || '').trim().replace(/\/+$/, '');
const BOT_API_SECRET = (process.env.BOT_API_SECRET || '').trim();
const DEFAULT_OWNER_NAME = (process.env.OWNER_NAME || 'Asif').trim() || 'Asif';
const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
const groq = process.env.GROQ_API_KEY ? new Groq({ apiKey: process.env.GROQ_API_KEY }) : null;

let botStatus = 'starting'; // starting | waiting_qr | ready | offline
let currentQrDataUrl = null;
let connectedInfo = { phone: null, pushname: null };

// Helper: headers for remote Vercel dashboard sync
function getSyncHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    if (BOT_API_SECRET) headers['x-bot-secret'] = BOT_API_SECRET;
    return headers;
}

async function getActiveControl() {
    if (DASHBOARD_URL) {
        try {
            const resp = await axios.get(`${DASHBOARD_URL}/api/bot/control`, {
                headers: getSyncHeaders(),
                timeout: 6000
            });
            if (resp.data && resp.data.control) {
                return resp.data.control;
            }
        } catch (err) {
            console.warn('Control sync warning:', err.message);
        }
    }
    return localStore.getControl();
}

async function syncHeartbeat(extra = {}) {
    const payload = {
        status: extra.status || botStatus,
        phone: extra.phone !== undefined ? extra.phone : connectedInfo.phone,
        pushname: extra.pushname !== undefined ? extra.pushname : connectedInfo.pushname,
        qrDataUrl: extra.qrDataUrl !== undefined ? extra.qrDataUrl : currentQrDataUrl,
        mode: 'worker',
        note: extra.note || ''
    };

    // Always update local store too so localhost:PORT dashboard stays live
    await localStore.setHeartbeat(payload).catch(() => {});

    if (DASHBOARD_URL) {
        try {
            await axios.post(`${DASHBOARD_URL}/api/bot/heartbeat`, payload, {
                headers: getSyncHeaders(),
                timeout: 15000
            });
        } catch (err) {
            console.warn('Heartbeat sync warning:', err.message);
        }
    }
}

async function recordMessageLog(entry) {
    // Save locally
    await localStore.addLog(entry).catch((err) => {
        console.error('Local log save error:', err.message);
    });

    // Push to live Vercel Dashboard if configured
    if (DASHBOARD_URL) {
        try {
            await axios.post(`${DASHBOARD_URL}/api/logs`, entry, {
                headers: getSyncHeaders(),
                timeout: 8000
            });
        } catch (err) {
            console.warn('Remote dashboard log sync error:', err.message);
        }
    }
}

function formatPhoneFromJid(jid = '') {
    const clean = String(jid).split('@')[0] || '';
    return clean ? `+${clean}` : '';
}

async function resolveSenderMeta(msg, fallbackJid) {
    let senderName = '';
    let senderPhone = formatPhoneFromJid(fallbackJid);

    try {
        const contact = await msg.getContact();
        if (contact) {
            senderName = contact.name || contact.pushname || contact.shortName || '';
            if (contact.number) senderPhone = `+${contact.number}`;
        }
    } catch {
        // Ignore contact lookup failure
    }

    if (!senderName) {
        senderName = msg._data?.notifyName || senderPhone || 'Unknown Contact';
    }

    return {
        senderId: fallbackJid,
        senderName: String(senderName).trim(),
        senderPhone: String(senderPhone).trim()
    };
}

// Local HTTP server: serves the exact same Dashboard UI + API routes + /qr
const port = Number(process.env.PORT || 3000);
const publicIndexPath = path.join(__dirname, 'public', 'index.html');

const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    // API routes (for standalone local usage)
    if (pathname === '/api/logs') return logsHandler(req, res);
    if (pathname === '/api/bot/heartbeat') return heartbeatHandler(req, res);
    if (pathname === '/api/bot/control') return controlHandler(req, res);
    if (pathname === '/api/auth') return authHandler(req, res);

    if (pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, status: botStatus, dashboardSync: Boolean(DASHBOARD_URL) }));
    }

    if (pathname === '/qr') {
        const qrPath = path.join(__dirname, 'SCAN_THIS_QR_CODE.png');
        if (fs.existsSync(qrPath)) {
            res.writeHead(200, { 'Content-Type': 'image/png' });
            return res.end(fs.readFileSync(qrPath));
        }
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(botStatus === 'ready' ? 'WhatsApp already connected!' : 'QR not ready yet. Refresh in 5s.');
    }

    if (pathname === '/' || pathname === '/index.html') {
        if (fs.existsSync(publicIndexPath)) {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            return res.end(fs.readFileSync(publicIndexPath));
        }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
});

server.listen(port, '0.0.0.0', () => {
    console.log(`Dashboard & QR server running on http://localhost:${port}`);
    if (DASHBOARD_URL) {
        console.log(`Live Vercel Dashboard Sync ENABLED -> ${DASHBOARD_URL}`);
    } else {
        console.log('Running in standalone mode (set DASHBOARD_URL to sync with Vercel).');
    }
});

// Send periodic heartbeat every 20s so Vercel dashboard knows worker is alive
const heartbeatTimer = setInterval(() => {
    syncHeartbeat().catch(() => {});
}, 20000);
heartbeatTimer.unref?.();

async function startWhatsAppClient() {
    const client = new Client({
        authStrategy: new LocalAuth(),
        puppeteer: {
            headless: true,
            executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--no-zygote',
                '--disable-gpu'
            ]
        }
    });

    client.on('qr', async (qr) => {
        console.log('\n--- SCAN THIS QR CODE ---');
        qrcode.generate(qr, { small: true });

        const qrImagePath = path.join(__dirname, 'SCAN_THIS_QR_CODE.png');
        try {
            await QRCode.toFile(qrImagePath, qr, {
                color: { dark: '#000000', light: '#FFFFFF' },
                width: 480,
                margin: 2
            });
            currentQrDataUrl = await QRCode.toDataURL(qr, {
                color: { dark: '#000000', light: '#FFFFFF' },
                width: 360,
                margin: 2
            });
            botStatus = 'waiting_qr';
            console.log(`QR Code saved at: ${qrImagePath}`);
            await syncHeartbeat({
                status: 'waiting_qr',
                qrDataUrl: currentQrDataUrl,
                note: 'WhatsApp link karne ke liye QR scan karein.'
            });
        } catch (err) {
            console.error('Failed to generate QR image:', err.message);
        }
    });

    client.on('ready', async () => {
        const qrImagePath = path.join(__dirname, 'SCAN_THIS_QR_CODE.png');
        if (fs.existsSync(qrImagePath)) fs.unlinkSync(qrImagePath);

        botStatus = 'ready';
        currentQrDataUrl = null;
        connectedInfo = {
            phone: client.info?.wid?.user ? `+${client.info.wid.user}` : null,
            pushname: client.info?.pushname || DEFAULT_OWNER_NAME
        };

        console.log('\nWhatsApp Polite AI Bot is Ready!');
        await syncHeartbeat({
            status: 'ready',
            qrDataUrl: null,
            note: 'Bot connected hai aur polite replies active hain.'
        });
    });

    client.on('disconnected', async (reason) => {
        console.warn('WhatsApp disconnected:', reason);
        botStatus = 'offline';
        await syncHeartbeat({
            status: 'offline',
            note: `Disconnected: ${reason}`
        });
    });

    // Handle Incoming Calls politely
    client.on('incoming_call', async (call) => {
        try {
            const control = await getActiveControl();
            if (control.paused) return;

            const ownerName = control.ownerName || DEFAULT_OWNER_NAME;
            const callReply = getPoliteCallReply(ownerName);
            await client.sendMessage(call.from, callReply, { sendSeen: false });

            await recordMessageLog({
                senderId: call.from,
                senderPhone: formatPhoneFromJid(call.from),
                senderName: formatPhoneFromJid(call.from) || 'Incoming Caller',
                incomingMessage: '[Incoming WhatsApp Call]',
                replyMessage: callReply,
                type: 'call',
                flaggedAbusive: false,
                timestamp: new Date().toISOString()
            });
            console.log(`Polite call reply sent to ${call.from}`);
        } catch (err) {
            console.error('Incoming call reply error:', err.message);
        }
    });

    const processedMessageIds = new Set();
    const stickerReplyCooldown = new Map(); // chatJid -> timestamp

    async function sendTextReply(to, msgObj, text) {
        try {
            return await client.sendMessage(to, text, { sendSeen: false });
        } catch (firstErr) {
            console.warn('Direct sendMessage fallback:', firstErr?.message || firstErr);
            return await msgObj.reply(text);
        }
    }

    async function sendFallbackAndLog(from, msg, incomingLabel, replyText, type = 'text') {
        const control = await getActiveControl();
        const senderMeta = await resolveSenderMeta(msg, from);
        if (control.paused) {
            await recordMessageLog({
                ...senderMeta,
                incomingMessage: incomingLabel,
                replyMessage: '[Bot Paused — Auto-reply nahi bheja gaya]',
                type,
                flaggedAbusive: false,
                timestamp: new Date().toISOString()
            });
            return;
        }
        try {
            await sendTextReply(from, msg, replyText);
            console.log(`Fallback polite reply sent to ${senderMeta.senderName}: "${replyText}"`);
        } catch (sendErr) {
            console.error('Fallback send error:', sendErr?.stack || sendErr?.message || sendErr);
        }
        await recordMessageLog({
            ...senderMeta,
            incomingMessage: incomingLabel,
            replyMessage: replyText,
            type,
            flaggedAbusive: false,
            timestamp: new Date().toISOString()
        });
    }

    // Handle Incoming Messages
    client.on('message_create', async (msg) => {
        const from = msg.from || '';
        const isRealPerson = (from.endsWith('@c.us') || from.endsWith('@lid'))
            && !from.includes('@newsletter')
            && from !== 'status@broadcast';

        if (!isRealPerson || msg.fromMe) return;

        const msgKey = msg.id?._serialized || `${from}_${msg.timestamp}_${msg.body}`;
        if (processedMessageIds.has(msgKey)) return;
        processedMessageIds.add(msgKey);
        if (processedMessageIds.size > 500) {
            const first = processedMessageIds.values().next().value;
            processedMessageIds.delete(first);
        }

        const isIncomingVoice = msg.type === 'audio' || msg.type === 'voice' || msg.type === 'ptt';
        let userMessage = msg.body || '';
        console.log(`Incoming from ${from} (type=${msg.type}): "${userMessage}"`);

        // STICKER HANDLING (polite reply with 30s cooldown per chat)
        if (msg.type === 'sticker') {
            const lastAt = stickerReplyCooldown.get(from) || 0;
            if (Date.now() - lastAt < 30000) return;
            stickerReplyCooldown.set(from, Date.now());
            const replyText = 'Shukriya aapke sticker ka! Agar koi kaam ya baat ho to meharbani farma kar message likh dein, main hazir hun.';
            await sendFallbackAndLog(from, msg, '[Sticker]', replyText, 'text');
            return;
        }

        // VOICE MESSAGE HANDLING (STT with polite fallback if media download fails)
        if (msg.hasMedia && isIncomingVoice) {
            if (!groq) {
                console.warn('GROQ_API_KEY missing: cannot transcribe voice note.');
                const replyText = 'Assalam-o-Alaikum, aapka voice note mil gaya hai. Meharbani farma kar text mein message bhej dein, main foran jawab dunga. Shukriya!';
                await sendFallbackAndLog(from, msg, '[Voice Note]', replyText, 'voice');
                return;
            }
            console.log(`Voice note from ${from}. Transcribing...`);
            const tempInput = path.join(__dirname, `temp_in_${Date.now()}.ogg`);
            try {
                const media = await msg.downloadMedia();
                if (!media || !media.data) {
                    throw new Error('WhatsApp media download returned empty');
                }
                fs.writeFileSync(tempInput, Buffer.from(media.data, 'base64'));

                const transcription = await groq.audio.transcriptions.create({
                    file: fs.createReadStream(tempInput),
                    model: 'whisper-large-v3',
                    language: 'ur'
                });
                userMessage = transcription.text || '';
                console.log(`Transcribed: "${userMessage}"`);
            } catch (err) {
                console.error('Transcription error:', err?.message || err);
                const replyText = 'Assalam-o-Alaikum, aapka voice note mil gaya hai lekin is waqt technical wajah se main isay sun nahi pa raha hun. Meharbani farma kar apna message text mein bhej dein, main foran polite reply karunga. Shukriya!';
                await sendFallbackAndLog(from, msg, '[Voice Note — could not transcribe]', replyText, 'voice');
                return;
            } finally {
                if (fs.existsSync(tempInput)) fs.unlinkSync(tempInput);
            }
        }

        if (!userMessage || userMessage.trim() === '') return;

        const control = await getActiveControl();
        const senderMeta = await resolveSenderMeta(msg, from);
        const wasAbusive = isRudeOrAbusive(userMessage);

        // Respect Pause toggle from Dashboard
        if (control.paused) {
            await recordMessageLog({
                ...senderMeta,
                incomingMessage: userMessage,
                replyMessage: '[Bot Paused — Auto-reply nahi bheja gaya]',
                type: isIncomingVoice ? 'voice' : 'text',
                flaggedAbusive: wasAbusive,
                timestamp: new Date().toISOString()
            });
            return;
        }

        try {
            let chat = null;
            let history = [];
            try {
                chat = await msg.getChat();
                history = await chat.fetchMessages({ limit: 30 });
            } catch (chatErr) {
                console.warn('Chat/history fetch skipped:', chatErr?.message || chatErr);
            }

            const conversationHistory = history.length > 0
                ? history
                    .filter((m) => m.body && m.body.trim() !== '')
                    .slice(-20)
                    .map((m) => ({
                        role: m.fromMe ? 'assistant' : 'user',
                        content: m.body
                    }))
                : [{ role: 'user', content: userMessage }];

            // Resend / Forward previous data politely
            const isRequestToResend = /dobara|phir se|resend|send again|wapis bhej|wapas bhej|dubara|forward|screenshot|ss |screen shot/i.test(userMessage.toLowerCase());
            if (isRequestToResend && history.length > 0) {
                const targetMsg = history
                    .slice()
                    .reverse()
                    .find((m) => m.id.id !== msg.id.id && (m.hasMedia || (m.body && m.body.length > 50)));

                if (targetMsg) {
                    const replyText = isUrduScript(userMessage)
                        ? 'جی بالکل، میں ابھی دوبارہ بھیج رہا ہوں۔'
                        : 'Ji bilkul, main abhi dobara send kar raha hun.';
                    await sendTextReply(from, msg, replyText);
                    await new Promise((resolve) => setTimeout(resolve, 1200));
                    await targetMsg.forward(from);

                    await recordMessageLog({
                        ...senderMeta,
                        incomingMessage: userMessage,
                        replyMessage: `${replyText} [Previous message/media forwarded]`,
                        type: 'forward',
                        flaggedAbusive: wasAbusive,
                        timestamp: new Date().toISOString()
                    });
                    return;
                }
            }

            // Natural typing delay
            if (chat) {
                await chat.sendStateTyping().catch(() => {});
            }
            await new Promise((resolve) => setTimeout(resolve, 1200));

            let rawReply = '';
            if (groq) {
                try {
                    const completion = await groq.chat.completions.create({
                        messages: [
                            {
                                role: 'system',
                                content: buildPoliteSystemPrompt({
                                    ownerName: control.ownerName || DEFAULT_OWNER_NAME,
                                    customNote: control.customNote || '',
                                    wasAbusive
                                })
                            },
                            ...conversationHistory
                        ],
                        model: GROQ_MODEL,
                        temperature: 0.45,
                        max_tokens: 400
                    });
                    rawReply = completion.choices?.[0]?.message?.content || '';
                } catch (aiErr) {
                    console.error('Groq AI error (using polite fallback):', aiErr.message);
                    rawReply = getPoliteFallback(userMessage, wasAbusive);
                }
            } else {
                rawReply = getPoliteFallback(userMessage, wasAbusive);
            }

            // Hard zero-abuse safety filter on every outgoing reply
            const responseText = sanitizePoliteReply(rawReply, userMessage, wasAbusive);

            const allowVoiceReply = control.voiceReplies !== false;
            if (isIncomingVoice && allowVoiceReply) {
                try {
                    const cleanForTts = responseText.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '');
                    const ttsLang = isUrduScript(cleanForTts) ? 'ur' : 'en-US';
                    const chunks = googleTTS.getAllAudioUrls(cleanForTts, {
                        lang: ttsLang,
                        slow: false,
                        host: 'https://translate.google.com'
                    });

                    const tempMp3s = [];
                    const stamp = Date.now();
                    const tempOgg = path.join(__dirname, `temp_${stamp}.ogg`);
                    const finalOgg = path.join(__dirname, `final_${stamp}.ogg`);

                    for (let i = 0; i < chunks.length; i++) {
                        const tempMp3 = path.join(__dirname, `temp_${stamp}_${i}.mp3`);
                        const response = await axios.get(chunks[i].url, { responseType: 'arraybuffer' });
                        fs.writeFileSync(tempMp3, Buffer.from(response.data));
                        tempMp3s.push(tempMp3);
                    }

                    await new Promise((resolve, reject) => {
                        let command = ffmpeg();
                        tempMp3s.forEach((file) => { command = command.input(file); });
                        command.on('end', resolve).on('error', reject).mergeToFile(tempOgg, __dirname);
                    });

                    await new Promise((resolve, reject) => {
                        ffmpeg(tempOgg)
                            .toFormat('ogg')
                            .audioCodec('libopus')
                            .on('end', resolve)
                            .on('error', reject)
                            .save(finalOgg);
                    });

                    const media = MessageMedia.fromFilePath(finalOgg);
                    await client.sendMessage(from, media, { sendAudioAsVoice: true, sendSeen: false });

                    tempMp3s.forEach((f) => { if (fs.existsSync(f)) fs.unlinkSync(f); });
                    if (fs.existsSync(tempOgg)) fs.unlinkSync(tempOgg);
                    if (fs.existsSync(finalOgg)) fs.unlinkSync(finalOgg);
                } catch (ttsErr) {
                    console.error('Voice TTS fallback to text:', ttsErr.message);
                    await sendTextReply(from, msg, responseText);
                }
            } else {
                await sendTextReply(from, msg, responseText);
            }

            await recordMessageLog({
                ...senderMeta,
                incomingMessage: userMessage,
                replyMessage: responseText,
                type: isIncomingVoice ? 'voice' : 'text',
                flaggedAbusive: wasAbusive,
                timestamp: new Date().toISOString()
            });

            console.log(`Polite reply sent to ${senderMeta.senderName}: "${responseText}"`);
        } catch (error) {
            console.error('Message handling error:', error?.stack || error?.message || error);
        }
    });

    console.log('Starting WhatsApp Polite AI Bot...');
    client.initialize();
}

// Allow running HTTP server without launching Chrome when checking dashboard only
if (process.env.DASHBOARD_ONLY !== '1') {
    startWhatsAppClient();
} else {
    console.log('DASHBOARD_ONLY=1 set — skipping WhatsApp browser launch.');
}
