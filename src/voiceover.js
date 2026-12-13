// Voiceover for reels: Deepgram Aura TTS through Cloudflare Workers AI,
// assembled into one timed track with ffmpeg.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const logger = require('./logger');

const DEFAULT_VOICE = '@cf/deepgram/aura-2-en';

function ffmpegBin() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  const r = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (!r.error && r.status === 0) return 'ffmpeg';
  const local = path.join(os.homedir(), '.local', 'bin', 'ffmpeg');
  if (fs.existsSync(local)) return local;
  throw new Error('ffmpeg not found');
}

async function synthesizeLine(text, config, { voice = DEFAULT_VOICE } = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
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
  const clips = [];
  try {
    for (let i = 0; i < usable.length; i++) {
      const buf = await synthesizeLine(usable[i].text, config);
      const p = path.join(tmpDir, `line-${i}.mp3`);
      fs.writeFileSync(p, buf);
      clips.push({ path: p, start: Math.max(0, Number(usable[i].start) || 0) });
    }

    const args = ['-y'];
    for (const clip of clips) args.push('-i', clip.path);

    const filters = clips.map((clip, i) => {
      const ms = Math.round(clip.start * 1000);
      return `[${i}:a]adelay=${ms}|${ms}[a${i}]`;
    });
    filters.push(
      `${clips.map((_, i) => `[a${i}]`).join('')}amix=inputs=${clips.length}:normalize=0,` +
      `apad,atrim=0:${Number(durationSec).toFixed(3)},` +
      `loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100[aout]`
    );

    args.push(
      '-filter_complex', filters.join(';'),
      '-map', '[aout]',
      '-t', String(durationSec),
      '-c:a', 'libmp3lame',
      '-b:a', '192k',
      outPath
    );

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const r = spawnSync(ffmpegBin(), args, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`voiceover assembly failed: ${(r.stderr || '').slice(-500)}`);
    logger.info(`Voiceover track built: ${outPath} (${clips.length} line(s))`);
    return outPath;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
}

module.exports = {
  DEFAULT_VOICE,
  synthesizeLine,
  buildVoiceoverTrack,
};
