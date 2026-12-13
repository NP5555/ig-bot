const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadConfig } = require('../src/config');
const logger = require('../src/logger');
const { pickNextTopic } = require('../src/topics');
const { generateCopy } = require('../src/copywriter');
const { buildCaption } = require('../src/captions');
const { buildHfProject, splitCaption } = require('../src/hfReel');
const { buildVoiceoverTrack } = require('../src/voiceover');

const ROOT = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(ROOT, 'data', 'vps');
const WORK_DIR = path.join(ROOT, 'hf-work');
const OUTPUT_DIR = path.join(ROOT, 'hf-renders');

const HF_CLI = process.env.HF_CLI
  || '/home/naeem/.config/opencode/skills/hyperframes/scripts/plugin-cli.mjs';
const VPS = process.env.VPS_HOST || 'ubuntu@130.210.17.190';
const SSH_KEY = process.env.VPS_SSH_KEY || '/home/naeem/Downloads/ssh-key-2026-11-18 (1).key';
const VPS_APP_DIR = process.env.VPS_APP_DIR || '/home/ubuntu/ig-bot';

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
  const r = run('ssh', ['-i', SSH_KEY, '-o', 'StrictHostKeyChecking=no', VPS, `mkdir -p ${VPS_APP_DIR}/hf-queue`]);
  if (r.status !== 0) throw new Error(`ssh mkdir failed: ${(r.stderr || '').slice(0, 300)}`);
  const s = run('scp', ['-i', SSH_KEY, '-o', 'StrictHostKeyChecking=no', ...files, `${VPS}:${VPS_APP_DIR}/hf-queue/`]);
  if (s.status !== 0) throw new Error(`scp failed: ${(s.stderr || '').slice(0, 300)}`);
  logger.info(`Pushed ${files.length} file(s) to ${VPS}:${VPS_APP_DIR}/hf-queue/`);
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
    for (let i = 0; i < count; i++) {
      const { topic } = pickNextTopic({
        topicId: i === 0 ? topicId : null,
        requireApproved: true,
        recentCategories,
        today,
        excludeIds: used,
      });
      used.push(topic.id);
      logger.info(`[HF ${i + 1}/${count}] Topic #${topic.id}: ${topic.title}`);

      const copy = await generateCopy(topic, config, { lastHookFormula });
      lastHookFormula = copy.hookFormula || lastHookFormula;
      const captionResult = buildCaption(topic, copy, config, { hashtagSetIndex });
      hashtagSetIndex = captionResult.nextHashtagSetIndex;
      recentCategories = [...recentCategories, topic.category].slice(-10);

      const projectDir = path.join(WORK_DIR, `topic-${topic.id}`);
      fs.rmSync(projectDir, { recursive: true, force: true });
      fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });

      // Voiceover says what is on screen: hook, caption groups, closing CTA.
      let voiceoverPath = null;
      if (!hasFlag('--no-voice')) {
        const lines = [];
        for (let act = 0; act < 5; act++) {
          const actStart = act * 6;
          if (act === 4) {
            lines.push({ text: "Follow for tomorrow's story.", start: actStart + 0.9 });
            continue;
          }
          const slide = copy.slides[Math.min(act, copy.slides.length - 1)];
          const parts = splitCaption(slide.body, 8);
          lines.push({ text: parts[0], start: actStart + 0.7 });
          if (parts[1]) lines.push({ text: parts[1], start: actStart + 3.5 });
        }
        try {
          voiceoverPath = await buildVoiceoverTrack(lines, {
            durationSec: 30,
            outPath: path.join(projectDir, 'assets', 'voiceover.mp3'),
            config,
          });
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
      });

      const report = checkProject(projectDir);
      if (report) logger.info(`HyperFrames check OK for topic #${topic.id} (safe zone: reels).`);

      const outPath = path.join(OUTPUT_DIR, `${today}-topic-${topic.id}.mp4`);
      logger.info(`Rendering ${outPath} ...`);
      const r = run(process.execPath, [HF_CLI, 'render', '-o', outPath, '--quality', 'looks', '--skill', 'hyperframes'], { cwd: projectDir });
      if (r.status !== 0 || !fs.existsSync(outPath)) {
        throw new Error(`HyperFrames render failed for topic #${topic.id}: ${(r.stderr || r.stdout || '').slice(-600)}`);
      }

      const manifest = {
        topicId: topic.id,
        title: topic.title,
        category: topic.category,
        caption: captionResult.caption,
        hashtags: captionResult.hashtags,
        videoPath: outPath,
        renderedAt: new Date().toISOString(),
      };
      const manifestPath = outPath.replace(/\.mp4$/, '.json');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      results.push({ video: outPath, manifest: manifestPath });
      logger.info(`Rendered topic #${topic.id} -> ${outPath}`);
    }

    if (push && results.length) {
      pushToVps(results.flatMap((r) => [r.video, r.manifest]));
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
