const fs = require('fs');
const path = require('path');
const { loadConfig } = require('./config');
const logger = require('./logger');
const { loadTopicsFile } = require('./topics');
const { sendTelegram } = require('./notify');

const ROOT_DIR = path.resolve(__dirname, '..');
const SUGGESTIONS_PATH = path.join(ROOT_DIR, 'data', 'suggestions.json');
const REQUEST_TIMEOUT_MS = 15000;
const MAX_AGE_YEARS = 3;
const DEFAULT_USER_AGENT = 'ig-bot/1.0 (ig-bot@khwabgallery.pk)';

const SENSITIVE_PATTERN = /\b(election|protest|scandal|ceasefire|hostage|assassination|shooting|massacre|terror attack|killed|dies|death of|ongoing war|live updates)\b/i;
const HISTORICAL_MARKER = /\b(battle of|war of|siege of|ancient|medieval|empire|dynasty|revolution|treaty of|discovery of|established in|founded in|(?:1[0-9]{3}|20[0-2][0-9]))\b/i;
const STORY_RICH_PATTERN = /\b(battle|siege|conquest|empire|dynasty|revolution|discovery|invention|expedition|voyage|treasure|mystery|legend|coronation|rebellion|uprising|independence|fall of|rise of|founder|escape|rescue|survival|shipwreck|eruption|plague|gold|salt|silk|trade route|astronom|mathematic|medicine|vaccine|first flight|space|moon|rocket|telescope|printing press|compass|gunpowder)\b/i;
const DRY_PATTERN = /\b(amendment|ordinance|regulation|census|electoral|constituency|bylaw|statute|administrative|district|municipality|road|railway station|postal)\b/i;
const PAKISTAN_PATTERN = /\b(pakistan|lahore|karachi|islamabad|mughal|subcontinent|indus|baloch|sindh|punjab|muslim|islamic|ottoman|arab|persia|afghan|kashmir|bengal)\b/i;
const SCIENCE_PATTERN = /\b(science|scientist|discovery|invent|physics|chemistry|astronom|mathematic|technology|space|medicine|gravity|vaccine)\b/i;
const TECH_SPACE_PATTERN = /\b(spacecraft|satellite|probe|rover|telescope|rocket|orbit|lunar|mars|jupiter|saturn|asteroid|comet|black hole|supernova|cosmic|radiation|nuclear|reactor|computer|algorithm|internet|cipher|encryption|signal|radar|sonar|submarine|aircraft|flight|aviation|laboratory|experiment|engineer|prototype|patent|semiconductor|laser|quantum|dna|genome|virus|bacteria|vaccine|antibiotic|deep sea|trench|volcano|earthquake|meteor|glacier)\b/i;
const MYSTERY_PATTERN = /\b(unsolved|mystery|disappear|vanish|abandon|unexplained|conspiracy|hoax|riddle|cipher|code|encrypted|anonymous|ghost|phantom|legend|anomaly|strange|bizarre|unidentified|unknown|debris|wreck|remains|missing)\b/i;
const MODERN_PATTERN = /\b(19[0-9]{2}|20[0-2][0-9])\b/;

function httpJson(url, headers = {}) {
  return fetch(url, {
    headers: { 'User-Agent': DEFAULT_USER_AGENT, Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).then(async (response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return response.json();
  });
}

function httpText(url, headers = {}) {
  return fetch(url, {
    headers: { 'User-Agent': DEFAULT_USER_AGENT, ...headers },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).then(async (response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return response.text();
  });
}

function normalizeTitle(title) {
  return String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function dateParts(date) {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  return { yyyy, mm, dd };
}

function yesterday(date) {
  return new Date(date.getTime() - 24 * 60 * 60 * 1000);
}

function suggestCategory(title, text) {
  const combined = `${title} ${text || ''}`;
  if (MYSTERY_PATTERN.test(combined)) return 'Modern Mysteries';
  if (PAKISTAN_PATTERN.test(combined)) return 'Pakistan & Subcontinent';
  if (TECH_SPACE_PATTERN.test(combined) || SCIENCE_PATTERN.test(combined)) return 'Tech & Space';
  return 'World History';
}

function underusedCategories() {
  const counts = {};
  for (const topic of loadTopicsFile().topics) {
    if (topic.posted) continue;
    const category = topic.category || 'World History';
    counts[category] = (counts[category] || 0) + 1;
  }
  const values = Object.values(counts);
  const min = values.length ? Math.min(...values) : 0;
  return { counts, min };
}

function addCandidate(map, { title, score, reasons, year = null, text = '', isOnThisDay = false }) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle || cleanTitle.length < 4) return;
  const key = normalizeTitle(cleanTitle);
  const existing = map.get(key);
  if (existing) {
    existing.score += score;
    existing.reasons.push(...reasons);
    existing.isOnThisDay = existing.isOnThisDay || isOnThisDay;
    if (year && (!existing.year || year < existing.year)) existing.year = year;
  } else {
    map.set(key, {
      title: cleanTitle,
      score,
      reasons,
      year,
      text,
      isOnThisDay,
    });
  }
}

async function fetchOnThisDay(date, config) {
  const { mm, dd } = dateParts(date);
  const url = `https://en.wikipedia.org/api/rest_v1/feed/onthisday/events/${mm}/${dd}`;
  const data = await httpJson(url, {
    'User-Agent': `ig-bot/1.0 (${config.trendsContactEmail})`,
  });
  const events = Array.isArray(data.events) ? data.events : [];
  return events.flatMap((event) => (
    Array.isArray(event.pages)
      ? event.pages.map((page) => ({
        title: page.title,
        year: Number(event.year) || null,
        text: event.text || '',
      }))
      : []
  ));
}

async function fetchTopViewed(date, config) {
  const { yyyy, mm, dd } = dateParts(date);
  const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access/${yyyy}/${mm}/${dd}`;
  const data = await httpJson(url, {
    'User-Agent': `ig-bot/1.0 (${config.trendsContactEmail})`,
  });
  const item = Array.isArray(data.items) ? data.items[0] : null;
  return Array.isArray(item?.articles)
    ? item.articles.map((a) => ({ title: a.article?.replace(/_/g, ' ') || '', views: a.views || 0 }))
    : [];
}

function fetchTrendKeywords() {
  return httpText('https://trends.google.com/trending/rss?geo=PK').then((xml) => {
    const titles = [...xml.matchAll(/<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?<\/title>/g)]
      .map((m) => m[1].trim())
      .filter((t) => t && !/^Google Trends/i.test(t));
    return titles.map(normalizeTitle).filter(Boolean);
  });
}

function matchesTrendKeyword(title, keywords) {
  const normalized = normalizeTitle(title);
  return keywords.some((kw) => kw.length > 3 && normalized.includes(kw));
}

async function fetchSummary(title, config) {
  const encoded = encodeURIComponent(String(title).replace(/ /g, '_'));
  const data = await httpJson(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encoded}`,
    { 'User-Agent': `ig-bot/1.0 (${config.trendsContactEmail})` }
  );
  return {
    title: data.title || title,
    extract: data.extract || '',
    description: data.description || '',
    sourceUrl: data.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encoded}`,
    timestamp: data.timestamp || '',
  };
}

function isAmbiguous(summary) {
  const extract = String(summary.extract || '');
  return /may refer to|disambiguation/i.test(extract.slice(0, 200))
    || /^(?:is|was) a (?:politician|actor|actress|singer|footballer|cricketer|president|prime minister)/i.test(summary.description || '');
}

function isLivingPerson(summary) {
  if (!/\b(is a|was born|born in)\b/i.test(summary.description)) return false;
  if (/\b(died|death|191[0-9]|192[0-9]|193[0-9]|194[0-9]|195[0-9]|196[0-9]|197[0-9]|198[0-9]|199[0-9]|200[0-9])\b/i.test(`${summary.description} ${summary.extract}`)) {
    return false;
  }
  return true;
}

function readExistingSuggestions() {
  try {
    const parsed = JSON.parse(fs.readFileSync(SUGGESTIONS_PATH, 'utf8'));
    return Array.isArray(parsed.suggestions) ? parsed.suggestions : [];
  } catch {
    return [];
  }
}

function writeSuggestions(suggestions, generatedAt) {
  fs.mkdirSync(path.dirname(SUGGESTIONS_PATH), { recursive: true });
  const tmp = `${SUGGESTIONS_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ generatedAt, suggestions }, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, SUGGESTIONS_PATH);
}

/**
 * B3: build trending history suggestions. Never posts anything automatically.
 */
async function runTrends() {
  const config = loadConfig({ required: ['CF_ACCOUNT_ID', 'CF_API_TOKEN'] });
  const now = new Date();
  const today = logger.getKarachiDateString(now, config.tz);
  const cutoffYear = now.getUTCFullYear() - MAX_AGE_YEARS;

  const [onThisDayResult, topViewedResult, trendsResult] = await Promise.allSettled([
    fetchOnThisDay(now, config),
    fetchTopViewed(yesterday(now), config),
    fetchTrendKeywords(),
  ]);

  for (const [name, result] of [['on this day', onThisDayResult], ['top viewed', topViewedResult], ['trends', trendsResult]]) {
    if (result.status === 'rejected') logger.warn(`Trend source "${name}" failed: ${result.reason?.message || result.reason}`);
  }

  const onThisDay = onThisDayResult.status === 'fulfilled' ? onThisDayResult.value : [];
  const topViewed = topViewedResult.status === 'fulfilled' ? topViewedResult.value : [];
  const keywords = trendsResult.status === 'fulfilled' ? trendsResult.value : [];
  if (!onThisDay.length && !topViewed.length && !keywords.length) {
    throw new Error('All trend sources failed; no suggestions generated');
  }

  const { counts, min } = underusedCategories();
  const candidates = new Map();

  for (const item of onThisDay) {
    const year = item.year;
    if (year && year > cutoffYear) continue;
    if (!year && SENSITIVE_PATTERN.test(item.text) && !HISTORICAL_MARKER.test(item.title)) continue;
    addCandidate(candidates, {
      title: item.title,
      score: 3,
      reasons: ['on-this-day'],
      year,
      text: item.text,
      isOnThisDay: true,
    });
  }

  const topTitles = new Set(topViewed.slice(0, 100).map((a) => normalizeTitle(a.title)));
  for (const article of topViewed.slice(0, 100)) {
    if (!article.title || normalizeTitle(article.title).length < 4) continue;
    if (SENSITIVE_PATTERN.test(article.title) && !HISTORICAL_MARKER.test(article.title)) continue;
    addCandidate(candidates, {
      title: article.title,
      score: 2,
      reasons: ['top-viewed'],
    });
  }

  const scored = [...candidates.values()];
  for (const candidate of scored) {
    if (matchesTrendKeyword(candidate.title, keywords)) {
      candidate.score += 2;
      candidate.reasons.push('trend-keyword');
    }
    const storyText = `${candidate.title} ${candidate.text}`;
    if (STORY_RICH_PATTERN.test(storyText)) {
      candidate.score += 2;
      candidate.reasons.push('story-rich');
    } else if (DRY_PATTERN.test(storyText)) {
      candidate.score -= 1;
      candidate.reasons.push('dry-topic');
    }
    // Channel direction: modern mysteries, technology and space. Pre-modern
    // topics are still allowed but must out-score a modern one to win.
    if (TECH_SPACE_PATTERN.test(storyText)) {
      candidate.score += 2;
      candidate.reasons.push('tech-space');
    }
    if (MYSTERY_PATTERN.test(storyText)) {
      candidate.score += 2;
      candidate.reasons.push('mystery');
    }
    const eraYear = Number(candidate.year) || Number((storyText.match(MODERN_PATTERN) || [])[0]) || null;
    candidate.eraYear = eraYear;
    if (eraYear && eraYear >= 1800) {
      candidate.score += 3;
      candidate.reasons.push('modern-era');
    } else if (eraYear && eraYear < 1600) {
      candidate.score -= 3;
      candidate.reasons.push('pre-modern');
    }
    if (PAKISTAN_PATTERN.test(storyText)) {
      // REELS_PLAYBOOK: lead niche is South Asia / the Muslim world.
      candidate.score += 3;
      candidate.reasons.push('pakistan-link');
    }
    const category = suggestCategory(candidate.title, candidate.text);
    candidate.category = category;
    if (counts[category] !== undefined && counts[category] <= min) {
      candidate.score += 1;
      candidate.reasons.push('underused-category');
    }
  }

  scored.sort((a, b) => b.score - a.score || normalizeTitle(a.title).localeCompare(normalizeTitle(b.title)));

  const shortlist = [];
  for (const candidate of scored.slice(0, 15)) {
    try {
      const summary = await fetchSummary(candidate.title, config);
      if (!summary.extract || summary.extract.length < 200 || isAmbiguous(summary) || isLivingPerson(summary)) {
        shortlist.push({ ...candidate, summary, needsReview: true });
        continue;
      }
      if (candidate.eraYear && candidate.eraYear >= now.getUTCFullYear() - 1) continue;
      shortlist.push({ ...candidate, summary, needsReview: false });
    } catch (err) {
      logger.warn(`Summary lookup failed for "${candidate.title}": ${err.message}`);
    }
    if (shortlist.filter((s) => !s.needsReview).length >= 5) break;
  }

  const approvedReady = shortlist.filter((s) => !s.needsReview).slice(0, 5);
  const reviewOnly = shortlist.filter((s) => s.needsReview).slice(0, 5 - approvedReady.length);
  const chosen = [...approvedReady, ...reviewOnly];

  const existing = readExistingSuggestions()
    .filter((s) => s.approved || s.copiedToTopics)
    .slice(-20);
  const suggestions = chosen.map((candidate, index) => ({
    id: `S-${today.replace(/-/g, '')}-${String(index + 1).padStart(2, '0')}`,
    title: candidate.summary?.title || candidate.title,
    extract: candidate.summary?.extract || candidate.text || '',
    sourceUrl: candidate.summary?.sourceUrl || '',
    score: candidate.score,
    reasons: candidate.reasons,
    category: candidate.category || suggestCategory(candidate.title, candidate.text),
    onThisDayDate: candidate.isOnThisDay ? today : null,
    needsReview: Boolean(candidate.needsReview),
    approved: false,
    suggestedOn: today,
  }));

  writeSuggestions(suggestions, new Date().toISOString());
  logger.info(`Trend finder wrote ${suggestions.length} suggestion(s) to data/suggestions.json.`);

  const lines = suggestions.map((s) => (
    `${s.id}. ${s.title}${s.needsReview ? ' (needs review)' : ''} — score ${s.score}`
  ));
  await sendTelegram(
    `ig-bot trending history suggestions for ${today}:\n${lines.join('\n')}\nApprove with: node scripts/approve.js <id>`,
    config
  );

  // REELS_PLAYBOOK topic supply: keep 30+ approved topics buffered.
  const ready = loadTopicsFile().topics.filter((t) => t.approved && !t.posted).length;
  if (ready < 14) {
    await sendTelegram(
      `ig-bot ALERT: only ${ready} approved unposted topic(s) left. Approve suggestions or add topics.`,
      config
    );
    logger.warn(`Topic buffer low: ${ready} approved unposted topic(s).`);
  }

  return suggestions;
}

if (require.main === module) {
  runTrends().catch((err) => {
    logger.error(`Trend finder failed: ${err.stack || err.message}`);
    process.exit(1);
  });
}

module.exports = {
  SUGGESTIONS_PATH,
  runTrends,
};
