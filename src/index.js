const fs = require('fs');
const path = require('path');
const { loadConfig } = require('./config');
const logger = require('./logger');
const { readState, updateState } = require('./state');
const { WEEKLY_SCHEDULE, getThemeForDate } = require('./schedule');
const { pickPrompts, pruneUsedPrompts } = require('./prompts');
const cloudflare = require('./cloudflare');
const huggingface = require('./huggingface');
const { pickQuotes, renderQuoteOnImage } = require('./quotes');
const { uploadImage } = require('./storage');
const { buildCaption, publishCarousel, refreshTokenIfDue } = require('./instagram');
const { sendTelegram } = require('./notify');
const { runTopicPost } = require('../scripts/post-topic');

const OUTPUT_DIR = path.resolve(__dirname, '..', 'output');

function getArgValue(flag) {
  const prefix = `${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

async function generateWithFallback(prompt, config) {
  try {
    return await cloudflare.generateImage(prompt, config);
  } catch (cfErr) {
    logger.warn(`Cloudflare failed after retries (${cfErr.message}); attempting Hugging Face fallback...`);
    try {
      return await huggingface.generateImage(prompt, config);
    } catch (hfErr) {
      throw new Error(`Both Cloudflare (${cfErr.message}) and Hugging Face (${hfErr.message}) failed`);
    }
  }
}

async function run() {
  const isDryRun = process.argv.includes('--dry-run');
  const themeOverride = getArgValue('--theme');
  const modeOverride = getArgValue('--mode');

  const config = loadConfig(
    isDryRun ? { required: ['CF_ACCOUNT_ID', 'CF_API_TOKEN'] } : undefined
  );

  const effectiveMode = themeOverride
    ? 'themes'
    : (modeOverride || config.botMode || 'themes').toLowerCase();

  if (effectiveMode === 'topics') {
    return runTopicPost({
      isDryRun,
      allowUnapproved: process.argv.includes('--allow-unapproved'),
      force: process.argv.includes('--force'),
      topicId: getArgValue('--topic-id'),
    });
  }

  const state = readState();
  const scheduleInfo = getThemeForDate(new Date(), config.tz);
  const today = scheduleInfo.date;
  const theme = themeOverride || scheduleInfo.theme;

  if (!Object.values(WEEKLY_SCHEDULE).includes(theme)) {
    throw new Error(`Invalid theme "${theme}"`);
  }

  logger.info(`Starting ig-bot (date=${today}, weekday=${scheduleInfo.weekday}, theme=${theme}, dryRun=${isDryRun})`);

  if (!isDryRun && state.lastPostDate === today) {
    logger.info(`Post already recorded for ${today}; exiting without posting again.`);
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

  const pickedPrompts = pickPrompts(theme, 3, {
    usedPrompts: state.usedPrompts,
    dateStr: today,
  });

  const quotePick = theme === 'quotes'
    ? pickQuotes(3, state.usedQuoteIds)
    : { quotes: [], nextUsedQuoteIds: state.usedQuoteIds };
  const pickedQuotes = quotePick.quotes;

  const images = [];
  for (let i = 0; i < pickedPrompts.length; i++) {
    const { fullPrompt } = pickedPrompts[i];
    logger.info(`Generating image ${i + 1}/3 for theme "${theme}"...`);
    let buffer = await generateWithFallback(fullPrompt, config);

    if (theme === 'quotes') {
      buffer = await renderQuoteOnImage(buffer, pickedQuotes[i]);
    }
    images.push(buffer);
  }

  const caption = buildCaption(theme, pickedQuotes);

  if (isDryRun) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    const savedPaths = images.map((buf, idx) => {
      const filename = `${today}-${theme}-${idx + 1}.jpg`;
      const outPath = path.join(OUTPUT_DIR, filename);
      fs.writeFileSync(outPath, buf);
      return outPath;
    });

    logger.info(`Dry run complete. Saved ${savedPaths.length} images to output/:`);
    savedPaths.forEach((p, idx) => {
      const quoteInfo = pickedQuotes[idx]
        ? ` | quote #${pickedQuotes[idx].id}: "${pickedQuotes[idx].en}"`
        : '';
      logger.info(`  [${idx + 1}] ${p}${quoteInfo}`);
    });
    logger.info(`Dry-run caption preview:\n${caption}`);
    return;
  }

  const urls = [];
  for (let i = 0; i < images.length; i++) {
    logger.info(`Uploading image ${i + 1}/${images.length} to Cloudinary...`);
    const url = await uploadImage(images[i], config, {
      publicId: `${today}-${theme}-${i + 1}`,
    });
    urls.push(url);
  }

  const mediaId = await publishCarousel(urls, caption, config);

  updateState((s) => {
    const prunedPrompts = pruneUsedPrompts(s.usedPrompts, today);
    const newPromptEntries = pickedPrompts.map((p) => ({
      date: today,
      theme,
      prompt: p.basePrompt,
    }));

    const nextPosts = [
      ...(s.posts || []),
      {
        date: today,
        theme,
        mediaId,
        prompts: pickedPrompts.map((p) => p.basePrompt),
        quoteIds: pickedQuotes.map((q) => q.id),
      },
    ].slice(-60);

    return {
      ...s,
      lastPostDate: today,
      lastMediaId: mediaId,
      posts: nextPosts,
      usedPrompts: [...prunedPrompts, ...newPromptEntries],
      usedQuoteIds: quotePick.nextUsedQuoteIds,
    };
  });

  logger.info(`Daily post succeeded for ${today} (theme=${theme}, mediaId=${mediaId}).`);
}

run().catch(async (err) => {
  const shortMsg = err.message || String(err);
  logger.error(err.stack || shortMsg);
  await sendTelegram(`ig-bot failed: ${shortMsg}`).catch(() => {});
  process.exit(1);
});
