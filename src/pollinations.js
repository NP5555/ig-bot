const { normalizeToInstagramJpeg } = require('./cloudflare');
const { retry } = require('./retry');
const logger = require('./logger');

// Keyless public image fallback. The classic endpoint allows one anonymous
// request per IP every ~45 seconds and answers 402 with a Retry-After header.
// That response can contain an image card, so never log the raw body.
const POLLINATIONS_BASE = 'https://image.pollinations.ai/prompt';
const TIMEOUT_MS = 90000;
const DEFAULT_RETRY_AFTER_MS = 45000;
const MAX_RETRY_AFTER_MS = 120000;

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

function parseRetryAfter(headers) {
  const raw = headers.get('retry-after');
  if (!raw) return DEFAULT_RETRY_AFTER_MS;

  const seconds = Number(raw);
  if (Number.isFinite(seconds)) {
    return Math.max(0, Math.ceil(seconds * 1000));
  }

  const dateMs = Date.parse(raw);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }

  return DEFAULT_RETRY_AFTER_MS;
}

async function requestImage(prompt, seed) {
  const url = buildUrl(prompt, seed);
  const response = await fetch(url, {
    headers: { Accept: 'image/jpeg' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const contentType = response.headers.get('content-type') || '';
  const imageErrorBody = contentType.startsWith('image/');
  const rateLimitedStatus = response.status === 402 || response.status === 429 || response.status === 503;

  // 402/429 are pacing responses; 503 can be a busy image card. Both carry an
  // image body in the classic endpoint, so do not read or log that body.
  if (rateLimitedStatus && (imageErrorBody || response.status !== 503)) {
    const waitMs = parseRetryAfter(response.headers);
    const reason = response.status === 503 ? 'busy' : 'rate limit';
    const err = new Error(
      `Pollinations ${reason} (HTTP ${response.status}); retry after ${Math.ceil(waitMs / 1000)}s`
    );
    err.status = response.status;
    err.retryAfterMs = waitMs;
    err.retryable = waitMs <= MAX_RETRY_AFTER_MS;
    throw err;
  }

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
      tries: 6,
      delayMs: DEFAULT_RETRY_AFTER_MS,
      backoff: 1,
      respectRetryAfter: true,
      shouldRetry: (err) => err.retryable !== false,
      onRetry: (err, attempt, waitMs) => {
        logger.warn(
          `Pollinations attempt ${attempt}/6 failed (${err.message}); waiting ` +
          `${Math.ceil(waitMs / 1000)}s for the next free slot`
        );
      },
    }
  );
}

module.exports = {
  POLLINATIONS_BASE,
  DEFAULT_RETRY_AFTER_MS,
  buildUrl,
  parseRetryAfter,
  generateImage,
};
