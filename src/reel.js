const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const logger = require('./logger');

const DEFAULT_DURATION_SEC = 30;
const WIDTH = 1080;
const HEIGHT = 1920;
const DEFAULT_FPS = 30;

function ensureFfmpeg() {
  const r = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) {
    throw new Error('ffmpeg is required for Reel generation but was not found on PATH.');
  }
}

function resolveMusicPath(config = {}) {
  const configured = config.reelMusicPath || process.env.REEL_MUSIC_PATH || '';
  if (configured) {
    const p = path.isAbsolute(configured) ? configured : path.resolve(__dirname, '..', configured);
    if (fs.existsSync(p)) return p;
    logger.warn(`Configured REEL_MUSIC_PATH not found: ${p}; falling back to generated ambient audio.`);
  }
  const bundled = path.resolve(__dirname, '..', 'assets', 'reel-music.mp3');
  if (fs.existsSync(bundled)) return bundled;
  return null; // will generate ambient audio via lavfi
}

function buildZoomPanFilter(index, frames, fps) {
  // Slightly different motion per slide for a Ken Burns feel.
  // All operate on a 1080x1920 input scaled up for headroom.
  const motions = [
    // slow zoom in, centered
    "z='min(zoom+0.0008,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'",
    // zoom in drifting up
    "z='min(zoom+0.0007,1.10)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)-on*0.3'",
    // slow zoom out from slight zoom
    "z='if(eq(on,1),1.10,max(zoom-0.0007,1.0))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'",
    // pan right slowly with mild zoom
    "z='min(zoom+0.0005,1.08)':x='min(iw-iw/zoom,on*0.6)':y='ih/2-(ih/zoom/2)'",
    // gentle zoom in, drifting down
    "z='min(zoom+0.0008,1.12)':x='iw/2-(iw/zoom/2)':y='min(ih-ih/zoom,on*0.25)'",
  ];
  const motion = motions[index % motions.length];
  return `zoompan=${motion}:d=${frames}:fps=${fps}:s=${WIDTH}x${HEIGHT},format=yuv420p`;
}

function makeAmbientMusic(outputPath, durationSec) {
  // Simple royalty-free ambient bed (sine pads + noise shimmer), no voice.
  const filter = [
    "sine=frequency=220:sample_rate=44100,volume=0.06[a]",
    "sine=frequency=277.18:sample_rate=44100,volume=0.04[b]",
    "sine=frequency=329.63:sample_rate=44100,volume=0.04[c]",
    "sine=frequency=440:sample_rate=44100,volume=0.015[d]",
    "[a][b][c][d]amix=inputs=4:normalize=0,lowpass=f=1200,highpass=f=80,",
    "aecho=0.8:0.88:60:0.25,",
    "volume=0.35,afade=t=in:st=0:d=1.5,afade=t=out:st=" + Math.max(0, durationSec - 1.8).toFixed(2) + ":d=1.8",
  ].join('');

  const args = [
    '-y',
    '-f', 'lavfi', '-i', `sine=frequency=220:sample_rate=44100:duration=${durationSec}`,
    '-f', 'lavfi', '-i', `sine=frequency=277.18:sample_rate=44100:duration=${durationSec}`,
    '-f', 'lavfi', '-i', `sine=frequency=329.63:sample_rate=44100:duration=${durationSec}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=44100:duration=${durationSec}`,
    '-filter_complex', filter,
    '-t', String(durationSec),
    '-c:a', 'libmp3lame', '-b:a', '192k',
    outputPath,
  ];
  const r = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`Failed to generate ambient music: ${(r.stderr || r.stdout || '').slice(-500)}`);
  }
  return outputPath;
}

/**
 * Create a 9:16 slideshow Reel (mp4) from image buffers.
 * @param {Buffer[]} imageBuffers - 5 slide images (square or any aspect; will be covered to 1080x1920)
 * @param {object} options
 * @param {Buffer[]} [options.captions] - optional transparent PNG overlays (same count as slides), applied after motion
 * @returns {Promise<string>} outputPath
 */
async function createReelVideo(imageBuffers, options = {}) {
  ensureFfmpeg();
  if (!Array.isArray(imageBuffers) || imageBuffers.length < 2) {
    throw new Error('createReelVideo requires at least 2 images');
  }

  const durationSec = Number(options.durationSec) || DEFAULT_DURATION_SEC;
  const fps = Number(options.fps) || Number(options.config?.reelFps) || DEFAULT_FPS;
  const slideCount = imageBuffers.length;
  const captionBuffers = Array.isArray(options.captions) && options.captions.length === slideCount
    ? options.captions
    : null;

  // Choose per-slide duration so total after crossfades is ~durationSec.
  const xfade = 0.6;
  const slideDur = (durationSec + xfade * (slideCount - 1)) / slideCount; // seconds each
  const frames = Math.ceil(slideDur * fps);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ig-reel-'));
  const outputPath = options.outputPath || path.join(tmpDir, `reel-${Date.now()}.mp4`);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  const slidePaths = [];
  const captionPaths = [];
  try {
    // Write slides to temp files
    for (let i = 0; i < imageBuffers.length; i++) {
      const p = path.join(tmpDir, `slide-${i + 1}.jpg`);
      fs.writeFileSync(p, imageBuffers[i]);
      slidePaths.push(p);
    }
    if (captionBuffers) {
      for (let i = 0; i < captionBuffers.length; i++) {
        const p = path.join(tmpDir, `caption-${i + 1}.png`);
        fs.writeFileSync(p, captionBuffers[i]);
        captionPaths.push(p);
      }
    }

    // Resolve music
    const musicPath = resolveMusicPath(options.config || {});
    const args = ['-y'];
    for (const p of slidePaths) {
      args.push('-loop', '1', '-t', String(slideDur.toFixed(3)), '-i', p);
    }
    // Caption overlay inputs (transparent PNGs), looped for full duration; timed via enable.
    for (const p of captionPaths) {
      args.push('-loop', '1', '-t', String(durationSec.toFixed(3)), '-i', p);
    }

    // music input (looped file) or generated ambient lavfi source
    const audioInputIndex = slideCount + captionPaths.length;
    let audioInputLabel;
    if (musicPath) {
      args.push('-stream_loop', '-1', '-t', String(durationSec.toFixed(3)), '-i', musicPath);
      audioInputLabel = `${audioInputIndex}:a`;
    } else {
      // Ambient pad: two detuned sine tones + lowpass + echo + fades (royalty-free/generated)
      args.push(
        '-f', 'lavfi', '-t', String(durationSec.toFixed(3)),
        '-i', `sine=frequency=220:sample_rate=44100`,
        '-f', 'lavfi', '-t', String(durationSec.toFixed(3)),
        '-i', `sine=frequency=329.63:sample_rate=44100`,
        '-f', 'lavfi', '-t', String(durationSec.toFixed(3)),
        '-i', `sine=frequency=164.81:sample_rate=44100`
      );
      audioInputLabel = null; // built in filter graph
    }

    // Filter graph
    const filters = [];
    for (let i = 0; i < slideCount; i++) {
      // Scale to cover 1080x1920 with headroom for zoompan, then ken burns
      filters.push(
        `[${i}:v]scale=1200:2134:force_original_aspect_ratio=increase,crop=1200:2134,` +
        `${buildZoomPanFilter(i, frames, fps)},setsar=1[v${i}]`
      );
    }

    // Chain xfade transitions
    let last = 'v0';
    let cumulative = slideDur;
    for (let i = 1; i < slideCount; i++) {
      const out = i === slideCount - 1 ? 'vbase' : `x${i}`;
      const offset = Math.max(0, cumulative - xfade);
      filters.push(`[${last}][v${i}]xfade=transition=fade:duration=${xfade}:offset=${offset.toFixed(3)}[${out}]`);
      cumulative = offset + slideDur;
      last = out;
    }

    // Timed caption overlays (applied after motion so text stays fixed).
    if (captionPaths.length) {
      let videoLabel = 'vbase';
      let start = 0;
      for (let i = 0; i < captionPaths.length; i++) {
        const end = (i === captionPaths.length - 1) ? durationSec : (start + slideDur);
        const fadeInStart = Math.min(start + 0.15, end - 0.4);
        const fadeOutStart = Math.max(start + 0.5, end - 0.35);
        const capIn = slideCount + i;
        const capLabel = `cap${i}`;
        const out = i === captionPaths.length - 1 ? 'vout' : `vo${i}`;
        filters.push(
          `[${capIn}:v]format=rgba,fade=t=in:st=${fadeInStart.toFixed(3)}:d=0.2:alpha=1,fade=t=out:st=${fadeOutStart.toFixed(3)}:d=0.25:alpha=1[${capLabel}]`
        );
        filters.push(
          `[${videoLabel}][${capLabel}]overlay=0:0:enable='between(t,${start.toFixed(3)},${end.toFixed(3)})'[${out}]`
        );
        videoLabel = out;
        start = Math.max(0, start + slideDur - xfade);
      }
      last = videoLabel;
    } else {
      // No captions: rename vbase to vout for consistent mapping.
      if (last === 'vbase') {
        filters.push(`[vbase]copy[vout]`);
        last = 'vout';
      }
    }

    // Audio: fade out at end
    if (audioInputLabel) {
      filters.push(`[${audioInputLabel}]atrim=0:${durationSec.toFixed(3)},afade=t=in:st=0:d=0.5,afade=t=out:st=${Math.max(0, durationSec - 1.2).toFixed(2)}:d=1.2,asetpts=N/SR/TB[aout]`);
    } else {
      const a0 = audioInputIndex;
      const a1 = audioInputIndex + 1;
      const a2 = audioInputIndex + 2;
      filters.push(
        `[${a0}:a]volume=0.10,lowpass=f=900[a0f]`,
        `[${a1}:a]volume=0.07,lowpass=f=1200[a1f]`,
        `[${a2}:a]volume=0.06,lowpass=f=700[a2f]`,
        `[a0f][a1f][a2f]amix=inputs=3:normalize=0,aecho=0.8:0.88:60:0.2,afade=t=in:st=0:d=1.0,afade=t=out:st=${Math.max(0, durationSec - 1.5).toFixed(2)}:d=1.5,atrim=0:${durationSec.toFixed(3)},asetpts=N/SR/TB[aout]`
      );
    }

    args.push(
      '-hide_banner',
      '-nostats',
      '-filter_complex', filters.join(';'),
      '-map', `[${last}]`,
      '-map', '[aout]',
      '-t', String(durationSec.toFixed(3)),
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '23',
      '-pix_fmt', 'yuv420p',
      '-r', String(fps),
      '-threads', '2',
      '-filter_complex_threads', '1',
      '-c:a', 'aac',
      '-b:a', '160k',
      '-movflags', '+faststart',
      outputPath,
    );

    logger.info(`Rendering Reel video (${slideCount} slides, ${durationSec}s, ${WIDTH}x${HEIGHT}, ${fps}fps, captions=${captionPaths.length ? 'yes' : 'no'})...`);
    const r = spawnSync('ffmpeg', args, { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
    if (r.status !== 0) {
      const errTail = (r.stderr || r.stdout || '').slice(-1200);
      throw new Error(`ffmpeg Reel render failed: ${errTail}`);
    }

    const stat = fs.statSync(outputPath);
    logger.info(`Reel video rendered: ${outputPath} (${(stat.size / 1024 / 1024).toFixed(2)} MB)`);
    return { outputPath, durationSec, tmpDir, slideCount };
  } catch (err) {
    // Clean up temp dir on failure.
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    throw err;
  }
}

function cleanupReelTemp(result) {
  if (!result || !result.tmpDir) return;
  try { fs.rmSync(result.tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}

module.exports = {
  createReelVideo,
  cleanupReelTemp,
  resolveMusicPath,
};
