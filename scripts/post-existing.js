const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../src/config');
const logger = require('../src/logger');
const { readState, updateState } = require('../src/state');
const { uploadImage } = require('../src/storage');
const { publishCarousel, refreshTokenIfDue } = require('../src/instagram');
const { loadTopicsFile, markTopicPosted, buildTopicCaption } = require('../src/topics');
const { enrichTopicWithGemini } = require('../src/gemini');

const OUTPUT_DIR = path.resolve(__dirname, '..', 'output');

function getArgValue(flag) {
  const prefix = `${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

function findSlides(topicId) {
  const re = new RegExp(`-topic-${topicId}-slide-(\\d+)\\.jpg$`);
  const matches = fs.readdirSync(OUTPUT_DIR)
    .map((file) => {
      const m = file.match(re);
      return m ? { file, date: file.slice(0, 10), slide: Number(m[1]) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => (a.date === b.date ? a.slide - b.slide : b.date.localeCompare(a.date)));

  const latestDate = matches.length ? matches[0].date : null;
  const slides = matches.filter((s) => s.date === latestDate).sort((a, b) => a.slide - b.slide);

  if (!slides.length) throw new Error(`No generated slides found for topic #${topicId}`);
  for (let i = 0; i < slides.length; i++) {
    if (slides[i].slide !== i + 1) {
      throw new Error(`Missing slide ${i + 1} for topic #${topicId} (${latestDate})`);
    }
  }
  return { date: latestDate, paths: slides.map((s) => path.join(OUTPUT_DIR, s.file)) };
}

async function postExistingTopic({ config, today, topicId, isDryRun, recentCategories }) {
  const topic = loadTopicsFile().topics.find((t) => Number(t.id) === Number(topicId));
  if (!topic) throw new Error(`Topic #${topicId} not found in topics.json`);
  if (topic.posted && !isDryRun) {
    logger.warn(`Topic #${topicId} ("${topic.title}") is already marked posted; skipping.`);
    return null;
  }

  const { date, paths } = findSlides(topicId);
  logger.info(`Topic #${topicId} ("${topic.title}"): using ${paths.length} existing slides from ${date}`);

  let enriched = null;
  if (config.geminiApiKey) {
    try {
      enriched = await enrichTopicWithGemini(topic, config);
    } catch (gemErr) {
      logger.warn(`Gemini enrichment failed (${gemErr.message}); using plain caption.`);
    }
  }
  const caption = buildTopicCaption(topic, enriched);

  if (isDryRun) {
    logger.info(`Dry run only. Would upload ${paths.length} slides and publish carousel for topic #${topicId}.`);
    logger.info(`Caption preview:\n${caption}`);
    return { topicId: Number(topicId), category: topic.category, mediaId: null };
  }

  const urls = [];
  for (let i = 0; i < paths.length; i++) {
    const buf = fs.readFileSync(paths[i]);
    const url = await uploadImage(buf, config, {
      publicId: `existing-${today}-topic-${topicId}-slide-${i + 1}`,
    });
    urls.push(url);
    logger.info(`Uploaded slide ${i + 1}/${paths.length}: ${path.basename(paths[i])}`);
  }

  const mediaId = await publishCarousel(urls, caption, config);
  markTopicPosted(topicId, today);
  logger.info(`Published topic #${topicId} ("${topic.title}") from existing images. Media ID: ${mediaId}`);
  return { topicId: Number(topicId), category: topic.category, mediaId };
}

async function main() {
  const isDryRun = process.argv.includes('--dry-run');
  const config = loadConfig();
  const today = logger.getKarachiDateString(new Date(), config.tz);
  const idsArg = getArgValue('--topic-id');
  const topicIds = idsArg ? idsArg.split(',').map((s) => Number(s.trim())) : [6, 11];

  const state = readState();
  const recentCategories = Array.isArray(state.recentTopicCategories)
    ? [...state.recentTopicCategories]
    : [];

  if (!isDryRun) await refreshTokenIfDue(config);

  let lastMediaId = state.lastMediaId;
  let successCount = 0;
  let categories = [...recentCategories];

  for (const topicId of topicIds) {
    try {
      const result = await postExistingTopic({ config, today, topicId, isDryRun, recentCategories: categories });
      if (!result) continue;
      categories = [...categories, result.category].slice(-10);
      if (result.mediaId) lastMediaId = result.mediaId;
      successCount++;
      if (!isDryRun) {
        updateState((s) => ({
          ...s,
          lastTopicPostDate: today,
          lastPostDate: today,
          lastMediaId,
          topicPostCountToday: (s.topicPostCountToday || 0) + 1,
          recentTopicCategories: categories,
        }));
      }
    } catch (err) {
      logger.error(`Failed to publish topic #${topicId}: ${err.message}`);
    }
  }

  logger.info(`Existing-image publisher complete: ${successCount}/${topicIds.length} topic(s).`);
  if (!isDryRun && successCount === 0) process.exitCode = 1;
}

main().catch((err) => {
  logger.error(`Existing-image publisher failed: ${err.message}`);
  process.exit(1);
});
