const logger = require('./logger');
const cloudflare = require('./cloudflare');
const huggingface = require('./huggingface');
const pollinations = require('./pollinations');

// Cloudflare Workers AI quotas are per account/day. Once an image request is
// rejected for quota exhaustion, skip the remaining retries in this process.
let cloudflareImageQuotaExhausted = false;

function isCloudflareQuotaError(err) {
  return /daily free allocation|used up your|upgrade to .*paid|HTTP 429/i.test(String(err?.message || ''));
}

async function generateSlideWithFallback(prompt, config, { steps, seed }) {
  let cfErr;

  if (cloudflareImageQuotaExhausted) {
    logger.info('Cloudflare image quota already exhausted in this process; using Pollinations fallback.');
  } else {
    try {
      return await cloudflare.generateImage(prompt, config, {
        steps,
        seed,
        validateQuality: true,
        qualityRetries: 2,
      });
    } catch (err) {
      cfErr = err;
      if (isCloudflareQuotaError(err)) cloudflareImageQuotaExhausted = true;
      logger.warn(`Cloudflare failed (${err.message}); attempting Pollinations fallback...`);
    }
  }

  try {
    return await pollinations.generateImage(prompt, config, { seed });
  } catch (pollinationsErr) {
    logger.warn(`Pollinations failed (${pollinationsErr.message}); attempting Hugging Face fallback...`);
    try {
      return await huggingface.generateImage(prompt, config);
    } catch (hfErr) {
      const failures = [];
      if (cfErr) failures.push(`Cloudflare (${cfErr.message})`);
      failures.push(`Pollinations (${pollinationsErr.message})`);
      failures.push(`Hugging Face (${hfErr.message})`);
      throw new Error(`${failures.join(', ')} all failed`);
    }
  }
}

module.exports = {
  generateSlideWithFallback,
};
