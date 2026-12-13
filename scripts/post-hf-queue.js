const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../src/config');
const logger = require('../src/logger');
const { readState, updateState } = require('../src/state');
const { uploadVideo, uploadImage } = require('../src/storage');
const { publishReel, refreshTokenIfDue } = require('../src/instagram');
const { markTopicPosted, loadTopicsFile } = require('../src/topics');

// Posts pre-rendered HyperFrames reels from hf-queue/ (produced on the main
// machine by scripts/render-hf-reels.js). Each .mp4 has a .json manifest with
// the topic id and the final caption.

const QUEUE_DIR = path.resolve(__dirname, '..', 'hf-queue');
const POSTED_DIR = path.join(QUEUE_DIR, 'posted');

function getArgValue(flag) {
  const prefix = `${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

function moveToPosted(files) {
  fs.mkdirSync(POSTED_DIR, { recursive: true });
  for (const file of files) {
    try { fs.renameSync(file, path.join(POSTED_DIR, path.basename(file))); } catch (_) { /* ignore */ }
  }
}

async function main() {
  const config = loadConfig();
  const today = logger.getKarachiDateString(new Date(), config.tz);
  const state = readState();
  const alreadyToday = state.lastTopicPostDate === today ? (state.topicPostCountToday || 1) : 0;
  const requested = parseInt(getArgValue('--count'), 10) || config.topicsPerDay;
  const remaining = Math.max(0, requested - alreadyToday);

  if (!remaining) {
    logger.info(`Already posted ${alreadyToday}/${requested} topic(s) for ${today}; nothing to do.`);
    return;
  }

  fs.mkdirSync(QUEUE_DIR, { recursive: true });
  const manifests = fs.readdirSync(QUEUE_DIR).filter((f) => f.endsWith('.json')).sort();
  if (!manifests.length) {
    logger.warn('hf-queue is empty: render reels on the main machine and push them (npm run hf:render -- --push).');
    return;
  }

  try {
    await refreshTokenIfDue(config);
  } catch (refreshErr) {
    logger.error(`Instagram token refresh failed: ${refreshErr.message}`);
    throw refreshErr;
  }

  let posted = 0;
  for (const manifestName of manifests) {
    if (posted >= remaining) break;
    const manifestPath = path.join(QUEUE_DIR, manifestName);
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (err) {
      logger.warn(`Bad manifest ${manifestName}: ${err.message}`);
      continue;
    }

    const videoName = path.basename(manifest.videoPath || manifestName.replace(/\.json$/, '.mp4'));
    const videoPath = path.join(QUEUE_DIR, videoName);
    if (!fs.existsSync(videoPath)) {
      logger.warn(`Video missing for ${manifestName}; skipping.`);
      continue;
    }

    const topic = loadTopicsFile().topics.find((t) => Number(t.id) === Number(manifest.topicId));
    if (!topic) {
      logger.warn(`Topic #${manifest.topicId} not found; skipping ${manifestName}.`);
      moveToPosted([videoPath, manifestPath, ...(coverPath && fs.existsSync(coverPath) ? [coverPath] : [])]);
      continue;
    }
    if (topic.posted) {
      logger.warn(`Topic #${manifest.topicId} already posted on ${topic.postedDate}; skipping ${manifestName}.`);
      moveToPosted([videoPath, manifestPath, ...(coverPath && fs.existsSync(coverPath) ? [coverPath] : [])]);
      continue;
    }

    try {
      logger.info(`Posting HyperFrames reel topic #${manifest.topicId} ("${manifest.title}")...`);
      const videoUrl = await uploadVideo(videoPath, config, {
        publicId: `${today}-topic-${manifest.topicId}-hf`,
      });
      let coverUrl;
      const coverPath = manifest.coverPath ? path.join(QUEUE_DIR, path.basename(manifest.coverPath)) : null;
      if (coverPath && fs.existsSync(coverPath)) {
        coverUrl = await uploadImage(fs.readFileSync(coverPath), config, {
          publicId: `${today}-topic-${manifest.topicId}-cover`,
        });
      }
      const mediaId = await publishReel(videoUrl, manifest.caption || '', config, {
        shareToFeed: config.reelShareToFeed !== false,
        coverUrl,
      });
      markTopicPosted(manifest.topicId, today, mediaId);
      updateState((s) => ({
        ...s,
        lastTopicPostDate: today,
        lastPostDate: today,
        lastMediaId: mediaId,
        topicPostCountToday: alreadyToday + posted + 1,
      }));
      logger.info(`Posted topic #${manifest.topicId} reel! Media ID: ${mediaId}`);
      moveToPosted([videoPath, manifestPath, ...(coverPath && fs.existsSync(coverPath) ? [coverPath] : [])]);
      posted++;
    } catch (err) {
      logger.error(`Failed to post ${manifestName}: ${err.message}`);
      if (err.rateLimited || /application request limit reached|\bcode 4\b/i.test(err.message || '')) {
        logger.warn('Instagram rate limit detected; stopping to avoid duplicate publishes.');
        break;
      }
    }
  }

  logger.info(`HF queue run complete: ${posted} reel(s) posted for ${today}.`);
}

main().catch((err) => {
  logger.error(err.stack || err.message);
  process.exit(1);
});
