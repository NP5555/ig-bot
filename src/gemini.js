const logger = require('./logger');

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_TIMEOUT_MS = 20000;

// Ordered by observed speed and availability; falls back automatically on 404/429/5xx/timeouts
const DEFAULT_GEMINI_MODELS = [
  { name: 'gemini-3.1-flash-lite', thinkingLevel: null },
  { name: 'gemini-3-flash-preview', thinkingLevel: 'LOW' },
  { name: 'gemini-flash-lite-latest', thinkingLevel: null },
  { name: 'gemini-3.8-flash', thinkingLevel: 'LOW' },
];

async function callGeminiModel(modelSpec, promptText, apiKey) {
  const modelName = typeof modelSpec === 'string' ? modelSpec : modelSpec.name;
  const thinkingLevel = typeof modelSpec === 'string' ? null : modelSpec.thinkingLevel;

  const generationConfig = {
    responseMimeType: 'application/json',
  };
  if (thinkingLevel) {
    generationConfig.thinkingConfig = { thinkingLevel };
  }

  const url = `${GEMINI_API_BASE}/${modelName}:generateContent`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [{ text: promptText }],
        },
      ],
      generationConfig,
    }),
    signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    const err = new Error(`Gemini HTTP ${response.status} (${modelName}): ${bodyText.slice(0, 300)}`);
    err.status = response.status;
    throw err;
  }

  const data = await response.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error(`Gemini (${modelName}) returned empty content`);
  }

  return { parsed: JSON.parse(rawText), modelName };
}

function validateEnrichedPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Gemini output is not an object');
  }
  const hookQuestion = String(payload.hookQuestion || '').trim();
  const facts = Array.isArray(payload.facts)
    ? payload.facts.map((f) => String(f || '').trim()).filter(Boolean)
    : [];
  const caption = String(payload.caption || '').trim();
  const hashtags = Array.isArray(payload.hashtags)
    ? payload.hashtags.map((h) => String(h || '').trim()).filter(Boolean)
    : [];

  if (!hookQuestion || facts.length < 3 || !caption) {
    throw new Error('Gemini JSON missing required fields (hookQuestion, 3 facts, caption)');
  }

  return {
    hookQuestion,
    facts: facts.slice(0, 3),
    caption,
    hashtags,
  };
}

function shouldFallbackGeminiError(err) {
  if (!err) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  if (err.status === 404 || err.status === 429 || (err.status >= 500 && err.status < 600)) {
    return true;
  }
  return /fetch failed/i.test(err.message || '');
}

/**
 * Use Gemini (free tier) to expand a history topic into a punchy Slide 1 hook,
 * 3 short verified slide facts (Slides 2-4), and an engaging Instagram caption.
 * Returns null if GEMINI_API_KEY is not configured.
 */
async function enrichTopicWithGemini(topic, config = {}) {
  const apiKey = config.geminiApiKey || process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return null;
  }

  const promptText = [
    'You are writing concise, historically accurate copy for a 5-slide Instagram educational history carousel (@khwabgallery.pk).',
    '',
    `Topic title: ${topic.title}`,
    `Category: ${topic.category}`,
    `Verified base summary: ${topic.summary}`,
    '',
    'Return ONLY valid JSON with this exact schema:',
    '{',
    '  "hookQuestion": "One intriguing question for Slide 1 (max 14 words, no emojis)",',
    '  "facts": [',
    '    "Fact 1 for Slide 2 (14 to 22 words, clear historical context from the summary/established history)",',
    '    "Fact 2 for Slide 3 (14 to 22 words, key turning point or achievement)",',
    '    "Fact 3 for Slide 4 (14 to 22 words, lasting historical impact or legacy)"',
    '  ],',
    '  "caption": "2 to 3 engaging sentences summarizing the story and inviting followers to swipe.",',
    '  "hashtags": ["#History", "#WorldHistory", "... 5 more relevant hashtags including #KhwabGallery"]',
    '}',
    '',
    'Rules: Stick strictly to well-established historical facts consistent with the summary. Keep slide facts short so they fit cleanly over images.',
  ].join('\n');

  const models = config.geminiModel
    ? [{ name: config.geminiModel, thinkingLevel: null }, ...DEFAULT_GEMINI_MODELS]
    : DEFAULT_GEMINI_MODELS;

  let lastErr;
  for (const modelSpec of models) {
    const modelName = typeof modelSpec === 'string' ? modelSpec : modelSpec.name;
    try {
      const t0 = Date.now();
      const { parsed } = await callGeminiModel(modelSpec, promptText, apiKey);
      const validated = validateEnrichedPayload(parsed);
      logger.info(`Enriched topic #${topic.id} with Gemini (${modelName}) in ${Date.now() - t0}ms.`);
      return validated;
    } catch (err) {
      lastErr = err;
      if (shouldFallbackGeminiError(err)) {
        logger.warn(`Gemini model "${modelName}" failed (${err.message}); trying next model...`);
        continue;
      }
      throw err;
    }
  }

  throw lastErr;
}

module.exports = {
  DEFAULT_GEMINI_MODELS,
  GEMINI_TIMEOUT_MS,
  enrichTopicWithGemini,
};
