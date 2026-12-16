const fs = require('fs');
const path = require('path');
const { loadTopicsFile, saveTopicsFile, extractKeyFacts } = require('../src/topics');
const logger = require('../src/logger');

// Channel direction (Dec 2026): modern mysteries, technology and space.
// Every entry is a Wikipedia article title; facts are taken from its extract
// only, so nothing is invented. Ancient/medieval subjects are deliberately
// excluded here except where the story itself is a modern technical mystery.
const CURATED = [
  // Space
  ['Wow! signal', 'Tech & Space'],
  ['Voyager Golden Record', 'Tech & Space'],
  ['Apollo 13', 'Tech & Space'],
  ['Arecibo message', "Oumuamua", 'Tech & Space'],
  ['James Webb Space Telescope', 'Tech & Space'],
  ['Ingenuity (helicopter)', 'Tech & Space'],
  ['Sputnik 1', 'Tech & Space'],
  ['Parker Solar Probe', 'Tech & Space'],
  ['OSIRIS-REx', 'Tech & Space'],
  ['Event Horizon Telescope', 'Tech & Space'],
  ['Fast radio burst', 'Tech & Space'],
  ['Fermi paradox', 'Tech & Space'],
  ['Betelgeuse', 'Tech & Space'],
  ['Luna 3', 'Tech & Space'],

  // Tech / engineering
  ['Kryptos', 'Tech & Space'],
  ['Cicada 3301', 'Modern Mysteries'],
  ['Max Headroom broadcast signal intrusion', 'Modern Mysteries'],
  ['UVB-76', 'Modern Mysteries'],
  ['The Bloop', 'Modern Mysteries'],
  ['Numbers station', 'Modern Mysteries'],
  ['Enigma machine', 'Tech & Space'],
  ['Colossus computer', 'Tech & Space'],
  ['ARPANET', 'Tech & Space'],
  ['Morris worm', 'Tech & Space'],
  ['Year 2000 problem', 'Tech & Space'],
  ['Project Azorian', 'Tech & Space'],
  ['SR-71 Blackbird', 'Tech & Space'],
  ['Concorde', 'Tech & Space'],
  ['Hindenburg disaster', 'Tech & Space'],
  ['Tacoma Narrows Bridge (1940)', 'Tech & Space'],
  ['Chicago Pile-1', 'Tech & Space'],
  ['Large Hadron Collider', 'Tech & Space'],
  ['Svalbard Global Seed Vault', 'Tech & Space'],

  // Modern mysteries / places
  ['Mariana Trench', 'Modern Mysteries'],
  ['Bermuda Triangle', 'Modern Mysteries'],
  ['MV Joyita', 'Modern Mysteries'],
  ['Carroll A. Deering', 'Modern Mysteries'],
  ['Flannan Isles Lighthouse', 'Modern Mysteries'],
  ['Darvaza gas crater', 'Modern Mysteries'],
  ['Aral Sea', 'Modern Mysteries'],
  ['Great Pacific garbage patch', 'Modern Mysteries'],
  ['Tunguska event', 'Modern Mysteries'],
  ['Carrington Event', 'Modern Mysteries'],
  ['774–775 carbon-14 spike', 'Modern Mysteries'],
  ['Radiotrophic fungus', 'Modern Mysteries'],
  ['Voynich manuscript', 'Modern Mysteries'],
  ['Antikythera mechanism', 'Modern Mysteries'],
  ['Nazca Lines', 'Modern Mysteries'],
  ['Roanoke Colony', 'Modern Mysteries'],

  // South Asia (lead niche)
  ['Karakoram Highway', 'Pakistan & Subcontinent'],
  ['Khewra Salt Mine', 'Pakistan & Subcontinent'],
  ['Mohenjo-daro', 'Pakistan & Subcontinent'],
];

const REQUEST_TIMEOUT_MS = 20000;
const USER_AGENT = 'ig-bot/1.0 (ig-bot@khwabgallery.pk)';

function normalizeTitle(title) {
  return String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function entries() {
  const out = [];
  for (const item of CURATED) {
    if (!Array.isArray(item)) continue;
    const title = item[0];
    const category = item[item.length - 1];
    // "Arecibo message", "Oumuamua" style grouped rows keep every middle item.
    for (const candidate of item.slice(0, -1)) out.push({ title: candidate, category });
  }
  return out;
}

function firstSentences(text, count = 2) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const sentences = clean.match(/[^.!?]+[.!?]+/g) || [clean];
  return sentences.slice(0, count).map((s) => s.trim()).join(' ');
}

async function fetchSummary(title) {
  const encoded = encodeURIComponent(String(title).replace(/ /g, '_'));
  const res = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encoded}`, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function rejectReason(data) {
  const extract = String(data.extract || '');
  const description = String(data.description || '');
  if (!extract || extract.length < 200) return 'extract too short';
  if (/may refer to|disambiguation/i.test(extract.slice(0, 200))) return 'disambiguation page';
  if (/^(?:is|was) a (?:politician|actor|actress|singer|footballer|cricketer|president|prime minister)/i.test(description)) {
    return 'person-centric';
  }
  if (/\b(born|is an? (?:living))\b/i.test(description) && !/\b(died|19[0-4][0-9]|18[0-9]{2})\b/i.test(extract)) {
    return 'possibly living person';
  }
  return null;
}

async function main() {
  const dry = process.argv.includes('--dry');
  const data = loadTopicsFile();
  const existing = new Set(data.topics.map((t) => normalizeTitle(t.title)));
  const maxId = data.topics.reduce((max, t) => Math.max(max, Number(t.id) || 0), 0);

  const added = [];
  const skipped = [];
  let nextId = maxId + 1;

  for (const entry of entries()) {
    const key = normalizeTitle(entry.title);
    if (existing.has(key)) {
      skipped.push(`${entry.title} (already in topics.json)`);
      continue;
    }
    try {
      const summary = await fetchSummary(entry.title);
      const reason = rejectReason(summary);
      if (reason) {
        skipped.push(`${entry.title} (${reason})`);
        continue;
      }
      const facts = extractKeyFacts(summary.extract, 5, summary.title || entry.title);
      if (facts.length < 3) {
        skipped.push(`${entry.title} (only ${facts.length} clean fact line(s))`);
        continue;
      }
      added.push({
        id: nextId++,
        title: summary.title || entry.title,
        category: entry.category,
        summary: firstSentences(summary.extract, 2),
        extract: String(summary.extract).replace(/\s+/g, ' ').trim(),
        keyFacts: facts,
        image_prompt: `Cinematic painted illustration about ${summary.title || entry.title}, dramatic light, no people, no text`,
        approved: true,
        posted: false,
        source: 'Wikipedia',
        sourceUrl: summary.content_urls?.desktop?.page || '',
        addedOn: new Date().toISOString().slice(0, 10),
      });
      existing.add(key);
    } catch (err) {
      skipped.push(`${entry.title} (${err.message})`);
    }
  }

  // Newest direction first: pickNextTopic takes the first unposted approved topic.
  data.topics = [...added, ...data.topics];

  logger.info(`Modern topics: added ${added.length}, skipped ${skipped.length}.`);
  for (const s of skipped) logger.info(`  skip: ${s}`);
  for (const t of added) logger.info(`  add #${t.id} [${t.category}] ${t.title} (${t.keyFacts.length} facts)`);

  if (dry) {
    logger.info('--dry: topics.json not written.');
    return { added, skipped };
  }
  saveTopicsFile(data);
  logger.info(`topics.json now has ${data.topics.length} topic(s).`);
  return { added, skipped };
}

if (require.main === module) {
  main().catch((err) => {
    logger.error(err.stack || err.message);
    process.exit(1);
  });
}

module.exports = { main, CURATED };
