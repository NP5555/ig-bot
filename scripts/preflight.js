const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { loadConfig } = require('../src/config');
const { readState } = require('../src/state');
const { loadTopicsFile } = require('../src/topics');
const { resolveApiBase } = require('../src/instagram');
const { enrichTopicWithGemini } = require('../src/gemini');
const logger = require('../src/logger');

const ROOT_DIR = path.resolve(__dirname, '..');

async function main() {
  const online = process.argv.includes('--online');
  let hasErrors = false;

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  console.log(`Node.js: v${process.versions.node} (${nodeMajor >= 20 ? 'OK' : 'FAIL: need >=20'})`);
  if (nodeMajor < 20) hasErrors = true;

  let config;
  try {
    config = loadConfig();
    console.log('Required .env vars: OK');
  } catch (err) {
    console.error(`Required .env vars: FAIL (${err.message})`);
    hasErrors = true;
    config = loadConfig({ required: [] });
  }

  const optionalStatus = {
    BOT_MODE: config.botMode,
    FB_APP_ID: Boolean(config.fbAppId),
    FB_APP_SECRET: Boolean(config.fbAppSecret),
    GEMINI_API_KEY: Boolean(config.geminiApiKey),
    HF_TOKEN: Boolean(config.hfToken),
    TELEGRAM_BOT_TOKEN: Boolean(config.telegramBotToken),
    TELEGRAM_CHAT_ID: Boolean(config.telegramChatId),
  };
  console.log('Optional config:', JSON.stringify(optionalStatus));

  const state = readState();
  const tokenAgeDays = state.igTokenUpdatedAt
    ? ((Date.now() - new Date(state.igTokenUpdatedAt).getTime()) / 86400000).toFixed(1)
    : 'untracked';
  console.log(`State: lastPostDate=${state.lastPostDate || 'none'}, igTokenInState=${Boolean(state.igToken)}, tokenAgeDays=${tokenAgeDays}, apiBase=${resolveApiBase(config)}`);

  const topicsData = loadTopicsFile();
  const postedCount = topicsData.topics.filter((t) => t.posted).length;
  const approvedReady = topicsData.topics.filter((t) => t.approved && !t.posted).length;
  console.log(`Topics: total=${topicsData.topics.length}, posted=${postedCount}, approved_ready=${approvedReady}`);
  if (config.botMode === 'topics' && approvedReady === 0) {
    console.warn('WARN: BOT_MODE=topics but 0 unposted approved topics in topics.json (run scripts/approve-topics.js).');
  }

  for (const dir of ['data', 'logs', 'output']) {
    const dirPath = path.join(ROOT_DIR, dir);
    fs.mkdirSync(dirPath, { recursive: true });
    fs.accessSync(dirPath, fs.constants.W_OK);
  }
  console.log('Writable directories (data/, logs/, output/): OK');

  try {
    const fonts = execSync('fc-list : family | grep -i -E "nastaliq|noto sans|dejavu" | head -n 5', { encoding: 'utf8' }).trim();
    console.log('Fonts detected:', fonts ? fonts.split('\n').join(' | ') : 'NONE');
  } catch {
    console.warn('WARN: Could not query fc-list (install fontconfig / fonts-noto-core for quotes mode).');
  }

  if (online) {
    console.log('\nRunning online API checks...');
    try {
      const apiBase = resolveApiBase(config);
      const igRes = await fetch(
        `${apiBase}/v21.0/${config.igUserId}?fields=id,username,media_count&access_token=${encodeURIComponent(config.igAccessToken)}`,
        { signal: AbortSignal.timeout(15000) }
      );
      const igJson = await igRes.json();
      if (!igRes.ok || igJson.error) throw new Error(JSON.stringify(igJson.error || igJson));
      console.log(`Instagram API (${apiBase}): OK (@${igJson.username}, media_count=${igJson.media_count})`);
    } catch (err) {
      console.error(`Instagram API: FAIL (${err.message})`);
      hasErrors = true;
    }

    if (config.geminiApiKey) {
      try {
        const sample = { id: 0, title: 'Preflight Check', category: 'World History', summary: 'In 1453 Constantinople became the Ottoman capital. It later became known as Istanbul.' };
        await enrichTopicWithGemini(sample, config);
        console.log('Gemini API: OK');
      } catch (err) {
        console.error(`Gemini API: FAIL (${err.message})`);
        hasErrors = true;
      }
    }
  }

  if (hasErrors) {
    logger.error('Preflight checks reported failures.');
    process.exit(1);
  }
  console.log('\nPreflight check PASSED.');
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
