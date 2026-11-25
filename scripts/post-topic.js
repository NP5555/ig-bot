const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../src/config');
const logger = require('../src/logger');
const { readState, updateState } = require('../src/state');
const { buildPrompt } = require('../src/imagePrompts');
const cloudflare = require('../src/cloudflare');
const huggingface = require('../src/huggingface');
const { uploadImage } = require('../src/storage');
const { publishCarousel, refreshTokenIfDue } = require('../src/instagram');
const { sendTelegram } = require('../src/notify');
const { enrichTopicWithGemini } = require('../src/gemini');
const {
  pickNextTopic,
  markTopicPosted,
  buildTopicSlides,
  renderHistorySlide,
  buildTopicCaption,
} = require('../src/topics');

const OUTPUT_DIR = path.resolve(__dirname, '..', 'output');

function getArgValue(flag) {
  const prefix = `${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

async function generateSlideWithFallback(prompt, config, { steps }) {
  try {
    return await cloudflare.generateImage(prompt, config, {
      steps,
      validateQuality: true,
      qualityRetries: 2,
    });
  } catch (cfErr) {
    logger.warn(`Cloudflare failed (${cfErr.message}); attempting Hugging Face fallback...`);
    try {
      return await huggingface.generateImage(prompt, config);
    } catch (hfErr) {
      throw new Error(`Both Cloudflare (${cfErr.message}) and Hugging Face (${hfErr.message}) failed`);
    }
  }
}

/**
 * Post a single topic carousel.
 * Returns { topicId, mediaId } on success, or null if skipped.
 */
async function postOneTopic({ config, today, recentCategories, isDryRun, allowUnapproved, force, topicId, postNumber = 1 }) {
  const { topic } = pickNextTopic({
    topicId,
    requireApproved: !allowUnapproved,
    allowPosted: isDryRun || force,
    recentCategories,
  });

  logger.info(
    `[Post ${postNumber}] Selected topic #${topic.id}: "${topic.title}" (category=${topic.category}, dryRun=${isDryRun})`
  );

  let enriched = null;
  if (config.geminiApiKey) {
    try {
      enriched = await enrichTopicWithGemini(topic, config);
    } catch (gemErr) {
      logger.warn(`Gemini enrichment failed (${gemErr.message}); falling back to summary text.`);
    }
  }

  const slides = buildTopicSlides(topic, enriched);
  const images = [];

  for (let i = 0; i < slides.length; i++) {
    const slide = slides[i];
    const { prompt, steps, textPosition, role } = buildPrompt(topic, slide.slideIndex);

    logger.info(`Slide ${i + 1}/${slides.length} (role=${role}, steps=${steps}) prompt: ${prompt}`);
    const bgBuffer = await generateSlideWithFallback(prompt, config, { steps });
    const rendered = await renderHistorySlide(bgBuffer, slide, textPosition);
    images.push(rendered);
  }

  const caption = buildTopicCaption(topic, enriched);

  if (isDryRun) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    const savedPaths = images.map((buf, idx) => {
      const filename = `${today}-topic-${topic.id}-slide-${idx + 1}.jpg`;
      const outPath = path.join(OUTPUT_DIR, filename);
      fs.writeFileSync(outPath, buf);
      return outPath;
    });

    logger.info(`[Post ${postNumber}] Dry run complete for topic #${topic.id}. Saved ${savedPaths.length} slides:`);
    savedPaths.forEach((p, idx) => {
      logger.info(`  [${idx + 1}] ${p} | ${slides[idx].heading || slides[idx].label}: ${slides[idx].body}`);
    });
    logger.info(`Caption preview:\n${caption}`);
    return { topicId: topic.id, mediaId: null, category: topic.category };
  }

  const urls = [];
  for (let i = 0; i < images.length; i++) {
    logger.info(`Uploading slide ${i + 1}/${images.length} to Cloudinary...`);
    const url = await uploadImage(images[i], config, {
      publicId: `${today}-topic-${topic.id}-slide-${i + 1}`,
    });
    urls.push(url);
  }

  const mediaId = await publishCarousel(urls, caption, config);
  markTopicPosted(topic.id, today);

  logger.info(`[Post ${postNumber}] Published topic #${topic.id} ("${topic.title}") carousel! Media ID: ${mediaId}`);
  return { topicId: topic.id, mediaId, category: topic.category };
}

/**
 * Main entry: posts up to TOPICS_PER_DAY topics (default 2).
 * Tracks topicPostCountToday in state to allow multiple posts per day
 * while preventing double-runs of the same cron invocation.
 */
async function runTopicPost({
  isDryRun = process.argv.includes('--dry-run'),
  allowUnapproved = process.argv.includes('--allow-unapproved'),
  force = process.argv.includes('--force'),
  topicId = getArgValue('--topic-id'),
} = {}) {
  const config = loadConfig(
    isDryRun ? { required: ['CF_ACCOUNT_ID', 'CF_API_TOKEN'] } : undefined
  );

  const state = readState();
  const today = logger.getKarachiDateString(new Date(), config.tz);
  let recentCategories = Array.isArray(state.recentTopicCategories)
    ? [...state.recentTopicCategories]
    : [];

  // How many posts already done today?
  const alreadyPostedToday =
    (!isDryRun && state.lastTopicPostDate === today)
      ? (state.topicPostCountToday || 1)
      : 0;

  // If a specific topic is requested, just do that one
  const totalWanted = topicId ? 1 : config.topicsPerDay;
  const remaining = totalWanted - alreadyPostedToday;

  if (!isDryRun && !force && remaining <= 0) {
    logger.info(`Already posted ${alreadyPostedToday}/${totalWanted} topic(s) for ${today}; exiting.`);
    return;
  }

  if (!isDryRun) {
    try {
      await refreshTokenIfDue(config);
    } catch (refreshErr) {
      await sendTelegram(`ig-bot alert (${today}): Instagram token refresh failed: ${refreshErr.message}`, config);
      throw refreshErr;
    }
  }

  const postsToMake = force ? (topicId ? 1 : totalWanted) : remaining;
  let lastMediaId = state.lastMediaId;
  let successCount = 0;

  for (let p = 0; p < postsToMake; p++) {
    const postNumber = alreadyPostedToday + p + 1;
    try {
      const result = await postOneTopic({
        config,
        today,
        recentCategories,
        isDryRun,
        allowUnapproved,
        force,
        topicId: p === 0 ? topicId : null, // only first post uses explicit topicId
        postNumber,
      });

      if (result) {
        recentCategories = [...recentCategories, result.category].slice(-10);
        if (result.mediaId) lastMediaId = result.mediaId;
        successCount++;

        // Update state after each successful post (not just at the end)
        if (!isDryRun) {
          updateState((s) => ({
            ...s,
            lastTopicPostDate: today,
            lastPostDate: today,
            lastMediaId: lastMediaId,
            topicPostCountToday: alreadyPostedToday + successCount,
            recentTopicCategories: recentCategories,
          }));
        }

        // Brief pause between posts to be kind to Instagram API (30s)
        if (p < postsToMake - 1) {
          logger.info(`Waiting 30 seconds before next topic post...`);
          await new Promise((r) => setTimeout(r, 30000));
        }
      }
    } catch (postErr) {
      logger.error(`[Post ${postNumber}] Failed: ${postErr.message}`);
      await sendTelegram(`ig-bot: topic post ${postNumber}/${totalWanted} failed: ${postErr.message}`, config).catch(() => {});
      // Continue to next post if we have more
      if (p < postsToMake - 1) {
        logger.info(`Continuing to next topic despite error...`);
      }
    }
  }

  if (successCount === 0 && postsToMake > 0) {
    throw new Error(`All ${postsToMake} topic post attempt(s) failed for ${today}.`);
  }

  logger.info(`Daily topic run complete: ${successCount}/${postsToMake} topic(s) posted for ${today}.`);
}

if (require.main === module) {
  runTopicPost().catch(async (err) => {
    const shortMsg = err.message || String(err);
    logger.error(err.stack || shortMsg);
    await sendTelegram(`ig-bot topic run failed: ${shortMsg}`).catch(() => {});
    process.exit(1);
  });
}

module.exports = {
  runTopicPost,
};
