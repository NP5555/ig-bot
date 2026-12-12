const fs = require('fs');
const path = require('path');

// Find a royalty-free music bed for reels.
// Jamendo (creative-commons music) is used when JAMENDO_CLIENT_ID is set;
// otherwise this explains how to get a free key and exits without failing
// the reel pipeline (src/reel.js keeps using the generated ambient bed).

const USER_AGENT = 'ig-bot/1.0 (ig-bot@khwabgallery.pk)';
const API = 'https://api.jamendo.com/v3.0';
const TIMEOUT_MS = 20000;

function getArgValue(flag) {
  const prefix = `${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

async function jamendo(endpoint, params, clientId) {
  const url = new URL(`${API}/${endpoint}/`);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('format', 'json');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Jamendo HTTP ${res.status}`);
  const data = await res.json();
  if (data.headers && data.headers.status && data.headers.status !== 'success') {
    throw new Error(`Jamendo error: ${data.headers.error_message || data.headers.status}`);
  }
  return data.results || [];
}

async function download(url, outPath) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`Download HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1024) throw new Error('Downloaded file looks empty');
  fs.writeFileSync(outPath, buf);
  return buf.length;
}

async function main() {
  const clientId = process.env.JAMENDO_CLIENT_ID || '';
  const mood = getArgValue('--mood') || process.argv[2] || 'cinematic ambient';
  const limit = Math.max(1, Math.min(20, parseInt(getArgValue('--limit'), 10) || 5));
  const outDir = getArgValue('--out') || path.resolve(__dirname, '..', 'assets', 'music');

  if (!clientId) {
    console.log(
      'No JAMENDO_CLIENT_ID set.\n' +
      'Get a free key at https://devportal.jamendo.com/ and export it:\n' +
      '  export JAMENDO_CLIENT_ID=your_id\n' +
      'Then re-run: node scripts/find-music.js --mood="cinematic ambient"\n' +
      'Until then reels use the generated ambient bed (src/reel.js).'
    );
    return;
  }

  console.log(`Searching Jamendo (${mood})...`);
  const tracks = await jamendo('tracks', {
    search: mood,
    limit,
    include: 'musicinfo',
    audioformat: 'mp32',
    vocalinstrumental: 'instrumental',
    order: 'popularity_total',
  }, clientId);

  if (!tracks.length) {
    console.log('No tracks found for that mood.');
    return;
  }

  tracks.forEach((t, i) => {
    console.log(`${i + 1}. ${t.name} — ${t.artist_name} (${t.license_ccurl || 'license: see page'}) ${Math.round((t.duration || 0))}s`);
  });

  const chosen = tracks[0];
  const audioUrl = chosen.audio || chosen.audiodownload;
  if (!audioUrl) throw new Error('Jamendo track has no audio URL');

  fs.mkdirSync(outDir, { recursive: true });
  const safeName = String(chosen.name || 'track').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 60);
  const outPath = path.join(outDir, `${safeName}-${chosen.id}.mp3`);
  const bytes = await download(audioUrl, outPath);

  const meta = {
    source: 'Jamendo',
    id: chosen.id,
    name: chosen.name,
    artist: chosen.artist_name,
    duration: chosen.duration,
    license: chosen.license_ccurl,
    licenseUrl: chosen.license_ccurl,
    shareUrl: chosen.shareurl,
    credit: `${chosen.name} by ${chosen.artist_name} (Jamendo, ${chosen.license_ccurl})`,
    downloadedAt: new Date().toISOString(),
  };
  fs.writeFileSync(outPath.replace(/\.mp3$/, '.json'), JSON.stringify(meta, null, 2) + '\n');

  console.log(`\nDownloaded ${(bytes / 1024 / 1024).toFixed(1)} MB -> ${outPath}`);
  console.log(`Credit: ${meta.credit}`);
  console.log(`Use it with: REEL_MUSIC_PATH=${outPath}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
