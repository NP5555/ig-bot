const fs = require('fs');
const path = require('path');
const { loadTopicsFile, saveTopicsFile, extractKeyFacts, TOPICS_PATH } = require('../src/topics');

const USER_AGENT = 'ig-bot/1.0 (ig-bot@khwabgallery.pk)';
const REQUEST_TIMEOUT_MS = 15000;
const SLEEP_MS = 300;

function getFlag(name) {
  return process.argv.includes(name);
}

function getArgValue(flag) {
  const prefix = `${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function lookupTitles(title) {
  const candidates = [title];
  // "The Lahore Resolution, 1940" -> also try "The Lahore Resolution"
  const beforeComma = String(title || '').split(',')[0].trim();
  if (beforeComma && beforeComma !== title) candidates.push(beforeComma);
  return candidates;
}

async function searchTitle(query) {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=1`;
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`search HTTP ${res.status}`);
  const data = await res.json();
  const hit = data.query?.search?.[0]?.title;
  if (!hit) throw new Error('no search result');
  return hit;
}

async function fetchSummary(title) {
  const encoded = encodeURIComponent(String(title).replace(/\s+/g, '_'));
  const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encoded}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data.extract) throw new Error('no extract');
  if (data.type === 'disambiguation') throw new Error('disambiguation page');
  return {
    extract: String(data.extract).replace(/\s+/g, ' ').trim(),
    sourceUrl: data.content_urls?.desktop?.page || '',
  };
}

async function main() {
  const apply = getFlag('--apply');
  const onlyUnposted = getFlag('--only-unposted');
  const refresh = getFlag('--refresh');
  const limit = parseInt(getArgValue('--limit'), 10) || Infinity;

  const data = loadTopicsFile();
  const targets = data.topics.filter((t) => (
    (!onlyUnposted || !t.posted)
    && (refresh || !t.extract)
  )).slice(0, limit);

  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — ${targets.length} topic(s) to enrich (of ${data.topics.length})`);

  let changed = 0;
  let failed = 0;
  for (const topic of targets) {
    let result = null;
    let lastError = null;
    for (const title of lookupTitles(topic.title)) {
      try {
        result = await fetchSummary(title);
        break;
      } catch (err) {
        lastError = err;
      }
      await sleep(SLEEP_MS);
    }

    if (!result) {
      // Last resort: Wikipedia search for the topic title.
      try {
        const searched = await searchTitle(topic.title);
        result = await fetchSummary(searched);
      } catch (err) {
        lastError = err;
      }
    }

    if (!result) {
      failed++;
      console.log(`  ✗ #${topic.id} ${topic.title} — ${lastError?.message || 'lookup failed'}`);
      await sleep(SLEEP_MS);
      continue;
    }

    const keyFacts = extractKeyFacts(result.extract, 5);
    topic.extract = result.extract;
    if (result.sourceUrl && !topic.sourceUrl) topic.sourceUrl = result.sourceUrl;
    topic.keyFacts = keyFacts;
    changed++;
    console.log(`  ✓ #${topic.id} ${topic.title} — extract ${result.extract.length} chars, ${keyFacts.length} key fact(s)`);
    await sleep(SLEEP_MS);
  }

  if (apply && changed > 0) {
    const backup = path.join(path.dirname(TOPICS_PATH), `topics.json.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    fs.copyFileSync(TOPICS_PATH, backup);
    saveTopicsFile(data);
    console.log(`Saved topics.json (backup: ${backup})`);
  } else if (changed > 0) {
    console.log('Dry run: nothing written. Re-run with --apply to save.');
  }

  console.log(`Done: ${changed} enriched, ${failed} failed.`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
