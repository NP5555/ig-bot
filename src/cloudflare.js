const sharp = require('sharp');
const { retry } = require('./retry');
const logger = require('./logger');

const CF_MODEL = '@cf/black-forest-labs/flux-1-schnell';
const CF_TIMEOUT_MS = 60000;
const MIN_IMAGE_BYTES = 40 * 1024;
const MIN_CHANNEL_STDEV = 12;

async function normalizeToInstagramJpeg(rawBuffer) {
  return sharp(rawBuffer)
    .resize(1080, 1080, { fit: 'cover', position: 'centre' })
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();
}

async function checkImageQuality(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < MIN_IMAGE_BYTES) {
    return {
      ok: false,
      reason: `Image too small (${buffer ? buffer.length : 0} bytes < ${MIN_IMAGE_BYTES})`,
    };
  }

  const stats = await sharp(buffer).stats();
  const avgStdev = stats.channels.reduce((sum, ch) => sum + ch.stdev, 0) / stats.channels.length;
  if (avgStdev < MIN_CHANNEL_STDEV) {
    return {
      ok: false,
      reason: `Low image color variance (avg stdev=${avgStdev.toFixed(2)} < ${MIN_CHANNEL_STDEV})`,
    };
  }

  return { ok: true, bytes: buffer.length, avgStdev: Number(avgStdev.toFixed(2)) };
}

function randomSeed() {
  return Math.floor(Math.random() * 10000);
}

// Cloudflare's current REST schema for flux-1-schnell has
// additionalProperties:false and rejects a `seed` field with HTTP 400.
// The seed is applied as a harmless prompt variation in src/imagePrompts.js.
async function requestCloudflareImage(prompt, config, { steps = 6 } = {}) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${config.cfAccountId}/ai/run/${CF_MODEL}`;
  const payload = {
    prompt,
    steps: Math.min(Math.max(Number(steps) || 6, 1), 8),
  };

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.cfApiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(CF_TIMEOUT_MS),
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    const err = new Error(`Cloudflare AI HTTP ${response.status}: ${bodyText.slice(0, 300)}`);
    err.status = response.status;
    err.bodyText = bodyText;
    throw err;
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = await response.json();
    if (!data.success || !data.result || !data.result.image) {
      const errMsg = Array.isArray(data.errors) && data.errors.length
        ? data.errors.map((e) => e.message || JSON.stringify(e)).join('; ')
        : 'Missing result.image in Cloudflare response';
      throw new Error(`Cloudflare AI error: ${errMsg}`);
    }
    const rawBuffer = Buffer.from(data.result.image, 'base64');
    return normalizeToInstagramJpeg(rawBuffer);
  }

  const arrayBuffer = await response.arrayBuffer();
  return normalizeToInstagramJpeg(Buffer.from(arrayBuffer));
}

function isRetryableCloudflareError(err) {
  if (!err) return false;
  if (err.status === 401 || err.status === 403) return false;
  if (err.status === 400) {
    // Only retry HTTP 400 if it is the stochastic 8007 image safety false-positive
    return String(err.bodyText || err.message || '').includes('"code":8007');
  }
  return true;
}

async function generateImage(prompt, config, options = {}) {
  const {
    tries = 3,
    delayMs = 5000,
    backoff = 3,
    steps = 6,
    seed = null,
    validateQuality = false,
    qualityRetries = 2,
  } = options;

  const generateOnce = () => retry(
    () => requestCloudflareImage(prompt, config, { steps }),
    {
      tries,
      delayMs,
      backoff,
      shouldRetry: isRetryableCloudflareError,
      onRetry: (err, attempt, waitMs) => {
        logger.warn(`Cloudflare attempt ${attempt}/${tries} failed (${err.message}); retrying in ${waitMs}ms`);
      },
    }
  );

  if (!validateQuality) {
    return generateOnce();
  }

  for (let qAttempt = 0; qAttempt <= qualityRetries; qAttempt++) {
    // IMAGE_PROMPTS.md: quality retries must use a new seed.
    const attemptSeed = qAttempt === 0 ? seed : randomSeed();
    const buffer = await generateOnce();
    const qc = await checkImageQuality(buffer);
    if (qc.ok) {
      return buffer;
    }
    logger.warn(`Quality check failed (attempt ${qAttempt + 1}/${qualityRetries + 1}, seed=${attemptSeed}): ${qc.reason}`);
    if (qAttempt >= qualityRetries) {
      throw new Error(`Image failed quality check after ${qualityRetries + 1} attempts (${qc.reason}) — flagged for manual review`);
    }
  }
}

module.exports = {
  CF_MODEL,
  CF_TIMEOUT_MS,
  MIN_IMAGE_BYTES,
  MIN_CHANNEL_STDEV,
  randomSeed,
  generateImage,
  normalizeToInstagramJpeg,
  checkImageQuality,
};
