const { normalizeToInstagramJpeg } = require('./cloudflare');
const { retry } = require('./retry');
const logger = require('./logger');

const HF_MODEL = 'black-forest-labs/FLUX.1-schnell';
const HF_ENDPOINT = `https://router.huggingface.co/hf-inference/models/${HF_MODEL}`;

async function requestHuggingFaceImage(prompt, config) {
  if (!config.hfToken) {
    throw new Error('Hugging Face fallback unavailable: HF_TOKEN is not configured');
  }

  const response = await fetch(HF_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.hfToken}`,
      'Content-Type': 'application/json',
      Accept: 'image/jpeg',
    },
    body: JSON.stringify({
      inputs: prompt,
      parameters: {
        num_inference_steps: 4,
      },
    }),
    signal: AbortSignal.timeout(60000),
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    throw new Error(`Hugging Face API HTTP ${response.status}: ${bodyText.slice(0, 300)}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const rawBuffer = Buffer.from(arrayBuffer);
  if (rawBuffer.length === 0) {
    throw new Error('Hugging Face API returned empty response body');
  }

  return normalizeToInstagramJpeg(rawBuffer);
}

async function generateImage(prompt, config, retryOptions = {}) {
  if (!config.hfToken) {
    throw new Error('Hugging Face fallback unavailable: HF_TOKEN is not configured');
  }

  const {
    tries = 2,
    delayMs = 5000,
    backoff = 2,
  } = retryOptions;

  return retry(
    () => requestHuggingFaceImage(prompt, config),
    {
      tries,
      delayMs,
      backoff,
      onRetry: (err, attempt, waitMs) => {
        logger.warn(`Hugging Face attempt ${attempt}/${tries} failed (${err.message}); retrying in ${waitMs}ms`);
      },
    }
  );
}

module.exports = {
  HF_MODEL,
  HF_ENDPOINT,
  generateImage,
};
