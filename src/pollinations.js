const { normalizeToInstagramJpeg } = require('./cloudflare');
const { retry } = require('./retry');
const logger = require('./logger');

// Keyless public image fallback for days when the Cloudflare free-tier neuron
// allocation is exhausted. Returns the same normalized 1080x1080 JPEG as the
// primary generator so slide rendering is unchanged.
const POLLINATIONS_BASE = 'https://image.pollinations.ai/prompt';
const TIMEOUT_MS = 90000;

function buildUrl(prompt, seed) {
  const safePrompt = String(prompt || '')
    .trim()
    + ', pure illustration without any words, letters, numbers, logos or watermarks';
  const params = new URLSearchParams({
    width: '1080',
    height: '1080',
    nologo: 'true',
  });
  if (Number.isInteger(seed)) params.set('seed', String(seed));
  return `${POLLINATIONS_BASE}/${encodeURIComponent(safePrompt)}?${params.toString()}`;
}

async function requestImage(prompt, seed) {
  const url = buildUrl(prompt, seed);
  const response = await fetch(url, {
    headers: { Accept: 'image/jpeg' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`Pollinations HTTP ${response.status}: ${body.slice(0, 200)}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) throw new Error('Pollinations returned an empty image');
  return normalizeToInstagramJpeg(buffer);
}

async function generateImage(prompt, config = {}, { seed = null } = {}) {
  return retry(
    () => requestImage(prompt, seed),
    {
      tries: 2,
      delayMs: 3000,
      backoff: 2,
      onRetry: (err, attempt, waitMs) => {
        logger.warn(`Pollinations attempt ${attempt}/2 failed (${err.message}); retrying in ${waitMs}ms`);
      },
    }
  );
}

module.exports = {
  POLLINATIONS_BASE,
  buildUrl,
  generateImage,
};
