const { retry, sleep } = require('./retry');
const { readState, updateState } = require('./state');
const logger = require('./logger');

const IG_API_BASE = 'https://graph.instagram.com';
const FB_API_BASE = 'https://graph.facebook.com';
const IG_API_VERSION = 'v21.0';
const TOKEN_REFRESH_MAX_AGE_DAYS = 30;
const POLL_INTERVAL_MS = 5000;
const POLL_MAX_WAIT_MS = 120000;

function resolveApiBase(config = {}) {
  if (config.igApiBase) {
    return config.igApiBase.replace(/\/+$/, '');
  }
  if (String(config.igAccessToken || '').startsWith('EAA')) {
    return FB_API_BASE;
  }
  return IG_API_BASE;
}

const CAPTION_LINES = {
  abstract: [
    'Color, texture, and form in motion. ✨',
    'Modern abstract studies from today’s canvas.',
    'Where light, pigment, and imagination meet. 🎨',
    'Swipe through three contemporary abstract moods.',
  ],
  flowers: [
    'Petals, light, and quiet botanical beauty. 🌸',
    'Fresh blooms captured in soft editorial light.',
    'Nature’s finest geometry in full bloom. 🌿',
    'A calm floral pause for your feed today.',
  ],
  quotes: [
    'A quiet reminder for today.',
    'Words to carry into the rest of your week.',
    'Pause for a moment and reflect.',
    'One calm thought at a time.',
  ],
  nature: [
    'Morning light across quiet landscapes.',
    'Stillness found in nature.',
    'Scenes of calm and open skies.',
    'Nature paints its own quiet rhythm.',
  ],
  truckart: [
    'Pakistani truck art reimagined in an abstract modern tone. ✨',
    'Chamakpatti glow meets contemporary abstract art. 🎨',
    'Vivid folk-art heritage in bold, modern forms.',
    'Electric color and pattern inspired by Pakistani truck art.',
  ],
};

const THEME_HASHTAGS = {
  abstract: ['#AbstractArt', '#ContemporaryArt', '#ModernArt', '#DigitalAbstract', '#FluidArt', '#VisualArt', '#ArtGallery', '#KhwabGallery'],
  flowers: ['#FloralArt', '#BotanicalPhotography', '#FlowerAesthetics', '#MoodyFlorals', '#BloomsDaily', '#MacroFlowers', '#NatureBeauty', '#KhwabGallery'],
  quotes: ['#DailyQuotes', '#UrduQuotes', '#MotivationalQuotes', '#Mindfulness', '#BilingualQuotes', '#DailyInspiration', '#CalmMind'],
  nature: ['#NaturePhotography', '#PakistanNature', '#MountainViews', '#ScenicLandscapes', '#GoldenHour', '#TravelPakistan', '#SereneViews'],
  truckart: ['#PakistaniTruckArt', '#AbstractTruckArt', '#ModernFolkArt', '#Chamakpatti', '#PakistaniArt', '#VibrantAbstract', '#DesiAesthetic', '#KhwabGallery'],
};

function buildCaption(theme, quotes = [], seedIndex = null) {
  const lines = CAPTION_LINES[theme] || ['Daily visual story.'];
  const idx = seedIndex !== null
    ? seedIndex % lines.length
    : Math.floor(Date.now() / 86400000) % lines.length;

  const intro = lines[idx];
  const hashtags = (THEME_HASHTAGS[theme] || THEME_HASHTAGS.nature).join(' ');

  const parts = [intro];

  if (theme === 'quotes' && quotes.length > 0) {
    const first = quotes[0];
    parts.push('');
    parts.push(first.ur);
    parts.push(`"${first.en}"`);
  }

  parts.push('');
  parts.push(hashtags);
  parts.push('');
  parts.push('AI-generated art');

  return parts.join('\n');
}

async function igRequest(endpoint, { method = 'GET', params = {}, apiBase = IG_API_BASE } = {}) {
  const url = new URL(`${apiBase}${endpoint}`);

  let fetchOptions;
  if (method === 'GET') {
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, String(v));
    }
    fetchOptions = { method: 'GET', signal: AbortSignal.timeout(30000) };
  } else {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      body.set(k, String(v));
    }
    fetchOptions = {
      method,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(30000),
    };
  }

  const response = await fetch(url.toString(), fetchOptions);
  const data = await response.json().catch(() => ({}));

  if (!response.ok || data.error) {
    const msg = data.error
      ? `${data.error.message || 'Instagram API error'} (code ${data.error.code || response.status})`
      : `HTTP ${response.status}`;
    throw new Error(`Instagram API failure on ${endpoint}: ${msg}`);
  }

  return data;
}

async function waitForContainerReady(containerId, accessToken, apiBase = IG_API_BASE, { maxWaitMs = POLL_MAX_WAIT_MS } = {}) {
  const maxAttempts = Math.ceil(maxWaitMs / POLL_INTERVAL_MS);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let status;
    try {
      status = await retry(
        () => igRequest(`/${IG_API_VERSION}/${containerId}`, {
          method: 'GET',
          apiBase,
          params: {
            fields: 'status_code,status',
            access_token: accessToken,
          },
        }),
        { tries: 3, delayMs: 2000, backoff: 2 }
      );
    } catch (err) {
      if (attempt >= maxAttempts) throw err;
      logger.warn(`Container ${containerId} poll ${attempt}/${maxAttempts} failed (${err.message}); retrying...`);
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    const code = status.status_code;
    logger.info(`Container ${containerId} status: ${code} (poll ${attempt}/${maxAttempts})`);

    if (code === 'FINISHED') {
      return;
    }
    if (code === 'ERROR' || code === 'EXPIRED') {
      throw new Error(`Instagram container ${containerId} failed with status ${code}${status.status ? ` (${status.status})` : ''}`);
    }

    if (attempt < maxAttempts) {
      await sleep(POLL_INTERVAL_MS);
    }
  }

  throw new Error(`Timed out waiting for Instagram container ${containerId} after ${maxWaitMs / 1000}s`);
}

function isTransientIgError(err) {
  if (!err) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  if (err.status && err.status >= 500) return true;
  return /fetch failed/i.test(err.message || '');
}

function isRateLimitError(err) {
  const msg = String(err?.message || '');
  return /\bcode 4\b/i.test(msg)
    || /application request limit reached/i.test(msg)
    || /rate limit/i.test(msg)
    || /\bHTTP 429\b/i.test(msg);
}

function captionFingerprint(caption) {
  return String(caption || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .toLowerCase();
}

async function findRecentPublishedMedia(caption, config, { withinMinutes = 15 } = {}) {
  const { igUserId, igAccessToken } = config;
  const apiBase = resolveApiBase(config);
  const expected = captionFingerprint(caption);
  if (!expected) return null;

  const result = await igRequestWithRetry(`/${IG_API_VERSION}/${igUserId}/media`, {
    method: 'GET',
    apiBase,
    params: {
      fields: 'id,caption,timestamp,media_type',
      limit: 10,
      access_token: igAccessToken,
    },
  });

  const items = Array.isArray(result.data) ? result.data : [];
  const cutoff = Date.now() - withinMinutes * 60 * 1000;
  for (const item of items) {
    const ts = Date.parse(item.timestamp || '');
    if (!Number.isNaN(ts) && ts < cutoff) continue;
    const got = captionFingerprint(item.caption || '');
    if (got && (got === expected || got.startsWith(expected) || expected.startsWith(got))) {
      return { id: item.id, timestamp: item.timestamp, mediaType: item.media_type };
    }
  }
  return null;
}

async function igRequestWithRetry(endpoint, options) {
  return retry(
    () => igRequest(endpoint, options),
    {
      tries: 3,
      delayMs: 3000,
      backoff: 2,
      shouldRetry: isTransientIgError,
      onRetry: (err, attempt, waitMs) => {
        logger.warn(`Instagram API attempt ${attempt}/3 on ${endpoint} failed (${err.message}); retrying in ${waitMs}ms`);
      },
    }
  );
}

async function publishCarousel(imageUrls, caption, config) {
  if (!Array.isArray(imageUrls) || imageUrls.length < 2) {
    throw new Error('publishCarousel requires at least 2 image URLs');
  }

  const { igUserId, igAccessToken } = config;
  const apiBase = resolveApiBase(config);
  const childIds = [];

  for (let i = 0; i < imageUrls.length; i++) {
    logger.info(`Creating Instagram carousel item ${i + 1}/${imageUrls.length} (${apiBase})...`);
    const child = await igRequestWithRetry(`/${IG_API_VERSION}/${igUserId}/media`, {
      method: 'POST',
      apiBase,
      params: {
        image_url: imageUrls[i],
        is_carousel_item: 'true',
        access_token: igAccessToken,
      },
    });
    if (!child.id) {
      throw new Error(`Missing child container ID for image ${i + 1}`);
    }
    childIds.push(child.id);
  }

  logger.info(`Creating Instagram CAROUSEL container (${childIds.length} children)...`);
  const parent = await igRequestWithRetry(`/${IG_API_VERSION}/${igUserId}/media`, {
    method: 'POST',
    apiBase,
    params: {
      media_type: 'CAROUSEL',
      children: childIds.join(','),
      caption,
      access_token: igAccessToken,
    },
  });

  if (!parent.id) {
    throw new Error('Missing carousel container ID from Instagram API');
  }

  await waitForContainerReady(parent.id, igAccessToken, apiBase);

  logger.info(`Publishing Instagram carousel container ${parent.id}...`);
  let published;
  try {
    published = await igRequest(`/${IG_API_VERSION}/${igUserId}/media_publish`, {
      method: 'POST',
      apiBase,
      params: {
        creation_id: parent.id,
        access_token: igAccessToken,
      },
    });
  } catch (err) {
    // IG sometimes publishes or rate-limits after publish; never blindly retry.
    logger.warn(`Publish call failed for container ${parent.id}: ${err.message}`);
    try {
      const recovered = await findRecentPublishedMedia(caption, config, { withinMinutes: 20 });
      if (recovered && recovered.id) {
        logger.warn(`Recovered published media ${recovered.id} after publish error; treating as success.`);
        updateState((s) => ({ ...s, lastMediaId: recovered.id }));
        return recovered.id;
      }
    } catch (lookupErr) {
      logger.warn(`Could not confirm publish status after error: ${lookupErr.message}`);
    }
    if (isRateLimitError(err)) {
      err.rateLimited = true;
    }
    err.publishUncertain = true;
    throw err;
  }

  if (!published.id) {
    throw new Error('Instagram media_publish did not return a media ID');
  }

  updateState((s) => ({
    ...s,
    lastMediaId: published.id,
  }));

  return published.id;
}

async function publishReel(videoUrl, caption, config, { coverUrl, shareToFeed = true } = {}) {
  if (!videoUrl) throw new Error('publishReel requires a video URL');

  const { igUserId, igAccessToken } = config;
  const apiBase = resolveApiBase(config);

  const params = {
    media_type: 'REELS',
    video_url: videoUrl,
    caption,
    share_to_feed: shareToFeed ? 'true' : 'false',
    access_token: igAccessToken,
  };
  if (coverUrl) params.cover_url = coverUrl;

  logger.info(`Creating Instagram Reel container (${apiBase})...`);
  const container = await igRequestWithRetry(`/${IG_API_VERSION}/${igUserId}/media`, {
    method: 'POST',
    apiBase,
    params,
  });

  if (!container.id) {
    throw new Error('Missing Reel container ID from Instagram API');
  }

  // Video processing can take longer than images.
  await waitForContainerReady(container.id, igAccessToken, apiBase, { maxWaitMs: 300000 });

  logger.info(`Publishing Instagram Reel container ${container.id}...`);
  let published;
  try {
    published = await igRequest(`/${IG_API_VERSION}/${igUserId}/media_publish`, {
      method: 'POST',
      apiBase,
      params: {
        creation_id: container.id,
        access_token: igAccessToken,
      },
    });
  } catch (err) {
    logger.warn(`Publish call failed for Reel container ${container.id}: ${err.message}`);
    try {
      const recovered = await findRecentPublishedMedia(caption, config, { withinMinutes: 20 });
      if (recovered && recovered.id) {
        logger.warn(`Recovered published media ${recovered.id} after Reel publish error; treating as success.`);
        updateState((s) => ({ ...s, lastMediaId: recovered.id }));
        return recovered.id;
      }
    } catch (lookupErr) {
      logger.warn(`Could not confirm Reel publish status after error: ${lookupErr.message}`);
    }
    if (isRateLimitError(err)) {
      err.rateLimited = true;
    }
    err.publishUncertain = true;
    throw err;
  }

  if (!published.id) {
    throw new Error('Instagram Reel publish did not return a media ID');
  }

  updateState((s) => ({
    ...s,
    lastMediaId: published.id,
  }));

  return published.id;
}

async function refreshToken(config) {
  const currentToken = config.igAccessToken;
  if (!currentToken) {
    throw new Error('Cannot refresh Instagram token: no token available');
  }

  const apiBase = resolveApiBase(config);
  let data;

  if (apiBase === FB_API_BASE) {
    if (!config.fbAppId || !config.fbAppSecret) {
      throw new Error(
        'Facebook Login tokens require FB_APP_ID and FB_APP_SECRET to exchange via fb_exchange_token ' +
        '(not needed if using a never-expiring Page Access Token).'
      );
    }
    data = await igRequest(`/${IG_API_VERSION}/oauth/access_token`, {
      method: 'GET',
      apiBase: FB_API_BASE,
      params: {
        grant_type: 'fb_exchange_token',
        client_id: config.fbAppId,
        client_secret: config.fbAppSecret,
        fb_exchange_token: currentToken,
      },
    });
  } else {
    data = await igRequest('/refresh_access_token', {
      method: 'GET',
      apiBase: IG_API_BASE,
      params: {
        grant_type: 'ig_refresh_token',
        access_token: currentToken,
      },
    });
  }

  if (!data.access_token) {
    throw new Error('Token refresh response missing access_token');
  }

  const nowIso = new Date().toISOString();
  updateState((s) => ({
    ...s,
    igToken: data.access_token,
    igTokenUpdatedAt: nowIso,
  }));

  logger.info(`Instagram access token refreshed and saved to state.json (expires_in=${data.expires_in || 'unknown'}s).`);
  return {
    accessToken: data.access_token,
    expiresIn: data.expires_in,
    updatedAt: nowIso,
  };
}

async function refreshTokenIfDue(config, maxAgeDays = TOKEN_REFRESH_MAX_AGE_DAYS) {
  const apiBase = resolveApiBase(config);
  if (apiBase === FB_API_BASE && (!config.fbAppId || !config.fbAppSecret)) {
    return { refreshed: false, reason: 'facebook_token_no_app_credentials' };
  }

  const state = readState();
  if (!state.igTokenUpdatedAt) {
    // First tracked run using token from .env; record baseline timestamp.
    updateState((s) => ({
      ...s,
      igTokenUpdatedAt: new Date().toISOString(),
    }));
    return { refreshed: false, reason: 'baseline_recorded' };
  }

  const ageMs = Date.now() - new Date(state.igTokenUpdatedAt).getTime();
  const ageDays = ageMs / 86400000;

  if (ageDays < maxAgeDays) {
    return { refreshed: false, ageDays: Number(ageDays.toFixed(1)) };
  }

  logger.info(`Instagram token is ${ageDays.toFixed(1)} days old (>= ${maxAgeDays}); refreshing...`);
  const result = await refreshToken(config);
  config.igAccessToken = result.accessToken;
  return { refreshed: true, ...result };
}

module.exports = {
  IG_API_BASE,
  FB_API_BASE,
  IG_API_VERSION,
  TOKEN_REFRESH_MAX_AGE_DAYS,
  resolveApiBase,
  buildCaption,
  publishCarousel,
  publishReel,
  refreshToken,
  refreshTokenIfDue,
};
