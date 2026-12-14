const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadConfig } = require('../src/config');
const logger = require('../src/logger');
const { pickNextTopic } = require('../src/topics');
const { generateCopy } = require('../src/copywriter');
const { buildCaption } = require('../src/captions');
const { buildHfProject } = require('../src/hfReel');
const { buildVoiceoverTrack } = require('../src/voiceover');
const { buildPrompt } = require('../src/imagePrompts');
const { renderHistoryBackground } = require('../src/topics');
const { generateSlideWithFallback } = require('../src/imageGen');

const ROOT = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(ROOT, 'data', 'vps');
const WORK_DIR = path.join(ROOT, 'hf-work');
const OUTPUT_DIR = path.join(ROOT, 'hf-renders');

const HF_CLI = process.env.HF_CLI
  || '/home/naeem/.config/opencode/skills/hyperframes/scripts/plugin-cli.mjs';
const VPS = process.env.VPS_HOST || 'ubuntu@130.210.17.190';
const SSH_KEY = process.env.VPS_SSH_KEY || '/home/naeem/Downloads/ssh-key-2026-11-18 (1).key';
const VPS_APP_DIR = process.env.VPS_APP_DIR || '/home/ubuntu/ig-bot';
// The same script runs on the laptop (render + push) and on the VPS (render locally).
const IS_VPS = fs.existsSync(VPS_APP_DIR);

function getArgValue(flag) {
  const prefix = `${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

function hasFlag(flag) {
  return process.argv.includes(flag);
}

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, ...opts });
}

function vpsJson(remotePath) {
  if (IS_VPS) return JSON.parse(fs.readFileSync(remotePath, 'utf8'));
  const r = run('ssh', ['-i', SSH_KEY, '-o', 'StrictHostKeyChecking=no', VPS, `cat ${remotePath}`]);
  if (r.status !== 0) throw new Error(`ssh cat ${remotePath} failed: ${(r.stderr || '').slice(0, 300)}`);
  return JSON.parse(r.stdout);
}

function syncFromVps() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  for (const name of ['topics.json']) {
    fs.writeFileSync(path.join(CACHE_DIR, name), JSON.stringify(vpsJson(`${VPS_APP_DIR}/${name}`), null, 2) + '\n');
  }
  fs.writeFileSync(path.join(CACHE_DIR, 'state.json'), JSON.stringify(vpsJson(`${VPS_APP_DIR}/data/state.json`), null, 2) + '\n');
  logger.info(`Synced topics.json and state.json from ${VPS} into data/vps/.`);
}

function readJsonIfExists(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

function pushToVps(files) {
  const queueDir = path.join(VPS_APP_DIR, 'hf-queue');
  fs.mkdirSync(queueDir, { recursive: true });
  if (IS_VPS) {
    for (const file of files) fs.copyFileSync(file, path.join(queueDir, path.basename(file)));
    logger.info(`Queued ${files.length} file(s) in ${queueDir}`);
    return;
  }
  const r = run('ssh', ['-i', SSH_KEY, '-o', 'StrictHostKeyChecking=no', VPS, `mkdir -p ${VPS_APP_DIR}/hf-queue`]);
  if (r.status !== 0) throw new Error(`ssh mkdir failed: ${(r.stderr || '').slice(0, 300)}`);
  const s = run('scp', ['-i', SSH_KEY, '-o', 'StrictHostKeyChecking=no', ...files, `${VPS}:${VPS_APP_DIR}/hf-queue/`]);
  if (s.status !== 0) throw new Error(`scp failed: ${(s.stderr || '').slice(0, 300)}`);
  logger.info(`Pushed ${files.length} file(s) to ${VPS}:${VPS_APP_DIR}/hf-queue/`);
}

function vpsQueueCount() {
  if (IS_VPS) {
    const dir = path.join(VPS_APP_DIR, 'hf-queue');
    if (!fs.existsSync(dir)) return 0;
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length;
  }
  const r = run('ssh', ['-i', SSH_KEY, '-o', 'StrictHostKeyChecking=no', VPS, `ls ${VPS_APP_DIR}/hf-queue/*.json 2>/dev/null | wc -l`]);
  return parseInt(String(r.stdout || '').trim(), 10) || 0;
}

function checkProject(projectDir) {
  const r = run(process.execPath, [HF_CLI, 'check', '--safe-zone', 'reels', '--json'], { cwd: projectDir });
  let report = null;
  try { report = JSON.parse(r.stdout); } catch { /* keep null */ }
  if (!report) {
    logger.warn(`HyperFrames check produced no JSON (exit ${r.status}); continuing.`);
    return null;
  }
  if (!report.ok) {
    const problems = [];
    for (const section of ['lint', 'runtime', 'layout']) {
      for (const f of (report[section]?.findings || [])) {
        if (f.severity === 'error') problems.push(`${section}:${f.code} ${(f.message || '').slice(0, 160)}`);
      }
    }
    throw new Error(`HyperFrames check failed: ${problems.slice(0, 5).join(' | ') || 'unknown'}`);
  }
  return report;
}

async function main() {
  const count = Math.max(1, Math.min(5, parseInt(getArgValue('--count'), 10) || 2));
  const topicId = getArgValue('--topic-id');
  const push = hasFlag('--push');
  const sync = hasFlag('--sync') || hasFlag('--push');
  const config = loadConfig();
  const today = logger.getKarachiDateString(new Date(), config.tz);

  if (sync) syncFromVps();

  // Refill only what the VPS queue is missing, so the daily automation is idempotent.
  let toRender = count;
  if ((push || sync) && !hasFlag('--force-render')) {
    const queued = vpsQueueCount();
    toRender = Math.max(0, count - queued);
    logger.info(`VPS queue has ${queued} reel(s); rendering ${toRender} to reach ${count}.`);
    if (toRender === 0) return;
  }

  const topicsFile = readJsonIfExists(path.join(CACHE_DIR, 'topics.json'), null);
  const state = readJsonIfExists(path.join(CACHE_DIR, 'state.json'), {}) || {};
  if (topicsFile) {
    // Make src/topics.js read the VPS copy for this run.
    const backup = path.join(ROOT, 'topics.json.vpsrun.bak');
    if (!fs.existsSync(backup)) fs.copyFileSync(path.join(ROOT, 'topics.json'), backup);
    fs.writeFileSync(path.join(ROOT, 'topics.json'), JSON.stringify(topicsFile, null, 2) + '\n');
  }

  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const results = [];
  const used = [];
  let hashtagSetIndex = Number(state.hashtagSetIndex) || 0;
  let lastHookFormula = state.lastHookFormula || null;
  let recentCategories = Array.isArray(state.recentTopicCategories) ? [...state.recentTopicCategories] : [];

  try {
    for (let i = 0; i < toRender; i++) {
      const { topic } = pickNextTopic({
        topicId: i === 0 ? topicId : null,
        requireApproved: true,
        recentCategories,
        today,
        excludeIds: used,
      });
      used.push(topic.id);
      logger.info(`[HF ${i + 1}/${toRender}] Topic #${topic.id}: ${topic.title}`);

      const copy = await generateCopy(topic, config, { lastHookFormula });
      lastHookFormula = copy.hookFormula || lastHookFormula;
      const captionResult = buildCaption(topic, copy, config, { hashtagSetIndex });
      hashtagSetIndex = captionResult.nextHashtagSetIndex;
      recentCategories = [...recentCategories, topic.category].slice(-10);

      const projectDir = path.join(WORK_DIR, `topic-${topic.id}`);
      fs.rmSync(projectDir, { recursive: true, force: true });
      fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });

      // Topic-specific artwork: one generated background per act.
      const backgrounds = [];
      for (let act = 0; act < 5; act++) {
        const slideIdx = Math.min(act, copy.slides.length - 1);
        const { prompt, steps, seed } = buildPrompt(topic, slideIdx, { aspect: '9:16' });
        logger.info(`Artwork ${act + 1}/5 for topic #${topic.id}...`);
        const img = await generateSlideWithFallback(prompt, config, { steps, seed });
        backgrounds.push(await renderHistoryBackground(img, { width: 1080, height: 1920 }));
      }

      // Voiceover says what is on screen: hook, fact lines, closing CTA.
      let voiceoverPath = null;
      let voiceLines = [];
      if (!hasFlag('--no-voice')) {
        const lines = [];
        for (let act = 0; act < 5; act++) {
          const actStart = act * 6;
          if (act === 4) {
            lines.push({ text: "Follow for tomorrow's story.", start: actStart + 0.9 });
            continue;
          }
          const slide = copy.slides[Math.min(act, copy.slides.length - 1)];
          // Speak the whole line for natural delivery; placement is sequential.
          lines.push({ text: slide.body, start: actStart + 0.5 });
        }
        try {
          const voice = await buildVoiceoverTrack(lines, {
            durationSec: 30,
            outPath: path.join(projectDir, 'assets', 'voiceover.mp3'),
            config,
          });
          if (voice) {
            voiceoverPath = voice.path;
            voiceLines = voice.lines;
          }
        } catch (voiceErr) {
          logger.warn(`Voiceover failed (${voiceErr.message}); rendering without voice.`);
        }
      }

      buildHfProject({
        projectDir,
        topic,
        copy,
        musicPath: config.reelMusicPath || process.env.REEL_MUSIC_PATH || '',
        voiceoverPath,
        backgrounds,
        voiceLines,
      });

      const report = checkProject(projectDir);
      if (report) logger.info(`HyperFrames check OK for topic #${topic.id} (safe zone: reels).`);

      const outPath = path.join(OUTPUT_DIR, `${today}-topic-${topic.id}.mp4`);
      logger.info(`Rendering ${outPath} ...`);
      const r = run(process.execPath, [HF_CLI, 'render', '-o', outPath, '--quality', 'looks', '--skill', 'hyperframes'], { cwd: projectDir });
      if (r.status !== 0 || !fs.existsSync(outPath)) {
        throw new Error(`HyperFrames render failed for topic #${topic.id}: ${(r.stderr || r.stdout || '').slice(-600)}`);
      }

      // Cover thumbnail: a clean frame from the hook act.
      let coverPath = null;
      const coverCandidate = outPath.replace(/\.mp4$/, '-cover.jpg');
      const ffmpeg = process.env.FFMPEG_PATH || path.join(require('os').homedir(), '.local', 'bin', 'ffmpeg');
      const cover = run(ffmpeg, ['-y', '-loglevel', 'error', '-ss', '2.2', '-i', outPath, '-frames:v', '1', coverCandidate]);
      if (cover.status === 0 && fs.existsSync(coverCandidate)) coverPath = coverCandidate;

      if (!hasFlag('--no-voice') && !voiceoverPath && !hasFlag('--allow-silent')) {
        logger.error(`No voiceover for topic #${topic.id} (TTS quota/error); not queueing a silent reel. Use --allow-silent to override.`);
        continue;
      }

      const manifest = {
        topicId: topic.id,
        title: topic.title,
        category: topic.category,
        caption: captionResult.caption,
        hashtags: captionResult.hashtags,
        hookFormula: copy.hookFormula || null,
        videoPath: outPath,
        coverPath,
        renderedAt: new Date().toISOString(),
      };
      const manifestPath = outPath.replace(/\.mp4$/, '.json');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      results.push({ video: outPath, manifest: manifestPath, cover: coverPath });
      logger.info(`Rendered topic #${topic.id} -> ${outPath}`);
    }

    if (push && results.length) {
      pushToVps(results.flatMap((r) => [r.video, r.manifest, ...(r.cover ? [r.cover] : [])]));
    }
  } finally {
    // Restore the real topics.json if we swapped in the VPS copy.
    const backup = path.join(ROOT, 'topics.json.vpsrun.bak');
    if (fs.existsSync(backup)) {
      fs.copyFileSync(backup, path.join(ROOT, 'topics.json'));
      fs.unlinkSync(backup);
    }
  }

  console.log(JSON.stringify({ ok: true, rendered: results.length, files: results }, null, 2));
}

main().catch((err) => {
  logger.error(err.stack || err.message);
  process.exit(1);
});
