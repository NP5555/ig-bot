// Pre-queue reel gate. This is where the skill packs stop being advice and
// become code: reel-export's container/audio checks, the Reels playbook's
// beat timing, and the channel's no-silent-reel rule all run on every render.
// A reel that fails is not queued, whatever produced it.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const logger = require('./logger');

const ACT_SECONDS = 6;
const ACT_COUNT = 5;

function ffprobeBin() {
  return process.env.FFPROBE_PATH || 'ffprobe';
}

function ffmpegBin() {
  return process.env.FFMPEG_PATH || 'ffmpeg';
}

function probe(videoPath) {
  const r = spawnSync(ffprobeBin(), [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,pix_fmt,color_range,color_space:format=duration',
    '-of', 'json', videoPath,
  ], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, timeout: 60000 });
  if (r.error || r.status !== 0) throw new Error(`ffprobe failed: ${r.error ? r.error.message : r.stderr}`);
  return JSON.parse(r.stdout);
}

/** Mean volume in dB, or null when it cannot be measured. */
function meanVolume(videoPath) {
  const r = spawnSync(ffmpegBin(), [
    '-i', videoPath, '-map', '0:a:0', '-af', 'volumedetect', '-f', 'null', '-',
  ], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, timeout: 120000 });
  const text = `${r.stdout || ''}\n${r.stderr || ''}`;
  const match = text.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  return match ? Number(match[1]) : null;
}

function checkCopy(copy) {
  const problems = [];
  const slides = Array.isArray(copy?.slides) ? copy.slides : [];
  if (slides.length < ACT_COUNT) problems.push(`copy has ${slides.length} acts, needs ${ACT_COUNT}`);
  const bodies = slides.map((s) => String(s.body || '').replace(/\s+/g, ' ').trim());
  const hook = bodies[0] || '';
  const hookWords = hook.split(/\s+/).filter(Boolean).length;
  if (hookWords > 14) problems.push(`hook is ${hookWords} words (max 14): "${hook}"`);
  if (!/follow for tomorrow'?s story/i.test(bodies[ACT_COUNT - 1] || '')) {
    problems.push('closing act is not the follow CTA');
  }
  const facts = bodies.slice(1, 4).filter(Boolean);
  if (facts.length < 3) problems.push('fewer than three fact acts');
  const seen = new Set();
  for (const body of bodies) {
    const key = body.toLowerCase().slice(0, 45);
    if (!key) continue;
    if (seen.has(key)) problems.push(`repeated act line: "${body.slice(0, 60)}"`);
    seen.add(key);
  }
  // Facts must stay speakable inside one act.
  bodies.slice(1, 4).forEach((body, i) => {
    const n = body.split(/\s+/).filter(Boolean).length;
    if (n > 24) problems.push(`act ${i + 2} is ${n} words; too long to speak in 6s`);
  });
  return problems;
}

function checkVoice(voiceLines) {
  const problems = [];
  (voiceLines || []).forEach((line, i) => {
    if (!line || !Number.isFinite(line.start) || !Number.isFinite(line.duration)) return;
    const end = line.start + line.duration;
    const isLast = i === voiceLines.length - 1;
    if (!isLast) {
      const actEnd = (Math.floor(line.start / ACT_SECONDS) + 1) * ACT_SECONDS;
      if (end > actEnd + 0.35) {
        problems.push(`voice line ${i + 1} ends at ${end.toFixed(1)}s, past its act boundary ${actEnd}s`);
      }
    } else if (end > 29.6) {
      problems.push(`closing CTA ends at ${end.toFixed(1)}s; it must land before 29.6s`);
    }
    if (i > 0) {
      const prev = voiceLines[i - 1];
      if (prev && line.start < prev.start + prev.duration - 0.05) {
        problems.push(`voice lines ${i} and ${i + 1} overlap`);
      }
    }
  });
  return problems;
}

/**
 * Static check of the generated acts: every fact act must actually show its
 * caption, and the caption animation has to start inside the act's own 6s
 * clock. (An absolute-timestamp bug once hid every fact caption while the
 * render still "passed" all container checks.)
 */
function checkCompositionCaptions(projectDir) {
  const problems = [];
  if (!projectDir) return problems;
  for (let act = 1; act <= 4; act++) {
    const file = path.join(projectDir, 'compositions', `act${act}.html`);
    if (!fs.existsSync(file)) {
      problems.push(`act${act}.html is missing`);
      continue;
    }
    const html = fs.readFileSync(file, 'utf8');
    if (!html.includes(`a${act}-cap1`)) {
      problems.push(`act ${act} has no caption group: the fact would be invisible`);
      continue;
    }
    const starts = [...html.matchAll(new RegExp(`tl\\.fromTo\\("#a${act}-cap\\d \\.w"[^;]*?,\\s*([\\d.]+)\\);`, 'g'))]
      .map((m) => Number(m[1]));
    for (const start of starts) {
      if (!Number.isFinite(start) || start > 5.4) {
        problems.push(`act ${act} caption starts at ${start}s of a 6s act: it would never appear`);
      }
    }
  }
  return problems;
}

/**
 * @returns {{problems:string[], warnings:string[], info:object}}
 */
function validateReel({ videoPath, copy, voiceLines = [], requireVoice = true, projectDir = null }) {
  const problems = [];
  const warnings = [];
  const info = {};

  problems.push(...checkCopy(copy));
  problems.push(...checkCompositionCaptions(projectDir));
  if (requireVoice) problems.push(...checkVoice(voiceLines));

  if (!videoPath || !fs.existsSync(videoPath)) {
    problems.push('rendered MP4 is missing');
    return { problems, warnings, info };
  }

  try {
    const data = probe(videoPath);
    const video = (data.streams || []).find((s) => s.codec_type === 'video') || {};
    const audio = (data.streams || []).find((s) => s.codec_type === 'audio');
    const duration = Number(data.format?.duration) || 0;
    Object.assign(info, {
      codec: video.codec_name, width: video.width, height: video.height,
      pixFmt: video.pix_fmt, duration, hasAudio: Boolean(audio),
    });

    if (video.codec_name !== 'h264') problems.push(`video codec is ${video.codec_name}, needs h264`);
    if (video.width !== 1080 || video.height !== 1920) problems.push(`frame is ${video.width}x${video.height}, needs 1080x1920`);
    if (video.pix_fmt && video.pix_fmt !== 'yuv420p') problems.push(`pixel format ${video.pix_fmt}, needs yuv420p`);
    if (duration < 28 || duration > 32) problems.push(`duration ${duration.toFixed(1)}s, expected about 30s`);
    if (video.color_range === 'pc') warnings.push('full-range colour; Instagram may wash it out');
    if (video.color_space && video.color_space !== 'bt709') warnings.push(`colour space ${video.color_space}, bt709 preferred`);

    if (requireVoice && !audio) {
      problems.push('no audio stream: silent reels are never queued');
    } else if (audio) {
      const mean = meanVolume(videoPath);
      info.meanVolume = mean;
      if (mean !== null && mean < -45) problems.push(`audio is effectively silent (mean ${mean} dB)`);
      else if (mean !== null && mean > -12) warnings.push(`audio is hot (mean ${mean} dB)`);
    }
  } catch (err) {
    problems.push(`container checks failed: ${err.message}`);
  }

  return { problems, warnings, info };
}

function logGate(topicId, { problems, warnings, info }) {
  for (const warning of warnings) logger.warn(`Reel gate #${topicId}: ${warning}`);
  if (problems.length) {
    logger.error(`Reel gate #${topicId} FAILED: ${problems.join(' | ')}`);
  } else {
    logger.info(`Reel gate #${topicId} passed (${info.codec} ${info.width}x${info.height}, ${Number(info.duration).toFixed(1)}s, mean volume ${info.meanVolume} dB).`);
  }
}

module.exports = { validateReel, logGate, checkCopy, checkVoice, checkCompositionCaptions, meanVolume };
