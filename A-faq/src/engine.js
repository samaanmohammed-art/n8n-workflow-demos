// Deterministic FAQ retrieval for the Palm Grove demo. No LLM, no network.
// This file is inlined into the n8n Code nodes by build.mjs and is also unit-tested directly in Node.
// Everything here is plain ES2019 so it runs in the n8n Code-node sandbox.

const CONFIG = {
  MIN_CONFIDENCE: 0.6,   // below this the message is escalated to a human
  MIN_MARGIN: 0.08,      // best must beat second-best by this much, else ambiguous -> escalate
  MAX_LEN: 1000,         // longer messages are not scored; user is asked to shorten
  FUZZY_WEIGHT: 0.95,
  UNKNOWN_WEIGHT: 2.5,   // a word the FAQ has never seen counts as much as a fairly rare known word, so off-topic words cannot ride one match to a confident answer
  MIN_DICE_GAP: 0.15,    // when two answers tie on coverage, the one whose own question wording is closer wins by at least this much, else escalate
};

const STOP_EN = new Set(('a an the is are am was do does did you your yours i me my we our can could would will to of in on at for and or what whats ' +
  'how when where which there it its this that please u ur have has be about tell want need get any some if so just with from by hey wat wht hw ' +
  'know like also too us them they').split(' '));
const STOP_AR = new Set(('في من الى على هل ما ماذا كيف متى وين اين عن او و لو انا عندكم عندي لدي ممكن ابي ابغي اريد اقدر اي ايش شو هذا هذه ' +
  'لي لك كم ان مع بعد قبل').split(' '));

const GREETINGS = new Set(['hi', 'hello', 'hey', 'hola', 'salam', 'salaam', 'morning', 'afternoon', 'evening', 'good', 'greetings', 'yo',
  'مرحبا', 'اهلا', 'هلا', 'سلام', 'السلام', 'عليكم', 'صباح', 'مساء', 'الخير', 'اهلين', 'هاي']);
const THANKS = new Set(['thanks', 'thank', 'thx', 'shukran', 'ty', 'شكرا', 'مشكور', 'يعطيك', 'العافيه', 'تسلم']);
const HUMAN = [
  /\b(human|real person|live agent|representative|customer (service|support)|operator|somebody real)\b/,
  /\b(speak|talk|chat|connect|transfer|put me)\s+(to|with|through)\b/,
  /\b(want|need|get|call|give me|let me (see|have))\s+(a|the|your|an)?\s*(manager|person|agent|staff member|supervisor)\b/,
  /(موظف|مدير|شخص حقيقي|اكلم|كلم)/];
const ABUSE = new Set(['fuck', 'fucking', 'shit', 'idiot', 'stupid', 'bastard', 'asshole', 'bitch', 'moron', 'useless',
  'غبي', 'حمار', 'كلب', 'حقير', 'قذر', 'وقح', 'تافه']);
const SENSITIVE = [/\b(refund|refunds|chargeback|lawyer|legal|sue|lawsuit|police|fraud|scam|complaint|complain|harass|harassment|password|otp|card number)\b/,
  /(استرجاع|استرداد|محامي|قضيه|شكوي|نصب|احتيال|شرطه|كلمه المرور|تحرش)/];

function normalize(s) {
  return String(s == null ? '' : s)
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')        // tashkeel + tatweel
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isArabic(s) {
  const letters = String(s).match(/\p{L}/gu) || [];
  if (!letters.length) return false;
  const ar = (String(s).match(/[؀-ۿ]/g) || []).length;
  return ar / letters.length > 0.5;
}

function stem(t) {
  if (/^[a-z]+$/.test(t)) {
    if (t.length > 5 && t.endsWith('ing')) return t.slice(0, -3);
    if (t.length > 4 && t.endsWith('ed')) return t.slice(0, -2);
    if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
    return t;
  }
  if (t.length > 4 && t.startsWith('ال')) return t.slice(2);
  return t;
}

function tokens(s) {
  return normalize(s).split(' ').filter(Boolean);
}

function contentTokens(s) {
  return tokens(s).filter((t) => !STOP_EN.has(t) && !STOP_AR.has(t) && !GREETINGS.has(t)).map(stem).filter((t) => t.length > 1 || /\d/.test(t));
}

// Optimal string alignment distance (counts a swap of two adjacent letters as 1 edit).
function osa(a, b) {
  const al = a.length, bl = b.length;
  const d = [];
  for (let i = 0; i <= al; i++) { d[i] = [i]; }
  for (let j = 0; j <= bl; j++) { d[0][j] = j; }
  for (let i = 1; i <= al; i++) {
    for (let j = 1; j <= bl; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[al][bl];
}

function fuzzyEq(a, b) {
  if (a === b) return true;
  if (a.length < 3 || b.length < 3) return false;
  if (!/^[a-z]+$/.test(a) || !/^[a-z]+$/.test(b)) return false;   // typo tolerance for Latin script only
  const max = a.length >= 8 ? 2 : 1;
  if (Math.abs(a.length - b.length) > max) return false;
  if (a.length <= 4 && a[0] !== b[0]) return false;
  return osa(a, b) <= max;
}

function buildIndex(faq) {
  const entries = faq.map((e) => {
    const set = new Set();
    for (const q of (e.q_en || []).concat(e.q_ar || [])) for (const t of contentTokens(q)) set.add(t);
    const qsets = (e.q_en || []).concat(e.q_ar || []).map((q) => new Set(contentTokens(q))).filter((x) => x.size);
    return { id: e.id, set, qsets, sensitive: !!e.sensitive };
  });
  const df = new Map();
  for (const e of entries) for (const t of e.set) df.set(t, (df.get(t) || 0) + 1);
  const N = entries.length;
  const idf = new Map();
  for (const [t, n] of df) idf.set(t, Math.log(1 + N / n));
  return { entries, idf, vocab: Array.from(df.keys()) };
}

function score(index, text) {
  const q = contentTokens(text);
  if (!q.length) return { best: null, confidence: 0, second: 0, ranked: [] };
  // weight: idf for tokens the FAQ knows (exactly or by typo), 1.0 for tokens it does not know.
  const info = q.map((t) => {
    if (index.idf.has(t)) return { t, w: index.idf.get(t), canon: t };
    for (const v of index.vocab) if (fuzzyEq(t, v)) return { t, w: index.idf.get(v), canon: v, fuzzy: true };
    return { t, w: CONFIG.UNKNOWN_WEIGHT, canon: null };
  });
  const total = info.reduce((a, x) => a + x.w, 0);
  const ranked = index.entries.map((e) => {
    let got = 0;
    for (const x of info) {
      if (x.canon && e.set.has(x.canon)) got += x.w * (x.fuzzy ? CONFIG.FUZZY_WEIGHT : 1);
    }
    // Dice overlap against the single closest question wording: breaks ties between sibling entries (hours vs Ramadan hours).
    let dice = 0;
    for (const qs of e.qsets) {
      let inter = 0, wq = 0, wk = 0;
      for (const x of info) wq += x.w;
      for (const t of qs) wk += index.idf.get(t) || 1;
      for (const x of info) if (x.canon && qs.has(x.canon)) inter += x.w;
      const d = wq + wk ? (2 * inter) / (wq + wk) : 0;
      if (d > dice) dice = d;
    }
    return { id: e.id, sensitive: e.sensitive, confidence: total ? got / total : 0, dice };
  }).sort((a, b) => (b.confidence - a.confidence) || (b.dice - a.dice));
  return { best: ranked[0], confidence: ranked[0].confidence, second: ranked[1] ? ranked[1].confidence : 0, diceGap: ranked[1] ? ranked[0].dice - ranked[1].dice : 1, ranked: ranked.slice(0, 3) };
}

// Returns the routing decision for ONE inbound text. Pure function, no I/O.
function decide(index, faqById, rawText) {
  const text = String(rawText == null ? '' : rawText);
  const lang = isArabic(text) ? 'ar' : 'en';
  const norm = normalize(text);
  const toks = norm.split(' ').filter(Boolean);
  const out = (o) => Object.assign({ language: lang, intent: null, faq_id: null, confidence: 0, escalate: false, escalate_reason: null, reply_key: null }, o);

  if (!norm) return out({ intent: 'empty', reply_key: 'need_text' });
  if (text.length > CONFIG.MAX_LEN) return out({ intent: 'too_long', reply_key: 'too_long' });
  if (toks.some((t) => ABUSE.has(t) || ABUSE.has(t.replace(/s$/, '')))) return out({ intent: 'abusive', escalate: true, escalate_reason: 'abusive', reply_key: 'abuse' });
  if (SENSITIVE.some((r) => r.test(norm))) return out({ intent: 'sensitive', escalate: true, escalate_reason: 'sensitive', reply_key: 'sensitive' });
  if (HUMAN.some((r) => r.test(norm))) return out({ intent: 'human_request', escalate: true, escalate_reason: 'human_requested', reply_key: 'handoff' });
  if (toks.length && toks.every((t) => GREETINGS.has(t) || STOP_EN.has(t) || STOP_AR.has(t))) {
    if (toks.some((t) => GREETINGS.has(t))) return out({ intent: 'greeting', reply_key: 'greeting' });
  }
  if (toks.length && toks.every((t) => THANKS.has(t) || GREETINGS.has(t) || STOP_EN.has(t) || STOP_AR.has(t)) && toks.some((t) => THANKS.has(t))) {
    return out({ intent: 'thanks', reply_key: 'thanks' });
  }

  const s = score(index, text);
  const margin = s.confidence - s.second;
  const clear = margin >= CONFIG.MIN_MARGIN || s.diceGap >= CONFIG.MIN_DICE_GAP;
  if (s.best && s.confidence >= CONFIG.MIN_CONFIDENCE && clear) {
    if (s.best.sensitive) return out({ intent: 'faq_sensitive', faq_id: s.best.id, confidence: s.confidence, escalate: true, escalate_reason: 'sensitive_topic', reply_key: 'faq' });
    return out({ intent: 'faq', faq_id: s.best.id, confidence: s.confidence, reply_key: 'faq' });
  }
  return out({ intent: 'low_confidence', faq_id: s.best ? s.best.id : null, confidence: s.confidence, escalate: true, escalate_reason: 'low_confidence', reply_key: 'handoff' });
}

const CANNED = {
  greeting: { en: 'Hello! This is Palm Grove Fitness. Ask me about opening hours, prices, classes, parking, trials or membership.', ar: 'مرحبا! معك نادي بالم جروف. اسألني عن أوقات الدوام والأسعار والحصص والمواقف والتجربة المجانية والاشتراكات.' },
  thanks: { en: 'You are welcome!', ar: 'العفو!' },
  need_text: { en: 'I can only read text messages. Please type your question.', ar: 'أستطيع قراءة الرسائل النصية فقط. من فضلك اكتب سؤالك.' },
  too_long: { en: 'That message is too long for me. Please send a shorter question (under 1000 characters).', ar: 'الرسالة طويلة جدا. من فضلك أرسل سؤالا أقصر (أقل من 1000 حرف).' },
  abuse: { en: 'I want to help, but I cannot continue with that language. I have asked a team member to follow up.', ar: 'أريد مساعدتك ولكن لا أستطيع المتابعة بهذه الألفاظ. طلبت من أحد الفريق التواصل معك.' },
  sensitive: { en: 'This needs a person. I have passed your message to a team member, who will reply here.', ar: 'هذا الموضوع يحتاج إلى موظف. حولت رسالتك إلى أحد الفريق وسيرد عليك هنا.' },
  handoff: { en: 'I am not sure about that one, so I have asked a team member to reply here.', ar: 'لست متأكدا من الإجابة، لذلك طلبت من أحد الفريق الرد عليك هنا.' },
};

function replyText(decision, faqById) {
  const L = decision.language === 'ar' ? 'ar' : 'en';
  if (decision.reply_key === 'faq') {
    const e = faqById[decision.faq_id];
    return e ? (L === 'ar' ? e.a_ar : e.a_en) : CANNED.handoff[L];
  }
  return CANNED[decision.reply_key][L];
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CONFIG, normalize, isArabic, contentTokens, osa, buildIndex, score, decide, replyText, CANNED };
}
