const dns = require('dns');
const net = require('net');
const path = require('path');
const dotenv = require('dotenv');
const { readState } = require('./state');

// Avoid multi-minute IPv6 Happy Eyeballs stalls on VPS/Linux networks without IPv6 routing
dns.setDefaultResultOrder('ipv4first');
if (typeof net.setDefaultAutoSelectFamily === 'function') {
  net.setDefaultAutoSelectFamily(false);
}

const ROOT_DIR = path.resolve(__dirname, '..');

const ALL_REQUIRED_VARS = [
  'CF_ACCOUNT_ID',
  'CF_API_TOKEN',
  'CLOUDINARY_CLOUD_NAME',
  'CLOUDINARY_API_KEY',
  'CLOUDINARY_API_SECRET',
  'IG_USER_ID',
  'IG_ACCESS_TOKEN',
];

function loadConfig({ required = ALL_REQUIRED_VARS } = {}) {
  dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });

  const state = readState();
  const igAccessToken = state.igToken || process.env.IG_ACCESS_TOKEN || '';

  const values = {
    botMode: (process.env.BOT_MODE || 'themes').toLowerCase(),
    cfAccountId: process.env.CF_ACCOUNT_ID || '',
    cfApiToken: process.env.CF_API_TOKEN || '',
    hfToken: process.env.HF_TOKEN || '',
    cloudinaryCloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
    cloudinaryApiKey: process.env.CLOUDINARY_API_KEY || '',
    cloudinaryApiSecret: process.env.CLOUDINARY_API_SECRET || '',
    igUserId: process.env.IG_USER_ID || '',
    igAccessToken,
    igApiBase: process.env.IG_API_BASE || '',
    fbAppId: process.env.FB_APP_ID || '',
    fbAppSecret: process.env.FB_APP_SECRET || '',
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
    telegramChatId: process.env.TELEGRAM_CHAT_ID || '',
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || '',
    textModels: (process.env.CF_TEXT_MODELS || '')
      .split(',').map((m) => m.trim()).filter(Boolean),
    seriesName: process.env.SERIES_NAME || 'Untold History',
    pageName: process.env.PAGE_NAME || '@khwabgallery.pk',
    captionAiNote: process.env.CAPTION_AI_NOTE !== undefined
      ? process.env.CAPTION_AI_NOTE
      : 'Illustrated with AI.',
    trendsContactEmail: process.env.CONTACT_EMAIL || 'ig-bot@khwabgallery.pk',
    topicsPerDay: Math.max(1, Math.min(5, parseInt(process.env.TOPICS_PER_DAY, 10) || 2)),
    postFormat: (process.env.POST_FORMAT || 'carousel').toLowerCase(),
    reelMusicPath: process.env.REEL_MUSIC_PATH || '',
    reelMusicCredit: process.env.REEL_MUSIC_CREDIT || '',
    reelShareToFeed: String(process.env.REEL_SHARE_TO_FEED || 'true').toLowerCase() !== 'false',
    reelDurationSec: Math.max(15, Math.min(60, parseInt(process.env.REEL_DURATION_SEC, 10) || 30)),
    reelFps: Math.max(24, Math.min(30, parseInt(process.env.REEL_FPS, 10) || 30)),
    tz: process.env.TZ || 'Asia/Karachi',
  };

  const envLookup = {
    CF_ACCOUNT_ID: values.cfAccountId,
    CF_API_TOKEN: values.cfApiToken,
    CLOUDINARY_CLOUD_NAME: values.cloudinaryCloudName,
    CLOUDINARY_API_KEY: values.cloudinaryApiKey,
    CLOUDINARY_API_SECRET: values.cloudinaryApiSecret,
    IG_USER_ID: values.igUserId,
    IG_ACCESS_TOKEN: values.igAccessToken,
  };

  const missing = required.filter((key) => !String(envLookup[key] || '').trim());
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}. ` +
      `Check your .env file (see .env.example).`
    );
  }

  return values;
}

module.exports = {
  ALL_REQUIRED_VARS,
  loadConfig,
};
