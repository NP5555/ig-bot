function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Retry an async function up to `tries` times with configurable delay and backoff.
 * Default: 3 tries, 5s then 15s backoff (delayMs=5000, backoff=3).
 */
async function retry(fn, {
  tries = 3,
  delayMs = 5000,
  backoff = 3,
  shouldRetry,
  onRetry,
  respectRetryAfter = false,
} = {}) {
  let lastError;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      if (attempt >= tries) {
        break;
      }
      if (typeof shouldRetry === 'function' && !shouldRetry(err, attempt)) {
        break;
      }
      const waitMs = respectRetryAfter && Number.isFinite(err?.retryAfterMs)
        ? err.retryAfterMs
        : delayMs * Math.pow(backoff, attempt - 1);
      if (typeof onRetry === 'function') {
        onRetry(err, attempt, waitMs);
      }
      await sleep(waitMs);
    }
  }
  throw lastError;
}

module.exports = {
  retry,
  sleep,
};
