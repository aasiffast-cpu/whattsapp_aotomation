// Optional 100% Vercel Serverless Webhook for Official Meta WhatsApp Cloud API.
// Set these env vars on Vercel if you want to run directly with Meta WhatsApp Cloud API:
// - WHATSAPP_VERIFY_TOKEN
// - WHATSAPP_ACCESS_TOKEN
// - WHATSAPP_PHONE_NUMBER_ID
// - GROQ_API_KEY

const Groq = require('groq-sdk');
const { addLog, getControl, setHeartbeat } = require('../_store');
const {
    isRudeOrAbusive,
    buildPoliteSystemPrompt,
    sanitizePoliteReply,
    getPoliteFallback
} = require('../../lib/politeGuard');

async function generatePoliteReply(userMessage, ownerName, customNote, wasAbusive) {
    if (!process.env.GROQ_API_KEY) {
        return getPoliteFallback(userMessage, wasAbusive);
    }

    const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
    const completion = await groq.chat.completions.create({
        messages: [
            {
                role: 'system',
                content: buildPoliteSystemPrompt({ ownerName, customNote, wasAbusive })
            },
            {
                role: 'user',
                content: userMessage
            }
        ],
        model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
        temperature: 0.5,
        max_tokens: 220
    });

    const raw = completion.choices?.[0]?.message?.content || '';
    return sanitizePoliteReply(raw, userMessage, wasAbusive);
}

async function sendMetaWhatsAppText(to, bodyText) {
    const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
    if (!phoneId || !accessToken) {
        throw new Error('WHATSAPP_PHONE_NUMBER_ID or WHATSAPP_ACCESS_TOKEN is missing');
    }

    const url = `https://graph.facebook.com/v21.0/${phoneId}/messages`;
    const resp = await fetch(url, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            messaging_product: 'whatsapp',
            to,
            type: 'text',
            text: { body: bodyText }
        })
    });

    if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw new Error(`Meta API send error (${resp.status}): ${errText}`);
    }
    return resp.json();
}

module.exports = async function handler(req, res) {
    // 1. Meta Webhook Verification Challenge
    if (req.method === 'GET') {
        const url = new URL(req.url || '/api/webhook/whatsapp', 'http://localhost');
        const mode = url.searchParams.get('hub.mode');
        const token = url.searchParams.get('hub.verify_token');
        const challenge = url.searchParams.get('hub.challenge');

        if (mode === 'subscribe' && token && token === process.env.WHATSAPP_VERIFY_TOKEN) {
            res.statusCode = 200;
            return res.end(challenge || '');
        }
        res.statusCode = 403;
        return res.end('Forbidden');
    }

    // 2. Incoming WhatsApp Cloud API Events
    if (req.method === 'POST') {
        try {
            let body = req.body;
            if (!body || typeof body === 'string') {
                body = typeof body === 'string' ? JSON.parse(body) : {};
            }

            const entry = body?.entry?.[0];
            const change = entry?.changes?.[0];
            const value = change?.value;
            const message = value?.messages?.[0];

            if (!message) {
                res.statusCode = 200;
                return res.end('EVENT_RECEIVED');
            }

            const from = message.from || '';
            const contactName = value?.contacts?.[0]?.profile?.name || from || 'WhatsApp User';
            const userText = message.text?.body || '';

            await setHeartbeat({
                status: 'ready',
                mode: 'cloud_api',
                phone: value?.metadata?.display_phone_number || null,
                pushname: 'Meta Cloud API',
                qrDataUrl: null,
                note: 'Official Meta WhatsApp Cloud API active hai.'
            });

            if (!userText.trim()) {
                res.statusCode = 200;
                return res.end('EVENT_RECEIVED');
            }

            const control = await getControl();
            if (control.paused) {
                await addLog({
                    senderId: from,
                    senderPhone: from,
                    senderName: contactName,
                    incomingMessage: userText,
                    replyMessage: '[Bot Paused — Auto-reply nahi bheja gaya]',
                    type: 'text',
                    flaggedAbusive: isRudeOrAbusive(userText)
                });
                res.statusCode = 200;
                return res.end('EVENT_RECEIVED');
            }

            const wasAbusive = isRudeOrAbusive(userText);
            const replyText = await generatePoliteReply(
                userText,
                control.ownerName || 'Asif',
                control.customNote || '',
                wasAbusive
            );

            await sendMetaWhatsAppText(from, replyText);

            await addLog({
                senderId: from,
                senderPhone: from,
                senderName: contactName,
                incomingMessage: userText,
                replyMessage: replyText,
                type: 'text',
                flaggedAbusive: wasAbusive
            });

            res.statusCode = 200;
            return res.end('EVENT_RECEIVED');
        } catch (err) {
            console.error('Meta webhook error:', err.message);
            // Always return 200 to Meta so it doesn't spam retries on transient issues
            res.statusCode = 200;
            return res.end('EVENT_RECEIVED');
        }
    }

    res.statusCode = 405;
    res.end('Method not allowed');
};
