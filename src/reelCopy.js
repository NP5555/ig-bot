const logger = require('./logger');
const { countWords } = require('./copywriter');

// Reel copy is not a carousel: no strict A2 word bands and no filler phrases.
// Each act carries one distinct, source-verified sentence.

const DEFAULT_TEXT_MODELS = [
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/ibm/granite-4.0-h-micro',
];

const CLOSE_TEXT = 'Follow for tomorrow\'s story.';

function sentencesOf(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function trimToWords(text, max) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (words.length <= max) return words.join(' ');
  const cut = words.slice(0, max).join(' ').replace(/[,;:]+$/, '');
  return `${cut}.`;
}

function eventPhrase(title) {
  const phrase = String(title || 'this story').replace(/[,(\u2013\u2014].*$/, '').trim();
  return phrase.split(/\s+/).slice(0, 5).join(' ');
}

function pickFacts(topic, n = 3) {
  const source = `${topic.extract || ''} ${topic.summary || ''}`.trim();
  const keyFacts = Array.isArray(topic.keyFacts) ? topic.keyFacts : [];
  const pool = [...keyFacts, ...sentencesOf(source)];
  const seen = new Set();
  const facts = [];
  for (const raw of pool) {
    const s = String(raw || '').replace(/\s+/g, ' ').trim();
    if (s.length < 30 || s.length > 400) continue;
    if (/[()[\]{}]/.test(s)) continue;
    if (/^(may refer to|see also|for other uses)/i.test(s)) continue;
    const key = s.toLowerCase().slice(0, 60);
    if (seen.has(key)) continue;
    seen.add(key);
    facts.push(trimToWords(s, 22));
    if (facts.length >= n) break;
  }
  return facts;
}

function buildHook(topic, facts) {
  const event = eventPhrase(topic.title);
  const first = facts[0] || '';
  const year = (first.match(/\b\d{4}\b/) || [])[0];
  const hooks = [
    `The part of ${event} your textbook skipped.`,
    `${event} did something nobody expected.`,
    year ? `In ${year}, ${event} changed course.` : `What really happened with ${event}?`,
    `Can you guess how ${event} ended?`,
  ];
  return hooks[(Number(topic.id) || 0) % hooks.length];
}

function sourceCopy(topic) {
  const facts = pickFacts(topic, 3);
  const event = eventPhrase(topic.title);
  const slides = [
    buildHook(topic, facts),
    facts[0] || `${event} left a mark on history.`,
    facts[1] || facts[0] || `${event} is remembered for a reason.`,
    facts[2] || facts[1] || facts[0] || `${event} still matters today.`,
    CLOSE_TEXT,
  ].map((body, i) => ({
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
