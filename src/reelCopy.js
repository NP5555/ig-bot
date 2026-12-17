const logger = require('./logger');
const { countWords } = require('./copywriter');
const { namesRealPerson, splitSentences } = require('./topics');

// Reel copy is not a carousel: no strict A2 word bands and no filler phrases.
// Each act carries one distinct, source-verified sentence.

const DEFAULT_TEXT_MODELS = [
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/ibm/granite-4.0-h-micro',
];

const CLOSE_TEXT = 'Follow for tomorrow\'s story.';

// A fact line must fit a 6 s act: at local TTS speed, 18 words is about the
// most that still fits after the allowed 1.6x speed-up.
const MAX_FACT_WORDS = Number(process.env.REEL_FACT_WORDS) || 18;

const DANGLING_TAIL = /(?:^|\s)(?:as|in|on|at|by|for|with|from|to|into|of|the|a|an|and|or|but|that|which|while|when|after|before|during|part|including|such)\s*$/i;
// Incomplete trailing phrases left by a hard cut, e.g. "as part of the Soviet".
const INCOMPLETE_PHRASE = /\s(?:as\s+part\s+of|part\s+of|one\s+of|a\s+series\s+of|such\s+as)(?:\s+the)?\s+[A-Za-z-]*$/i;

function trimToWords(text, max) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length <= max) return clean;

  // Preferred cut: the last clause boundary that leaves a usable length.
  const head = words.slice(0, max + 1).join(' ');
  const commaIdx = Math.max(head.lastIndexOf(','), head.lastIndexOf(';'), head.lastIndexOf(':'));
  if (commaIdx > 0) {
    const candidate = head.slice(0, commaIdx).trim().replace(/[,;:\s]+$/, '');
    if (candidate.split(/\s+/).length >= Math.floor(max * 0.5)) return `${candidate}.`;
  }

  // Otherwise cut on a word boundary and strip a dangling connector tail.
  let cut = words.slice(0, max).join(' ');
  cut = cut.replace(INCOMPLETE_PHRASE, '');
  while (DANGLING_TAIL.test(cut)) cut = cut.replace(DANGLING_TAIL, '');
  cut = cut.replace(/[,;:]+$/, '').trim();
  return `${cut}.`;
}

function eventPhrase(title) {
  const phrase = String(title || 'this story').replace(/[,(\u2013\u2014].*$/, '').trim();
  return phrase.split(/\s+/).slice(0, 5).join(' ');
}

// Split a long sentence at a natural clause boundary so a single dense fact can
// still fill two acts without repeating the same line.
function splitClauses(sentence) {
  const match = String(sentence || '').match(
    /^(.{30,}?)(?:,\s*(?:and|but|while|although|which|when|after|before)\s+|;\s+|\s-\s)(.{30,})$/
  );
  if (!match) return null;
  const first = `${match[1].trim().replace(/[,;:\s]+$/, '')}.`;
  const tail = match[2].trim().replace(/^[,;:\s]+/, '');
  if (!tail) return null;
  const second = /[.!?]$/.test(tail) ? tail : `${tail}.`;
  return [first, second.charAt(0).toUpperCase() + second.slice(1)];
}

function factCandidates(topic) {
  const keyFacts = Array.isArray(topic.keyFacts) ? topic.keyFacts : [];
  const pool = [
    ...keyFacts,
    ...splitSentences(topic.extract || ''),
    ...splitSentences(topic.summary || ''),
  ];
  const seen = new Set();
  const out = [];
  for (const raw of pool) {
    const sentence = String(raw || '').replace(/\s+/g, ' ').trim();
    if (sentence.length < 25 || sentence.length > 300) continue;
    if (/[()[\]{}]/.test(sentence)) continue;
    if (/^(may refer to|see also|for other uses)/i.test(sentence)) continue;
    // Fragments left by splitting on abbreviations ("No.1," / "E-2A No.1"):
    // a spoken fact must start with a real word, not a stray number or tail.
    if (/^[\s\d.,;:/)\-]/.test(sentence)) continue;
    if (/^[a-z]/.test(sentence)) continue;
    if (namesRealPerson(sentence, topic.title)) continue;
    const key = sentence.toLowerCase().slice(0, 50);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sentence);
  }
  return out;
}

function pickFacts(topic, n = 3) {
  const candidates = factCandidates(topic);
  const seen = new Set();
  const facts = [];
  const push = (line) => {
    const clean = String(line || '').replace(/\s+/g, ' ').trim();
    if (clean.length < 25) return;
    if (namesRealPerson(clean, topic.title)) return;
    const key = clean.toLowerCase().slice(0, 40);
    if (seen.has(key)) return;
    seen.add(key);
    facts.push(clean);
  };

  // 1. Prefer sentences that are already short enough to speak in full: no
  //    trimming means no half-finished line in the voiceover.
  for (const sentence of candidates) {
    if (countWords(sentence) <= MAX_FACT_WORDS) push(sentence);
  }

  // 2. Split dense sentences at a clause boundary: both halves stay complete.
  if (facts.length < n) {
    for (const sentence of candidates) {
      if (facts.length >= n + 2) break;
      const parts = splitClauses(sentence);
      if (!parts) continue;
      for (const part of parts) {
        if (countWords(part) <= MAX_FACT_WORDS + 4) push(part);
      }
    }
  }

  // 3. Last resort: trim a long sentence, preferring its clause boundary.
  if (facts.length < n) {
    for (const sentence of candidates) push(trimToWords(sentence, MAX_FACT_WORDS));
  }

  return facts.slice(0, n).map((line) => trimToWords(line, MAX_FACT_WORDS));
}

function buildHook(topic, facts) {
  const event = eventPhrase(topic.title);
  const first = facts[0] || '';
  const year = (first.match(/\b\d{4}\b/) || [])[0];
  const hooks = [
    `What actually happened with ${event}?`,
    `${event}: the part most people miss.`,
    `How did ${event} really end?`,
  ];
  return hooks[(Number(topic.id) || 0) % hooks.length];
}

function sourceCopy(topic) {
  const facts = pickFacts(topic, 3);
  const event = eventPhrase(topic.title);
  const bodies = [
    buildHook(topic, facts),
    facts[0],
    facts[1],
    facts[2],
    CLOSE_TEXT,
  ];
  const missing = bodies.slice(1, 4).filter((b) => !b).length;
  if (missing) {
    // Never pad with a repeated line: a reel with fewer than three verified
    // facts is not worth posting, and the renderer will pick another topic.
    throw new Error(`Topic #${topic.id} has only ${facts.length} usable fact line(s); needs 3. Enrich its extract.`);
  }
  const slides = bodies
    .map((body, i) => body || '')
    .filter(Boolean)
    .map((body, i) => ({
    slideIndex: i,
    label: ['HOOK', 'CONTEXT', 'SURPRISE', 'IMPACT', 'FOLLOW'][i],
    heading: '',
    body,
    words: countWords(body),
  }));

  return {
    slides,
    captionLead: `${topic.title}: the short version`,
    captionDetail: trimToWords(facts[0] || topic.summary || '', 30),
    model: 'source-reel-template',
    hookFormula: 'reel-source',
  };
}

async function modelCopy(topic, config) {
  const source = String(topic.extract || topic.summary || '').trim();
  if (!source) return null;
  const models = Array.isArray(config.textModels) && config.textModels.length
    ? config.textModels
    : DEFAULT_TEXT_MODELS;

  const prompt = [
    'You write a 5-beat Instagram Reel script about one history topic.',
    'Use ONLY facts in the source. Never invent names, dates or numbers.',
    'Each line is one distinct, concrete fact or question, max 22 words.',
    'Beat 1: a hook (question or open loop, <= 12 words).',
    'Beats 2-4: three DIFFERENT surprising facts from the source.',
    'Beat 5: a short call to action (<= 10 words).',
    'No filler phrases like "that is the detail worth remembering".',
    'Return ONLY JSON: {"slides":["...","...","...","...","..."]}',
    '',
    `Topic: ${topic.title}`,
    `Source:\n${source.slice(0, 2500)}`,
  ].join('\n');

  for (const model of models) {
    try {
      const url = `https://api.cloudflare.com/client/v4/accounts/${config.cfAccountId}/ai/run/${model}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.cfApiToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: prompt }], max_tokens: 600, temperature: 0.5 }),
        signal: AbortSignal.timeout(45000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(`text model ${model} failed`);
      const content = data.result?.choices?.[0]?.message?.content || data.result?.response || '';
      const match = String(content).match(/\{[\s\S]*\}/);
      if (!match) throw new Error('no JSON');
      const parsed = JSON.parse(match[0]);
      if (!Array.isArray(parsed.slides) || parsed.slides.length !== 5) throw new Error('need 5 slides');
      const slides = parsed.slides.map((s) => String(s || '').replace(/\s+/g, ' ').trim());
      if (slides.some((s) => !s || countWords(s) > 26)) throw new Error('slide empty or too long');
      const sourceNumbers = new Set((source.match(/\b\d[\d,]*\b/g) || []).map((n) => n.replace(/,/g, '')));
      const bad = slides.flatMap((s) => (s.match(/\b\d[\d,]*\b/g) || []).map((n) => n.replace(/,/g, ''))).filter((n) => !sourceNumbers.has(n));
      if (bad.length) throw new Error(`unverified numbers: ${bad.join(',')}`);
      return {
        slides: slides.map((body, i) => ({
          slideIndex: i,
          label: ['HOOK', 'CONTEXT', 'SURPRISE', 'IMPACT', 'FOLLOW'][i],
          heading: '',
          body,
          words: countWords(body),
        })),
        captionLead: `${topic.title}: the short version`,
        captionDetail: slides[1],
        model,
        hookFormula: 'reel-model',
      };
    } catch (err) {
      logger.warn(`Reel copy (${model}) rejected: ${err.message}`);
    }
  }
  return null;
}

async function generateReelCopy(topic, config = {}) {
  const modeled = await modelCopy(topic, config).catch((err) => {
    logger.warn(`Reel copy model error: ${err.message}`);
    return null;
  });
  return modeled || sourceCopy(topic);
}

module.exports = {
  generateReelCopy,
  sourceCopy,
  pickFacts,
};
