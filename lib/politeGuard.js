// Shared polite persona & anti-abuse safety guard for WhatsApp replies

const ABUSIVE_PATTERNS = [
    // Common English profanity / insults
    /\b(fuck|fucking|fucked|fucker|shit|bullshit|bitch|bastard|asshole|dick|pussy|cunt|slut|whore|idiot|stupid|dumbass|moron|stfu|mf|motherfucker|shut up|loser|scam|hate you|go to hell)\b/i,
    // Common Roman Urdu / Hindi abusive words & variants
    /\b(gali|gaali|kutta|kutti|kamine|kamina|kamini|harami|haramzada|haramzadi|bhenchod|bc|madarchod|mc|behenchod|chutiya|chutya|chut|loda|lora|lodu|lauda|gandu|gaandu|randi|khotay|khota|khote|ullu|ullu ka pattha|pagal|bewakoof|besharam|ghatiya|zalim|jahil|bkwas|bakwas|dafa|dafa ho|bhaag|mar ja|lanat|laant|badtameez|tameez nahi|saala|sala|sali|suar|janwar)\b/i,
    // Urdu script abusive words (bounded by non-Arabic-script chars so words like سکتا / تصور never false-match)
    /(?<![\u0621-\u064A\u0671-\u06D3])(کتے|کتا|کمینہ|کمینے|حرامی|حرامزادہ|بہن\s*چود|مادر\s*چود|چوتیا|گانڈو|رنڈی|بکواس|دفعہ|لعنت|بدتمیز|بے\s*شرم|بیوقوف|جاہل|غلیظ|سور|کھوتا|الو)(?![\u0621-\u064A\u0671-\u06D3])/u
];

function isUrduScript(text) {
    return /[\u0600-\u06FF]/.test(String(text || ''));
}

function isRudeOrAbusive(text) {
    if (!text || typeof text !== 'string') return false;
    return ABUSIVE_PATTERNS.some((pattern) => pattern.test(text));
}

function buildPoliteSystemPrompt({ ownerName = 'Asif', customNote = '', wasAbusive = false } = {}) {
    const safeOwner = String(ownerName || 'Asif').trim() || 'Asif';
    const extraGuidance = customNote && String(customNote).trim()
        ? `\nADDITIONAL OWNER INSTRUCTION:\n${String(customNote).trim()}\n`
        : '';

    const deescalationRule = wasAbusive
        ? '\nIMPORTANT: The sender used rude or abusive language. Stay completely calm, dignified, and polite. Do NOT argue, scold aggressively, or return insults. Kindly request respectful conversation and offer to help politely.'
        : '';

    return `You are replying on WhatsApp on behalf of ${safeOwner}, a polite, respectful, and helpful person from Pakistan.

STRICT POLITE & SAFETY RULES (NON-NEGOTIABLE):
1. Always respond in a very polite, warm, humble, and respectful tone (use respectful words like "Ji", "Assalam-o-Alaikum", "Shukriya", "Meharbani", "Please", "Thank you" naturally where appropriate).
2. ZERO ABUSE POLICY: Never use swearing, slang, insults, threats, anger, sarcasm, mocking, or harsh language under ANY circumstances — even if the other person abuses, provokes, or uses bad language.
3. Match the sender's language naturally:
   - Roman Urdu -> polite Roman Urdu
   - Urdu Script -> polite Urdu Script
   - English -> polite English
4. If someone is rude or sends inappropriate content, calmly ask them to keep the conversation respectful and offer help politely.
5. Keep replies concise, clear, and natural for WhatsApp (1 to 3 short sentences max).
6. Never share private data, passwords, API keys, OTPs, or financial details.
7. Never make false promises on behalf of ${safeOwner}; if unsure, politely say ${safeOwner} will review and reply shortly.
8. Keep punctuation gentle and friendly (no shouting in ALL CAPS, no excessive exclamation marks).${extraGuidance}${deescalationRule}`;
}

function getPoliteFallback(textForLang = '', wasAbusive = false) {
    const urdu = isUrduScript(textForLang);

    if (wasAbusive) {
        return urdu
            ? 'معذرت، براہ کرم مہذب زبان استعمال کریں۔ میں احترام کے ساتھ آپ کی مدد کرنے کے لیے حاضر ہوں، بتائیے میں کیا خدمت کر سکتا ہوں؟'
            : 'Maazrat, please ehtram aur tameez se baat karein. Main aap ki madad karne ke liye hazir hun, bataiye kaise help kar sakta hun?';
    }

    return urdu
        ? 'جی شکریہ، آپ کا پیغام موصول ہو گیا ہے۔ میں بہت جلد آپ کو تفصیلی جواب دوں گا۔'
        : 'Ji shukriya, aap ka message mil gaya hai. Main jald aap ko detail mein reply karta hun.';
}

function sanitizePoliteReply(rawReply, originalUserMessage = '', wasAbusive = false) {
    if (!rawReply || typeof rawReply !== 'string') {
        return getPoliteFallback(originalUserMessage, wasAbusive);
    }

    let cleaned = rawReply
        .replace(/```[\s\S]*?```/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    if (!cleaned) {
        return getPoliteFallback(originalUserMessage, wasAbusive);
    }

    // Hard safety net: if the generated reply ever contains abusive words, replace it
    if (isRudeOrAbusive(cleaned)) {
        return getPoliteFallback(originalUserMessage, true);
    }

    // Soften overly aggressive punctuation
    cleaned = cleaned.replace(/!{2,}/g, '!').replace(/\?{2,}/g, '?');

    return cleaned;
}

function getPoliteCallReply(ownerName = 'Asif') {
    const safeOwner = String(ownerName || 'Asif').trim() || 'Asif';
    return `Assalam-o-Alaikum, ${safeOwner} is waqt thora masroof hun is liye call receive nahi kar saka. Meharbani farma kar apna message ya voice note bhej dein, main jald dekh kar aap ko reply karunga. Shukriya!`;
}

module.exports = {
    ABUSIVE_PATTERNS,
    isUrduScript,
    isRudeOrAbusive,
    buildPoliteSystemPrompt,
    getPoliteFallback,
    sanitizePoliteReply,
    getPoliteCallReply
};
