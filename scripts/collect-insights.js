const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../src/config');
const logger = require('../src/logger');
const { loadTopicsFile } = require('../src/topics');
const { IG_API_VERSION, resolveApiBase } = require('../src/instagram');
const { sendTelegram } = require('../src/notify');

// REELS_PLAYBOOK feedback loop: pull Insights for recent reels, score them by
// shares+saves per reach, and write category weights for topic scoring.

const ROOT = path.resolve(__dirname, '..');
const INSIGHTS_PATH = path.join(ROOT, 'data', 'insights.json');
const WEIGHTS_PATH = path.join(ROOT, 'data', 'insights-weights.json');

const METRICS = [
  'reach', 'plays', 'shares', 'saved', 'likes', 'comments', 'total_interactions',
  'ig_reels_avg_watch_time', 'follows',
];

function getArgValue(flag) {
  const prefix = `${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

function writeJson(p, value) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(value, null, 2) + '\n');
}

async function apiGet(endpoint, params, config) {
  const url = new URL(`${resolveApiBase(config)}${endpoint}`);
  for (const [k, v] of Object.entries({ ...params, access_token: config.igAccessToken })) {
    url.searchParams.set(k, String(v));
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const err = new Error(data.error?.message || `HTTP ${res.status}`);
    err.code = data.error?.code;
    throw err;
  }
  return data;
}

function metricValue(entry) {
  return entry?.total_value?.value ?? entry?.values?.[0]?.value;
}

/** One batched call, then per-metric retries only for what is missing. */
async function fetchMetrics(mediaId, config) {
  const out = {};
  try {
    const data = await apiGet(`/${IG_API_VERSION}/${mediaId}/insights`, { metric: METRICS.join(',') }, config);
    for (const entry of data.data || []) {
      const value = metricValue(entry);
      if (value !== undefined) out[entry.name] = value;
    }
  } catch (_) { /* fall through */ }

  for (const metric of METRICS) {
    if (out[metric] !== undefined) continue;
    for (const extra of [{}, { metric_type: 'total_value' }]) {
      try {
        const data = await apiGet(`/${IG_API_VERSION}/${mediaId}/insights`, { metric, ...extra }, config);
        const value = metricValue((data.data || [])[0]);
        if (value !== undefined) { out[metric] = value; break; }
      } catch (_) { /* unsupported metric */ }
    }
  }
  return out;
}

async function collect(config, { days = 14, maxMedia = 10 } = {}) {
  const media = await apiGet(`/${IG_API_VERSION}/${config.igUserId}/media`, {
    fields: 'id,caption,timestamp,media_type,media_product_type,permalink',
    limit: 30,
  }, config);

  const store = readJson(INSIGHTS_PATH, { updatedAt: null, media: {} });
  const cutoff = Date.now() - days * 86400000;
  let collected = 0;

  for (const item of media.data || []) {
    if (collected >= maxMedia) break;
    const ts = Date.parse(item.timestamp || '');
    if (!Number.isNaN(ts) && ts < cutoff) continue;
    const existing = store.media[item.id];
    // Refresh for 7 days after posting, then keep the last numbers.
    if (existing && Date.now() - ts > 7 * 86400000) continue;

    const metrics = await fetchMetrics(item.id, config);
    store.media[item.id] = {
      id: item.id,
      timestamp: item.timestamp,
      permalink: item.permalink,
      mediaType: item.media_type,
      productType: item.media_product_type,
      captionFirstLine: String(item.caption || '').split('\n')[0].slice(0, 120),
      metrics,
      collectedAt: new Date().toISOString(),
    };
    collected++;
    await new Promise((r) => setTimeout(r, 200));
  }

  store.updatedAt = new Date().toISOString();
  writeJson(INSIGHTS_PATH, store);
  logger.info(`Insights: ${collected} media item(s) refreshed, ${Object.keys(store.media).length} stored.`);
  return store;
}

function report(config) {
  const store = readJson(INSIGHTS_PATH, { media: {} });
  const topics = loadTopicsFile().topics;
  const byMedia = new Map(topics.filter((t) => t.mediaId).map((t) => [String(t.mediaId), t]));

  const rows = [];
  for (const item of Object.values(store.media)) {
    const topic = byMedia.get(String(item.id));
    const reach = Number(item.metrics.reach) || 0;
    const shares = Number(item.metrics.shares) || 0;
    const saves = Number(item.metrics.saved) || 0;
    const score = reach > 0 ? (shares + saves) / reach : 0;
    rows.push({
      id: item.id,
      title: topic ? topic.title : item.captionFirstLine,
      category: topic ? topic.category : 'unknown',
      timestamp: item.timestamp,
      reach, shares, saves,
      score: Number(score.toFixed(4)),
      plays: Number(item.metrics.plays) || 0,
      watch: Number(item.metrics.ig_reels_avg_watch_time) || 0,
    });
  }
  rows.sort((a, b) => b.score - a.score);

  const byCategory = {};
  for (const row of rows) {
    if (!byCategory[row.category]) byCategory[row.category] = { scores: [], count: 0 };
    byCategory[row.category].scores.push(row.score);
    byCategory[row.category].count++;
  }
  const rankedCategories = Object.entries(byCategory)
    .map(([name, v]) => ({ name, avg: v.scores.reduce((a, b) => a + b, 0) / v.scores.length, count: v.count }))
    .sort((a, b) => b.avg - a.avg);

  const weights = { updatedAt: new Date().toISOString(), categories: {} };
  rankedCategories.forEach((c, i) => {
    weights.categories[c.name] = i === 0 ? 1 : i === rankedCategories.length - 1 && rankedCategories.length > 1 ? -1 : 0;
  });
  writeJson(WEIGHTS_PATH, weights);

  console.log('REEL PERFORMANCE (shares+saves per reach)');
  for (const r of rows.slice(0, 15)) {
    console.log(`${r.score.toFixed(3)}  reach ${String(r.reach).padStart(6)}  shares ${String(r.shares).padStart(4)}  saves ${String(r.saves).padStart(4)}  ${r.category}  ${r.title}`);
  }
  console.log('\nCATEGORY WEIGHTS:', JSON.stringify(weights.categories));

  const digest = [
    `ig-bot weekly reel digest`,
    ...rankedCategories.map((c) => `${c.name}: avg ${c.avg.toFixed(3)} (${c.count})`),
    `Best: ${rows[0] ? rows[0].title : 'n/a'}`,
  ].join('\n');
  return sendTelegram(digest, config).then(() => digest);
}

async function main() {
  const config = loadConfig();
  if (process.argv.includes('--report')) {
    await report(config);
    return;
  }
  const days = parseInt(getArgValue('--days'), 10) || 14;
  const maxMedia = parseInt(getArgValue('--limit'), 10) || 10;
  await collect(config, { days, maxMedia });
}

main().catch((err) => {
  logger.error(err.stack || err.message);
  process.exit(1);
});
