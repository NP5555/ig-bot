const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../src/config');
const logger = require('../src/logger');
const { readState, updateState } = require('../src/state');
const { buildPrompt } = require('../src/imagePrompts');
const cloudflare = require('../src/cloudflare');
const huggingface = require('../src/huggingface');
const pollinations = require('../src/pollinations');
const { uploadImage, uploadVideo } = require('../src/storage');
const { publishCarousel, publishReel, refreshTokenIfDue } = require('../src/instagram');
const { sendTelegram } = require('../src/notify');
const { generateCopy } = require('../src/copywriter');
const { buildCaption } = require('../src/captions');
const { pickNextTopic, markTopicPosted } = require('../src/topics');
const { createReelVideo, cleanupReelTemp } = require('../src/reel');

const OUTPUT_DIR = path.resolve(__dirname, '..', 'output');

function getArgValue(flag) {
  const prefix = `${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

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

function flagForManualReview(today, topicId, reason) {
  updateState((s) => ({
    ...s,
    manualReview: [
      ...(Array.isArray(s.manualReview) ? s.manualReview : []),
      { date: today, topicId: topicId || null, reason: String(reason).slice(0, 500) },
    ].slice(-50),
  }));
}

/**
 * Post a single topic as a carousel (default) or Reel.
 * Returns { topicId, mediaId } on success, or null if skipped.
 */
async function postOneTopic({ config, today, recentCategories, isDryRun, textOnly = false, allowUnapproved, force, topicId, postNumber = 1, state, excludeIds = [], format = 'carousel', videoPath = null }) {
  const { topic } = pickNextTopic({
    topicId,
    requireApproved: !allowUnapproved,
    // Never preview or publish a topic that is already marked posted unless
    // the owner explicitly passes --force.
    allowPosted: force,
    recentCategories,
    today,
    excludeIds,
  });

  // Prevent the same topic from being selected again in this run, even if the
  // publish later fails or IG rate-limits after publishing.
  if (!excludeIds.includes(topic.id)) excludeIds.push(topic.id);

  logger.info(
    `[Post ${postNumber}] Selected topic #${topic.id}: "${topic.title}" (category=${topic.category}, format=${format}, dryRun=${isDryRun})`
  );

  const copy = await generateCopy(topic, config, {
    lastHookFormula: state.lastHookFormula || null,
  });
  if (!isDryRun && copy.needsManualReview) {
    flagForManualReview(today, topic.id, copy.warnings?.join('; ') || 'Source-only fallback copy used');
  }
  const captionResult = buildCaption(topic, copy, config, {
    hashtagSetIndex: Number(state.hashtagSetIndex) || 0,
  });
  const caption = captionResult.caption;
  if (captionResult.lint) {
    const problems = captionResult.lint.checks.filter((c) => c.status !== 'PASS');
    if (problems.length) {
      logger.warn(`Caption lint: ${problems.map((c) => `${c.check} ${c.status} (${c.detail})`).join('; ')}`);
    }
  }

  const images = [];
  const captionOverlays = [];
  const isVideo = Boolean(videoPath);
  const isReel = format === 'reel' || isVideo;
  const renderSize = isReel ? { width: 1080, height: 1920 } : { width: 1080, height: 1080 };

  if (!textOnly && !isVideo) {
    for (let i = 0; i < copy.slides.length; i++) {
      const slide = copy.slides[i];
      const aspect = isReel ? '9:16' : '1:1';
      const { prompt, steps, textPosition, role, seed } = buildPrompt(topic, slide.slideIndex, { aspect });

      logger.info(`Slide ${i + 1}/${copy.slides.length} (role=${role}, steps=${steps}, seed=${seed}, aspect=${aspect}, ${renderSize.width}x${renderSize.height}) prompt: ${prompt}`);
      const bgBuffer = await generateSlideWithFallback(prompt, config, { steps, seed });

      if (isReel) {
        const background = await renderReelBackground(bgBuffer, renderSize);
        images.push(background);
        const overlay = await renderReelCaptionOverlay(slide, config, renderSize);
        captionOverlays.push(overlay);
      } else {
        const rendered = await renderSlide(bgBuffer, slide, textPosition, config, renderSize);
        images.push(rendered);
      }
    }
  }

  if (isDryRun) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    let savedCount = 0;
    let reelPath = isVideo ? videoPath : null;
    if (!textOnly && !isVideo) {
      if (isReel) {
        const outPath = path.join(OUTPUT_DIR, `${today}-topic-${topic.id}-reel.mp4`);
        const result = await createReelVideo(images, { outputPath: outPath, durationSec: config.reelDurationSec || 30, config, captions: captionOverlays });
        reelPath = result.outputPath;
        savedCount = images.length;
        // keep tmp dir only if outside output; cleanup temp files
        cleanupReelTemp(result.outputPath === outPath ? { tmpDir: result.tmpDir } : result);
        // but don't delete the output itself (it's in OUTPUT_DIR, not tmpDir)
      } else {
        images.forEach((buf, idx) => {
          const filename = `${today}-topic-${topic.id}-slide-${idx + 1}.jpg`;
          fs.writeFileSync(path.join(OUTPUT_DIR, filename), buf);
          savedCount++;
        });
      }
    }

    logger.info(
      `[Post ${postNumber}] ${textOnly ? 'Text-only preview' : 'Dry run'} complete for topic #${topic.id} (${format}). ` +
      (textOnly ? 'No images generated.' : isVideo ? `Would publish prepared video as Reel: ${reelPath}` : isReel ? `Rendered ${savedCount} slides into Reel: ${reelPath}` : `Saved ${savedCount} slides:`)
    );
    copy.slides.forEach((slide, idx) => {
      logger.info(
        `  [${idx + 1}/${copy.slides.length}] ${slide.label} (${slide.words} words): ${slide.body}`
      );
    });
    logger.info(`Caption (${caption.length} chars):\n${caption}`);
    return {
      topicId: topic.id,
      mediaId: null,
      category: topic.category,
      hookFormula: copy.hookFormula,
      nextHashtagSetIndex: captionResult.nextHashtagSetIndex,
      format,
      reelPath,
    };
  }

  let mediaId;
  if (isVideo) {
    logger.info(`Uploading prepared Reel video (${videoPath}) to Cloudinary...`);
    const videoUrl = await uploadVideo(videoPath, config, {
      publicId: `${today}-topic-${topic.id}-reel-hf`,
    });
    mediaId = await publishReel(videoUrl, caption, config, { shareToFeed: config.reelShareToFeed !== false });
  } else if (isReel) {
    const result = await createReelVideo(images, { durationSec: config.reelDurationSec || 30, config, captions: captionOverlays });
    try {
      logger.info(`Uploading Reel video to Cloudinary...`);
      const videoUrl = await uploadVideo(result.outputPath, config, {
        publicId: `${today}-topic-${topic.id}-reel`,
      });
      mediaId = await publishReel(videoUrl, caption, config, { shareToFeed: config.reelShareToFeed !== false });
    } finally {
      cleanupReelTemp(result);
    }
  } else {
    const urls = [];
    for (let i = 0; i < images.length; i++) {
      logger.info(`Uploading slide ${i + 1}/${images.length} to Cloudinary...`);
      const url = await uploadImage(images[i], config, {
        publicId: `${today}-topic-${topic.id}-slide-${i + 1}`,
      });
      urls.push(url);
    }
    mediaId = await publishCarousel(urls, caption, config);
  }

  markTopicPosted(topic.id, today);

  logger.info(`[Post ${postNumber}] Published topic #${topic.id} ("${topic.title}") ${format}! Media ID: ${mediaId}`);
  return {
    topicId: topic.id,
    mediaId,
    category: topic.category,
    hookFormula: copy.hookFormula,
    nextHashtagSetIndex: captionResult.nextHashtagSetIndex,
    format,
  };
}

/**
 * Main entry: posts up to TOPICS_PER_DAY topics (default 2).
 * Tracks topicPostCountToday in state to allow multiple posts per day
 * while preventing double-runs of the same cron invocation.
 */
async function runTopicPost({
  isDryRun = process.argv.includes('--dry-run'),
  textOnly = process.argv.includes('--text-only'),
  allowUnapproved = process.argv.includes('--allow-unapproved'),
  force = process.argv.includes('--force'),
  topicId = getArgValue('--topic-id'),
  count = getArgValue('--count'),
  videoPath = getArgValue('--video'),
  format: formatArg,
} = {}) {
  if (textOnly && !isDryRun) {
    throw new Error('--text-only can only be used with --dry-run');
  }

  const config = loadConfig(
    isDryRun ? { required: ['CF_ACCOUNT_ID', 'CF_API_TOKEN'] } : undefined
  );

  const format = formatArg
    || (process.argv.includes('--reel') ? 'reel' : null)
    || getArgValue('--format')
    || config.postFormat
    || 'carousel';
  if (!['carousel', 'reel'].includes(format)) {
    throw new Error(`Invalid format "${format}". Use "carousel" or "reel".`);
  }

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

  // A specific topic or an explicit preview count means one/short run.
  const requestedCount = count ? Math.max(1, Math.min(10, parseInt(count, 10) || 1)) : null;
  const totalWanted = topicId || requestedCount ? (requestedCount || 1) : config.topicsPerDay;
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
  let lastHookFormula = state.lastHookFormula || null;
  let hashtagSetIndex = Number(state.hashtagSetIndex) || 0;
  const usedTopicIds = [];

  for (let p = 0; p < postsToMake; p++) {
    const postNumber = alreadyPostedToday + p + 1;
    try {
      const result = await postOneTopic({
        config,
        today,
        recentCategories,
        isDryRun,
        textOnly: isDryRun && textOnly,
        allowUnapproved,
        force,
        topicId: p === 0 ? topicId : null, // only first post uses explicit topicId
        postNumber,
        state: { ...state, lastHookFormula, hashtagSetIndex },
        excludeIds: usedTopicIds,
        format,
        videoPath: p === 0 ? videoPath : null,
      });

      if (result) {
        recentCategories = [...recentCategories, result.category].slice(-10);
        usedTopicIds.push(result.topicId);
        if (result.mediaId) lastMediaId = result.mediaId;
        if (result.hookFormula) lastHookFormula = result.hookFormula;
        if (result.nextHashtagSetIndex !== undefined) hashtagSetIndex = result.nextHashtagSetIndex;
        successCount++;

        // Update state after each successful post (not just at the end)
        if (!isDryRun) {
          updateState((s) => ({
            ...s,
            lastTopicPostDate: today,
            lastPostDate: today,
            lastMediaId,
            topicPostCountToday: alreadyPostedToday + successCount,
            recentTopicCategories: recentCategories,
            lastHookFormula,
            hashtagSetIndex,
          }));
        }

        // Brief pause between posts to be kind to Instagram API (30s)
        if (!isDryRun && p < postsToMake - 1) {
          logger.info(`Waiting 30 seconds before next topic post...`);
          await new Promise((r) => setTimeout(r, 30000));
        }
      }
    } catch (postErr) {
      logger.error(`[Post ${postNumber}] Failed: ${postErr.message}`);
      if (/manual review/i.test(postErr.message)) {
        flagForManualReview(today, topicId || null, postErr.message);
      }
      await sendTelegram(`ig-bot: topic post ${postNumber}/${totalWanted} failed: ${postErr.message}`, config).catch(() => {});

      // Rate limits mean stop; continuing can publish duplicates.
      if (postErr.rateLimited || /application request limit reached|\bcode 4\b/i.test(postErr.message || '')) {
        logger.warn('Instagram rate limit detected; stopping this run to avoid duplicate publishes.');
        break;
      }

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

// A5: shared layout renderer (series name, slide counter, page name).
async function renderSlide(imageBuffer, slide, textPosition, config, size = {}) {
  const { renderHistorySlide } = require('../src/topics');
  return renderHistorySlide(imageBuffer, slide, textPosition, {
    seriesName: config.seriesName,
    pageName: config.pageName,
    slideNumber: slide.slideIndex + 1,
    totalSlides: 5,
    width: size.width || 1080,
    height: size.height || 1080,
  });
}

async function renderReelBackground(imageBuffer, size = {}) {
  const { renderHistoryBackground } = require('../src/topics');
  return renderHistoryBackground(imageBuffer, {
    width: size.width || 1080,
    height: size.height || 1920,
  });
}

async function renderReelCaptionOverlay(slide, config, size = {}) {
  const { renderReelCaptionOverlay: renderOverlay } = require('../src/topics');
  return renderOverlay(slide, {
    seriesName: config.seriesName,
    pageName: config.pageName,
    width: size.width || 1080,
    height: size.height || 1920,
  });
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
