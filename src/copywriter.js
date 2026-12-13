const logger = require('./logger');

// Current Cloudflare Workers AI text models (checked via /ai/models/search).
// The example model in IMAGE_PROMPTS.md is no longer listed, so use live ones.
const DEFAULT_TEXT_MODELS = [
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/ibm-granite/granite-4.0-h-micro',
];
const CF_TIMEOUT_MS = 45000;

// Safe hook templates: no unverified number words such as "one" unless the
// year/number is taken directly from the source text.
const HOOK_FORMULAS = [
  { id: 'curiosity', template: 'What really happened when the {event} unfolded?' },
  { id: 'contrast', template: 'The story of the {event} has a surprising beginning.' },
  { id: 'numbers', template: 'In {year}, the story of the {event} changed everything.', requiresNumbers: true },
  { id: 'myth', template: 'Taught this about {event}? The source adds detail.', requiresMythSupport: true },
  { id: 'stakes', template: 'The events of {year} changed the region forever.', requiresYear: true },
  { id: 'challenge', template: 'Can you guess how the {event} ended?' },
  { id: 'hidden', template: 'The part of the {event} nobody talks about.' },
  // REELS_PLAYBOOK hook formulas (safe open loops, no unverified claims).
  { id: 'skipped', template: 'The part of the {event} your textbook skipped.' },
  { id: 'unexpected', template: 'The {event} did something nobody expected.' },
];

// A2 targets. Model output is accepted only when all five slides fall inside
// these limits; otherwise a source-derived template is used to hit the limits.
const SLIDE_SPECS = [
  { role: 'hook', purpose: 'HOOK', min: 8, max: 12 },
  { role: 'context', purpose: 'CONTEXT', min: 15, max: 20 },
  { role: 'surprise', purpose: 'SURPRISE', min: 15, max: 20 },
  { role: 'impact', purpose: 'IMPACT', min: 15, max: 20 },
  { role: 'close', purpose: 'FOLLOW', min: 8, max: 10 },
];

// These phrases add no facts; they are only used to reach the A2 word-count
// bands when a source summary is shorter than five full slides.
const FRAMING_PHRASES = [
  'The source records this clearly.',
  'That is the detail worth remembering.',
  'This is the part that stands out.',
  'The reason it still matters is simple.',
  'Here is the key detail behind the story.',
];

const CLOSE_TEXT = 'Comment below and follow for more history stories.';

// Cloudflare Workers AI free-tier quotas are per account/day. Once a text
// quota error is seen in a process, use the source-derived template directly.
let textQuotaExhausted = false;

const NUMBER_WORDS = {
  one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7',
  eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12', dozen: '12',
  hundred: '100', thousand: '1000', million: '1000000', billion: '1000000000',
};

function countWords(text) {
  return String(text || '').trim().split(/\s+/).filter(Boolean).length;
}

/** Digit sequences only. Any digit in slide text must also exist in the source. */
function extractDigitNumbers(text) {
  const matches = String(text || '').match(/\b\d[\d,]*(?:\.\d+)?\b/g) || [];
  return new Set(matches.map((n) => n.replace(/,/g, '')));
}

function extractSourceNumbers(text) {
  const numbers = extractDigitNumbers(text);
  for (const word of String(text || '').toLowerCase().match(/\b[a-z]+\b/g) || []) {
    if (NUMBER_WORDS[word]) numbers.add(NUMBER_WORDS[word]);
  }
  return numbers;
}

/** A1 fact safety: every number/year used in slide text must exist in the source. */
function checkNumbers(slideTexts, sourceText) {
  const sourceNumbers = extractSourceNumbers(sourceText);
  const used = new Set();
  for (const text of slideTexts) {
    for (const num of extractDigitNumbers(text)) used.add(num);
  }
  const violations = [...used].filter((num) => !sourceNumbers.has(num));
  return { ok: violations.length === 0, violations };
}

function chooseHookFormula(sourceText, lastFormulaId) {
  const source = String(sourceText || '');
  const hasNumbers = /\d/.test(source);
  const hasYear = /\b\d{4}\b/.test(source);
  const supportsMyth = /\b(myth|believed|thought|popularly|actually|however|contrary|misconception)\b/i.test(source);

  const eligible = HOOK_FORMULAS.filter((f) => (
    f.id !== lastFormulaId
    && (!f.requiresNumbers || hasNumbers)
    && (!f.requiresYear || hasYear)
    && (!f.requiresMythSupport || supportsMyth)
  ));
  const pool = eligible.length ? eligible : HOOK_FORMULAS.filter((f) => f.id !== lastFormulaId);

  const lastIdx = HOOK_FORMULAS.findIndex((f) => f.id === lastFormulaId);
  const start = lastIdx >= 0 ? (lastIdx + 1) % HOOK_FORMULAS.length : 0;
  for (let i = 0; i < HOOK_FORMULAS.length; i++) {
    const candidate = HOOK_FORMULAS[(start + i) % HOOK_FORMULAS.length];
    if (pool.includes(candidate)) return candidate;
  }
  return HOOK_FORMULAS[0];
}

function parseJsonResponse(content) {
  let text = String(content || '').trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) text = text.slice(start, end + 1);
  return JSON.parse(text);
}

/** Tolerate a malformed closing brace/array from small text models. */
function parseCopyResponse(content) {
  try {
    return parseJsonResponse(content);
  } catch {
    const text = String(content || '');
    const slidesMatch = text.match(/"slides"\s*:\s*\[([\s\S]*?)\](?=\s*,|\s*})/);
    if (!slidesMatch) throw new Error('Could not parse text model JSON');
    const slides = JSON.parse(`[${slidesMatch[1]}]`);
    const leadMatch = text.match(/"captionLead"\s*:\s*("(?:\\.|[^"\\])*")/);
    const detailMatch = text.match(/"captionDetail"\s*:\s*("(?:\\.|[^"\\])*")/);
    return {
      slides,
      captionLead: leadMatch ? JSON.parse(leadMatch[1]) : '',
      captionDetail: detailMatch ? JSON.parse(detailMatch[1]) : '',
    };
  }
}

function buildPromptText(topic, sourceText, formula, attempt, previousError) {
  const rules = SLIDE_SPECS.map((spec, i) => (
    `${i + 1}. ${spec.purpose.toLowerCase()} (${spec.min}-${spec.max} words)${i === 0 ? ' — MUST follow this hook formula: ' + formula.template : ''}`
  ));
  const keyFacts = Array.isArray(topic.keyFacts) ? topic.keyFacts.filter(Boolean) : [];

  return [
    'You write short, accurate copy for a 5-slide Instagram history carousel.',
    'Rewrite the source facts. Do NOT invent dates, numbers, names or events.',
    'Write every number as digits. Any digit used must appear in the source text below.',
    'Hit the exact word count for every slide. If you cannot, return INVALID instead of guessing.',
    'Plain words, one idea per slide, no jargon, no emojis, no clickbait words such as "shocking" or "you won\'t believe".',
    'Slide 5 must invite a comment and a follow.',
    '',
    `Topic title: ${topic.title}`,
    `Category: ${topic.category}`,
    `Source text (ONLY source of facts):\n${sourceText}`,
    keyFacts.length
      ? `\nKey facts from the same source (use these to add detail):\n${keyFacts.map((f) => `- ${f}`).join('\n')}`
      : '',
    '',
    `Hook formula for slide 1 (fill placeholders using the source): ${formula.template}`,
    '',
    'Return ONLY valid JSON with this exact schema (close the slides array before captionLead):',
    '{"slides":["slide 1","slide 2","slide 3","slide 4","slide 5"],"captionLead":"the hook restated in different words","captionDetail":"one extra interesting detail from the source, 2 short sentences"}',
    '',
    'Exact word counts: ' + rules.join(' | '),
    attempt > 1 ? `Previous attempt was rejected: ${previousError}. Fix it exactly.` : '',
  ].filter(Boolean).join('\n');
}

async function callCloudflareText(config, promptText, model) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${config.cfAccountId}/ai/run/${model}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.cfApiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messages: [{ role: 'user', content: promptText }],
      max_tokens: 900,
      temperature: 0.5,
    }),
    signal: AbortSignal.timeout(CF_TIMEOUT_MS),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) {
    const msg = Array.isArray(data.errors) && data.errors.length
      ? data.errors.map((e) => e.message || JSON.stringify(e)).join('; ')
      : `HTTP ${response.status}`;
    const err = new Error(`Cloudflare text API (${model}): ${String(msg).slice(0, 300)}`);
    err.status = response.status;
    throw err;
  }

  const content = data.result?.choices?.[0]?.message?.content || data.result?.response;
  if (!content) throw new Error(`Cloudflare text API (${model}) returned empty content`);
  return { content: String(content).trim(), model };
}

function validatePayload(payload) {
  if (!payload || !Array.isArray(payload.slides) || payload.slides.length !== 5) {
    throw new Error('Text model JSON must contain exactly 5 slides');
  }

  const slides = payload.slides.map((s) => String(s || '').replace(/\s+/g, ' ').trim());
  const words = slides.map(countWords);
  const problems = [];
  SLIDE_SPECS.forEach((spec, i) => {
    if (words[i] < spec.min || words[i] > spec.max) {
      problems.push(`slide ${i + 1} has ${words[i]} words (need ${spec.min}-${spec.max})`);
    }
  });
  if (problems.length) throw new Error(problems.join('; '));

  const captionLead = String(payload.captionLead || '').replace(/\s+/g, ' ').trim();
  const captionDetail = String(payload.captionDetail || '').replace(/\s+/g, ' ').trim();
  if (!captionLead || !captionDetail) {
    throw new Error('Text model JSON missing captionLead or captionDetail');
  }

  return { slides, words, captionLead, captionDetail };
}

function sourceSentences(sourceText) {
  return String(sourceText || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function eventPhrase(title) {
  let phrase = String(title || 'this event')
    .replace(/[,(\u2013\u2014].*$/, '')
    .trim();

  // Keep the part before a colon when it is already descriptive enough.
  const colonIndex = phrase.indexOf(':');
  if (colonIndex > 0 && countWords(phrase.slice(0, colonIndex)) >= 2) {
    phrase = phrase.slice(0, colonIndex).trim();
  }

  const words = phrase.split(/\s+/).filter(Boolean).slice(0, 5);
  while (words.length > 1 && /^(and|of|the|a|an)$/i.test(words[words.length - 1])) words.pop();
  return words.join(' ') || 'this event';
}

function firstYear(sourceText) {
  const match = String(sourceText || '').match(/\b\d{4}\b/);
  return match ? match[0] : null;
}

function buildHook(formula, topic, sourceText) {
  const event = eventPhrase(topic.title);
  const year = firstYear(sourceText);

  switch (formula.id) {
    case 'curiosity':
      return `What really happened when ${event} unfolded?`;
    case 'contrast':
      return `The story of ${event} has a surprising beginning.`;
    case 'numbers':
      return year
        ? `In ${year}, the story of ${event} changed everything.`
        : `The story of ${event} changed everything.`;
    case 'myth':
      return `Taught this about ${event}? The source adds detail.`;
    case 'stakes':
      return year
        ? `The events of ${year} changed the region forever.`
        : 'The events changed the region forever.';
    case 'challenge':
      return `Can you guess how ${event} ended?`;
    case 'hidden':
      return `The part of ${event} nobody talks about.`;
    case 'skipped':
      return `The part of ${event} your textbook skipped.`;
    case 'unexpected':
      return `${capitalizeFirst(event)} did something nobody expected.`;
    default:
      return `What really happened when ${event} unfolded?`;
  }
}

function capitalizeFirst(text) {
  const value = String(text || '').trim();
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

/**
 * Fit text to an A2 band using only source-derived words plus fact-free
 * framing phrases. Never introduces a number that is not in the source.
 */
const WEAK_ENDINGS = /^(of|and|or|the|a|an|in|on|at|to|for|with|by|from|as|into|its|was|were|is|are|that|which|who|will|would|has|have|had)$/i;

function trimUnitToFit(unit, spec) {
  let words = String(unit || '').trim().split(/\s+/).filter(Boolean);
  if (words.length <= spec.max) return words.join(' ');

  words = words.slice(0, spec.max);
  const commaIndex = words.map((w, i) => (/[,;]$/.test(w) ? i : -1)).filter((i) => i >= 0).pop();
  if (commaIndex !== undefined && commaIndex + 1 >= spec.min) {
    words = words.slice(0, commaIndex + 1);
  }

  while (words.length > spec.min && (WEAK_ENDINGS.test(words[words.length - 1]) || /'s$/i.test(words[words.length - 1]))) {
    words.pop();
  }
  return words.join(' ').replace(/[,;:]+$/, '');
}

function fitToRange(text, spec, sourceText, slideIndex) {
  const units = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+/)
    .filter(Boolean);

  // Prefer whole sentences. Oversized source sentences are trimmed at a comma
  // or natural word boundary instead of being dropped entirely.
  const chosen = [];
  for (const rawUnit of units) {
    const unit = trimUnitToFit(rawUnit, spec);
    const candidate = chosen.concat(unit);
    if (countWords(candidate.join(' ')) <= spec.max) chosen.push(unit);
    else break;
  }

  let result = chosen.join(' ');
  let added = 0;
  while (countWords(result) < spec.min && added < FRAMING_PHRASES.length) {
    const phrase = FRAMING_PHRASES[(slideIndex + added) % FRAMING_PHRASES.length];
    if (countWords(`${result} ${phrase}`) <= spec.max) result = `${result} ${phrase}`;
    added++;
  }

  const sentences = sourceSentences(sourceText);
  let sentenceIndex = 0;
  while (countWords(result) < spec.min && sentenceIndex < sentences.length) {
    const candidate = `${result} ${sentences[sentenceIndex++]}`;
    if (countWords(candidate) <= spec.max) result = candidate;
  }

  // Only trim as a last resort, and prefer a comma boundary over a mid-clause cut.
  if (countWords(result) > spec.max) {
    const words = result.split(/\s+/).slice(0, spec.max);
    result = words.join(' ');
    const lastComma = result.lastIndexOf(',');
    if (lastComma > 0 && countWords(result.slice(0, lastComma)) >= spec.min) {
      result = result.slice(0, lastComma);
    }
  }

  result = result.replace(/[,;:]+$/, '');
  if (!/[.!?]$/.test(result)) result += '.';
  return result;
}

/**
 * Deterministic source-only copy. Used when the text model cannot hit all five
 * A2 word-count bands, so the live post still meets the spec without invention.
 */
function buildSourceCopy(topic, sourceText, formula) {
  const sentences = sourceSentences(sourceText);
  const first = sentences[0] || String(topic.title || 'this event');
  const second = sentences[1] || first;

  const firstForImpact = trimUnitToFit(first, { min: 12, max: 17 });
  const impactDraft = countWords(firstForImpact) >= 12
    ? `Why it matters: ${firstForImpact}`
    : `${second} ${FRAMING_PHRASES[3]}`;

  const drafts = [
    buildHook(formula, topic, sourceText),
    first,
    `${second} ${FRAMING_PHRASES[1]}`,
    impactDraft,
    CLOSE_TEXT,
  ];

  const slides = drafts.map((body, i) => {
    const fitted = fitToRange(body, SLIDE_SPECS[i], sourceText, i);
    return {
      slideIndex: i,
      label: SLIDE_SPECS[i].purpose,
      heading: '',
      body: fitted,
      role: SLIDE_SPECS[i].role,
      words: countWords(fitted),
    };
  });

  const targetProblems = [];
  slides.forEach((slide, i) => {
    const spec = SLIDE_SPECS[i];
    if (slide.words < spec.min || slide.words > spec.max) {
      targetProblems.push(`slide ${i + 1} has ${slide.words} words (need ${spec.min}-${spec.max})`);
    }
  });
  if (targetProblems.length) {
    throw new Error(`Manual review required: source template missed A2 targets (${targetProblems.join('; ')})`);
  }

  const numbers = checkNumbers(slides.map((s) => s.body), sourceText);
  if (!numbers.ok) {
    throw new Error(`Manual review required: source copy has unverified numbers (${numbers.violations.join(', ')})`);
  }

  const phrase = eventPhrase(topic.title);
  const captionLead = capitalizeFirst(fitToRange(
    `A short history of ${phrase}, told from the source`,
    { min: 8, max: 14 },
    sourceText,
    0
  ));
  const detailSource = countWords(first) >= 15 ? first : `${first} ${second}`;
  const captionDetail = capitalizeFirst(fitToRange(
    detailSource,
    { min: 15, max: 30 },
    sourceText,
    2
  ));

  return {
    slides,
    captionLead,
    captionDetail,
    hookFormula: formula.id,
    sourceText,
    model: 'source-template',
    needsManualReview: false,
    warnings: ['Used source-derived template to meet A2 word-count targets'],
  };
}

/**
 * Build verified 5-slide copy from a topic's summary (or Wikipedia extract).
 * Cloudflare text output is used only if it satisfies every A2 band and the
 * number check; otherwise the source-derived template is used.
 */
async function generateCopy(topic, config = {}, { lastHookFormula = null } = {}) {
  const sourceText = String(topic.extract || topic.summary || '').trim();
  if (!sourceText) throw new Error('Manual review required: topic has no summary/extract');

  const formula = chooseHookFormula(sourceText, lastHookFormula);
  if (textQuotaExhausted) {
    logger.info(`Cloudflare text quota already exhausted in this process; using source-derived template for topic #${topic.id}.`);
    return buildSourceCopy(topic, sourceText, formula);
  }

  const models = Array.isArray(config.textModels) && config.textModels.length
    ? config.textModels
    : DEFAULT_TEXT_MODELS;
  let lastError;

  for (let attempt = 1; attempt <= 2; attempt++) {
    const promptText = buildPromptText(topic, sourceText, formula, attempt, lastError?.message);
    for (const model of models) {
      try {
        const { content, model: usedModel } = await callCloudflareText(config, promptText, model);
        const payload = validatePayload(parseCopyResponse(content));
        const numbers = checkNumbers(payload.slides, sourceText);
        if (!numbers.ok) {
          throw new Error(`Numbers not found in source: ${numbers.violations.join(', ')}`);
        }

        logger.info(
          `Copy for topic #${topic.id} generated with ${usedModel} ` +
          `(hook=${formula.id}, words=${payload.words.join('/')}).`
        );
        return {
          slides: payload.slides.map((body, i) => ({
            slideIndex: i,
            label: SLIDE_SPECS[i].purpose,
            heading: '',
            body,
            role: SLIDE_SPECS[i].role,
            words: payload.words[i],
          })),
          captionLead: capitalizeFirst(payload.captionLead),
          captionDetail: capitalizeFirst(payload.captionDetail),
          hookFormula: formula.id,
          sourceText,
          model: usedModel,
        };
      } catch (err) {
        lastError = err;
        if (/daily free allocation|used up your|upgrade to .*paid|HTTP 429/i.test(err.message)) {
          textQuotaExhausted = true;
        }
        logger.warn(`Copy attempt ${attempt} with ${model} failed: ${err.message}`);
      }
    }
    if (attempt === 1) logger.warn('Regenerating copy once with stricter instructions...');
  }

  logger.warn(
    `Text model did not produce target-length verified copy for topic #${topic.id}; ` +
    `using source-derived template (${lastError?.message || 'unknown error'})`
  );
  return buildSourceCopy(topic, sourceText, formula);
}

module.exports = {
  DEFAULT_TEXT_MODELS,
  HOOK_FORMULAS,
  SLIDE_SPECS,
  countWords,
  extractDigitNumbers,
  checkNumbers,
  chooseHookFormula,
  buildHook,
  buildSourceCopy,
  buildFallbackCopy: buildSourceCopy,
  generateCopy,
};
