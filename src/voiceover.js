// Voiceover for reels: Deepgram Aura TTS through Cloudflare Workers AI,
// assembled into one timed track with ffmpeg.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const logger = require('./logger');

const DEFAULT_VOICE = '@cf/deepgram/aura-2-en';

// Local TTS: Piper runs on the VPS, so the voice no longer depends on a quota.
const PIPER_BIN = process.env.PIPER_BIN || '/home/ubuntu/piper/piper';
const PIPER_MODEL = process.env.PIPER_MODEL || '/home/ubuntu/piper/voices/en_US-ryan-high.onnx';

function piperAvailable() {
  return fs.existsSync(PIPER_BIN) && fs.existsSync(PIPER_MODEL);
}

/** Speak one line locally with Piper, writing a WAV to outPath. */
function synthesizeWithPiper(text, outPath) {
  const clean = normalizeForSpeech(text);
  if (!clean) throw new Error('TTS text is empty');
  const args = [
    '--model', PIPER_MODEL,
    '--output_file', outPath,
    '--length_scale', String(Number(process.env.PIPER_LENGTH_SCALE) || 1),
    '--sentence_silence', String(Number(process.env.PIPER_SENTENCE_SILENCE) || 0.15),
  ];
  const r = spawnSync(PIPER_BIN, args, {
    input: `${clean}\n`,
    encoding: 'utf8',
    timeout: 240000,
    maxBuffer: 20 * 1024 * 1024,
  });
  if (r.error) throw new Error(`piper failed: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`piper exited ${r.status}: ${(r.stderr || '').slice(-300)}`);
  if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 2000) {
    throw new Error('piper produced no audio');
  }
  return outPath;
}

function ttsProvider(config = {}) {
  const explicit = String(config.reelTts || process.env.REEL_TTS || '').toLowerCase();
  if (explicit === 'piper' || explicit === 'cloudflare') return explicit;
  return piperAvailable() ? 'piper' : 'cloudflare';
}

function ffprobeBin() {
  if (process.env.FFPROBE_PATH) return process.env.FFPROBE_PATH;
  const r = spawnSync('ffprobe', ['-version'], { encoding: 'utf8' });
  if (!r.error && r.status === 0) return 'ffprobe';
  const local = path.join(os.homedir(), '.local', 'bin', 'ffprobe');
  if (fs.existsSync(local)) return local;
  throw new Error('ffprobe not found');
}

/** Make text read naturally: no markdown, spoken numbers/units, no stray symbols. */
function normalizeForSpeech(text) {
  return String(text || '')
    .replace(/[*_`#>|~]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/\bCE\b/g, 'C E')
    .replace(/\bBCE\b/g, 'B C E')
    .replace(/\bSt\.\s/g, 'Saint ')
    .replace(/\bvs\.?\b/gi, 'versus')
    .replace(/\be\.g\./gi, 'for example')
    .replace(/\bi\.e\./gi, 'that is')
    .replace(/[""]/g, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
}

function probeDuration(filePath) {
  const r = spawnSync(ffprobeBin(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath], { encoding: 'utf8' });
  const value = parseFloat(r.stdout);
  return Number.isFinite(value) ? value : 3;
}

function ffmpegBin() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  const r = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (!r.error && r.status === 0) return 'ffmpeg';
  const local = path.join(os.homedir(), '.local', 'bin', 'ffmpeg');
  if (fs.existsSync(local)) return local;
  throw new Error('ffmpeg not found');
}

async function synthesizeLine(text, config, { voice = DEFAULT_VOICE } = {}) {
  const clean = normalizeForSpeech(text);
  if (!clean) throw new Error('TTS text is empty');
  const url = `https://api.cloudflare.com/client/v4/accounts/${config.cfAccountId}/ai/run/${voice}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.cfApiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text: clean }),
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`TTS HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1000) throw new Error('TTS returned empty audio');
  return buf;
}

/**
 * Build one voiceover track for the reel.
 * @param {{text:string,start:number}[]} lines
 * @param {{durationSec:number,outPath:string,config:object}} opts
 * @returns {Promise<string|null>} outPath, or null when nothing was spoken
 */
async function buildVoiceoverTrack(lines, { durationSec, outPath, config }) {
  const usable = (lines || []).filter((l) => String(l.text || '').trim());
  if (!usable.length) return null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ig-voice-'));
  const mixPath = path.join(tmpDir, 'mix.wav');
  const clips = [];
  const provider = ttsProvider(config);
  logger.info(`Voice provider: ${provider}${provider === 'piper' ? ` (${path.basename(PIPER_MODEL)})` : ''}`);
  try {
    let cursor = 0;
    for (let i = 0; i < usable.length; i++) {
      let p;
      if (provider === 'piper') {
        p = path.join(tmpDir, `line-${i}.wav`);
        try {
          synthesizeWithPiper(usable[i].text, p);
        } catch (piperErr) {
          logger.warn(`Piper failed (${piperErr.message}); falling back to Cloudflare TTS for this line.`);
          const buf = await synthesizeLine(usable[i].text, config);
          p = path.join(tmpDir, `line-${i}.mp3`);
          fs.writeFileSync(p, buf);
        }
      } else {
        const buf = await synthesizeLine(usable[i].text, config);
        p = path.join(tmpDir, `line-${i}.mp3`);
        fs.writeFileSync(p, buf);
      }
      let dur = probeDuration(p);
      let linePath = p;
      // Long sentences are sped up (max 1.6x) instead of being cut, so every
      // line fits its act and the closing CTA is always heard.
      const MAX_LINE_SEC = 5.6;
      if (dur > MAX_LINE_SEC) {
        const speed = Math.min(1.6, dur / MAX_LINE_SEC);
        const fastPath = path.join(tmpDir, `line-${i}-fast.mp3`);
        // atempo keeps pitch; output is always mp3 regardless of the source.
        const fr = spawnSync(ffmpegBin(), ['-y', '-i', p, '-filter:a', `atempo=${speed.toFixed(3)}`, '-c:a', 'libmp3lame', '-b:a', '192k', fastPath], { encoding: 'utf8' });
        if (fr.status === 0 && fs.existsSync(fastPath)) {
          linePath = fastPath;
          dur = dur / speed;
        }
      }
      // Keep each line at its beat, but never overlap the previous one.
      let start = Math.max(Number(usable[i].start) || 0, cursor + 0.12);
      // The closing line must always be heard in full.
      if (i === usable.length - 1 && start + dur > durationSec) {
        start = Math.max(cursor + 0.12, durationSec - dur - 0.2);
      }
      if (start + dur > durationSec) {
        logger.warn(`Voice line ${i + 1} runs past the reel end (${(start + dur).toFixed(1)}s > ${durationSec}s); it will be cut.`);
      }
      clips.push({ path: linePath, start, duration: dur });
      cursor = start + dur;
    }
    logger.info(`Voice lines: ${clips.map((c) => `${c.start.toFixed(1)}s+${c.duration.toFixed(1)}s`).join(', ')}`);

    // Two bounded passes instead of one filter chain: a one-shot chain with
    // apad + loudnorm was seen to spin forever on some input sets, and a stuck
    // mix silently eats the daily render window. Each pass has a hard timeout
    // and works on a finite file.
    const MIX_TIMEOUT = 120000;
    const args = ['-y'];
    for (const clip of clips) args.push('-i', clip.path);

    const filters = clips.map((clip, i) => {
      const ms = Math.round(clip.start * 1000);
      return `[${i}:a]adelay=${ms}|${ms}[a${i}]`;
    });
    filters.push(
      `${clips.map((_, i) => `[a${i}]`).join('')}amix=inputs=${clips.length}:normalize=0,` +
      `apad,atrim=0:${Number(durationSec).toFixed(3)},aresample=44100[aout]`
    );
    args.push('-filter_complex', filters.join(';'), '-map', '[aout]', '-t', String(durationSec), mixPath);

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const mixed = spawnSync(ffmpegBin(), args, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, timeout: MIX_TIMEOUT });
    if (mixed.error || mixed.status !== 0 || !fs.existsSync(mixPath)) {
      throw new Error(`voiceover mix failed: ${mixed.error ? mixed.error.message : (mixed.stderr || '').slice(-300)}`);
    }

    // Loudness normalisation is a separate, finite pass. If it ever fails, the
    // plain mix is still a usable voiceover: a reel is never lost to audio
    // cosmetics.
    const norm = spawnSync(ffmpegBin(), [
      '-y', '-i', mixPath,
      '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100',
      '-t', String(durationSec),
      '-c:a', 'libmp3lame', '-b:a', '192k', outPath,
    ], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, timeout: MIX_TIMEOUT });
    if (norm.error || norm.status !== 0 || !fs.existsSync(outPath)) {
      logger.warn('loudnorm pass failed/timed out; using the un-normalised mix.');
      spawnSync(ffmpegBin(), ['-y', '-i', mixPath, '-t', String(durationSec), '-c:a', 'libmp3lame', '-b:a', '192k', outPath], { encoding: 'utf8', timeout: MIX_TIMEOUT });
    }
    if (!fs.existsSync(outPath)) throw new Error('voiceover assembly produced no file');
    logger.info(`Voiceover track built: ${outPath} (${clips.length} line(s))`);
    return {
      path: outPath,
      lines: clips.map((clip, i) => ({ text: usable[i].text, start: clip.start, duration: clip.duration })),
    };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
}

module.exports = {
  DEFAULT_VOICE,
  PIPER_BIN,
  PIPER_MODEL,
  normalizeForSpeech,
  piperAvailable,
  synthesizeWithPiper,
  synthesizeLine,
  ttsProvider,
  buildVoiceoverTrack,
};
