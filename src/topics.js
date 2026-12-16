const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { wrapLines } = require('./quotes');

const TOPICS_PATH = path.resolve(__dirname, '..', 'topics.json');

function loadTopicsFile() {
  const raw = fs.readFileSync(TOPICS_PATH, 'utf8');
  const data = JSON.parse(raw);
  if (!data || !Array.isArray(data.topics)) {
    throw new Error('topics.json must contain a "topics" array');
  }
  return data;
}

function saveTopicsFile(data) {
  const tmpPath = `${TOPICS_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, TOPICS_PATH);
}

/**
 * Pick the next unposted topic where approved === true.
 * Never picks the same category more than twice in a row and rotates categories.
 */
function pickNextTopic({ topicId = null, requireApproved = true, allowPosted = false, recentCategories = [], today = null, excludeIds = [] } = {}) {
  const data = loadTopicsFile();

  if (topicId !== null && topicId !== undefined) {
    const exact = data.topics.find((t) => Number(t.id) === Number(topicId));
    if (!exact) {
      throw new Error(`Topic id ${topicId} not found in topics.json`);
    }
    if (requireApproved && !exact.approved) {
      throw new Error(`Topic #${exact.id} ("${exact.title}") is not approved yet (approved=false).`);
    }
    if (!allowPosted && exact.posted) {
      throw new Error(`Topic #${exact.id} ("${exact.title}") was already posted on ${exact.postedDate || 'unknown date'}. Pass --force to repost.`);
    }
    return { topic: exact, data };
  }

  const excluded = new Set(excludeIds.map(Number));
  const candidates = data.topics.filter((t) => (
    (!requireApproved || t.approved === true)
    && !t.posted
    && !excluded.has(Number(t.id))
  ));
  if (candidates.length === 0) {
    throw new Error(
      requireApproved
        ? 'No unposted approved topics found in topics.json (set "approved": true on topics you want to post).'
        : 'No unposted topics remaining in topics.json.'
    );
  }

  // B3.7: approved Wikipedia "on this day" suggestions win on their matching date.
  if (today) {
    const datedSuggestion = candidates.find((t) => (
      t.source === 'Wikipedia' && t.onThisDayDate === today && !t.needsReview
    ));
    if (datedSuggestion) return { topic: datedSuggestion, data };
  }

  const lastTwoSame =
    recentCategories.length >= 2 &&
    recentCategories[recentCategories.length - 1] === recentCategories[recentCategories.length - 2]
      ? recentCategories[recentCategories.length - 1]
      : null;

  const lastCategory = recentCategories.length >= 1
    ? recentCategories[recentCategories.length - 1]
    : null;

  // Prefer rotating away from the last category; strictly avoid 3x in a row
  let pool = lastTwoSame
    ? candidates.filter((t) => t.category !== lastTwoSame)
    : candidates;
  if (pool.length === 0) {
    pool = candidates;
  }

  const rotatedPool = lastCategory
    ? pool.filter((t) => t.category !== lastCategory)
    : pool;
  const finalPool = rotatedPool.length > 0 ? rotatedPool : pool;

  return { topic: finalPool[0], data };
}

function setTopicApproval(topicId, approved) {
  const data = loadTopicsFile();
  const topic = data.topics.find((t) => Number(t.id) === Number(topicId));
  if (!topic) throw new Error(`Topic id ${topicId} not found in topics.json`);
  topic.approved = Boolean(approved);
  saveTopicsFile(data);
  return topic;
}

function markTopicPosted(topicId, postedDate, mediaId = null) {
  const data = loadTopicsFile();
  const idx = data.topics.findIndex((t) => Number(t.id) === Number(topicId));
  if (idx === -1) {
    throw new Error(`Topic id ${topicId} not found in topics.json`);
  }
  data.topics[idx].posted = true;
  data.topics[idx].postedDate = postedDate;
  if (mediaId) data.topics[idx].mediaId = String(mediaId);
  saveTopicsFile(data);
  return data.topics[idx];
}

/**
 * Split summary into up to 3 short verified fact lines using ONLY facts in topic.summary.
 */
function splitSummaryIntoFacts(summary) {
  const clean = String(summary || '').replace(/\s+/g, ' ').trim();
  const sentences = clean.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [clean];
  const trimmed = sentences.map((s) => s.trim()).filter(Boolean);

  if (trimmed.length >= 3) {
    return [trimmed[0], trimmed[1], trimmed.slice(2).join(' ')];
  }

  if (trimmed.length === 2) {
    // Split the longer sentence at a natural clause boundary (", and ", "; ", ", ") to fill slides 2-4
    const longerIdx = trimmed[0].length >= trimmed[1].length ? 0 : 1;
    const target = trimmed[longerIdx];
    const clauseMatch = target.match(/^(.{25,}?)(?:,\s+and\s+|;\s+|,\s+which\s+|,\s+when\s+)(.{20,})$/i);
    if (clauseMatch) {
      const partA = clauseMatch[1].trim().replace(/[,;]+$/, '') + '.';
      const partB = clauseMatch[2].trim();
      const capB = partB.charAt(0).toUpperCase() + partB.slice(1);
      return longerIdx === 0 ? [partA, capB, trimmed[1]] : [trimmed[0], partA, capB];
    }
    return [trimmed[0], trimmed[1]];
  }

  return trimmed;
}

const PERSON_NAME_PATTERN = new RegExp(
  [
    // role noun followed by a capitalised name: "astronaut Ken Mattingly"
    '\\b(?:astronaut|cosmonaut|physicist|engineer|astronomer|scientist|researcher|professor|commander|captain|colonel|general|admiral|president|governor|king|queen|emperor|mathematician|biologist|chemist|pilot|inventor|explorer|author|writer|painter|architect|director|founder)\\b\\.?\\s+[A-Z][a-z]+',
    // attribution: "discovered by Robert Weryk"
    '\\b(?:by|from|with|under|named after|led by|replacement for)\\s+[A-Z][a-z]{2,}\\s+[A-Z][a-z]{2,}\\b',
    // honorifics: "Sir Walter Raleigh"
    '\\b(?:Sir|Lord|Dame|Dr\\.|Mr\\.|Mrs\\.|Ms\\.)\\s+[A-Z][a-z]+',
  ].join('|')
);

// Proper nouns that are places, organisations or programme names, not people.
// A name is only treated as a person when two capitalised words sit together
// and neither is accounted for here (or in the topic title).
const SAFE_PROPER_NOUNS = new Set(`
Earth Moon Lunar Solar Sun Mars Jupiter Saturn Venus Mercury Neptune Uranus Pluto
Orbiter Lander Module Command Service Mission Capsule Probe Rover Telescope
Rocket Shuttle Station Satellite Payload Crew
Atlantic Pacific Indian Arctic Southern Ocean Sea Gulf Bay Strait Channel
North South East West Central Upper Lower Great Greater New Old
United States America American Britain British England English Scotland
Ireland Irish Wales France French Germany German Japan Japanese China
Chinese Russia Russian Soviet Union Europe European Asia Asian Africa
African India Pakistan Pakistani Lahore Karachi Islamabad Punjab Sindh
Balochistan Kashmir Bengal Mughal Ottoman Arab Persia Persian Afghan Himalaya
Karakoram Indus Nile Amazon Sahara Gobi Siberia Antarctica Australia Canada
Mexico Brazil Spain Spanish Italy Italian Greece Greek Rome Roman Egypt
Turkey Turkish Iran Iraq Syria Israel Saudi Arabia Bangladesh Nepal
World War Century Age Era Period Project Program Agency
National International Federal Royal Imperial
Apollo Voyager Pioneer Gemini Surveyor Mariner Sputnik Soyuz Artemis
NASA ESA Roscosmos SpaceX Boeing Airbus Navy Army Force Guard
University Institute College Academy Society Museum Library Observatory
Laboratory Corporation Company Group Foundation Trust
Council Committee Congress Parliament Senate Court Government Ministry
Department Service Center Centre Field Park Island Islands Point Cape
Mount Lake River Valley Plateau Desert Coast Border Route Road Bridge
Tower Castle Palace Fort Temple Church Cathedral Mosque
January February March April May June July August September October November December
Internet Twitter Facebook YouTube Wikipedia Wikimedia Google Microsoft Apple IBM
Linux Windows Android Chrome Manhattan Angeles
`.split(/\s+/).map((w) => w.toLowerCase()).filter(Boolean));

const ABBREVIATIONS = [/\bU\.S\./g, /\bU\.K\./g, /\bU\.N\./g, /\bMr\./g, /\bMrs\./g, /\bDr\./g, /\bSt\./g, /\bNo\./g, /\betc\./g, /\bvs\./g];

/**
 * Split prose into sentences without breaking on "U.S." and friends.
 */
function splitSentences(text) {
  let clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const saved = [];
  for (const re of ABBREVIATIONS) {
    clean = clean.replace(re, (match) => {
      const token = `\u0001${saved.length}\u0001`;
      saved.push(match);
      return token;
    });
  }
  const parts = clean.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [];
  return parts
    .map((part) => part.replace(/\u0001(\d+)\u0001/g, (_, i) => saved[Number(i)]).trim())
    .filter(Boolean);
}

/**
 * Brand rule: no real people named on screen or in voiceover. Facts that name
 * someone are dropped rather than rewritten.
 */
function namesRealPerson(sentence, topicTitle = '') {
  const text = String(sentence || '');
  if (PERSON_NAME_PATTERN.test(text)) return true;
  const titleWords = new Set(
    String(topicTitle || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean)
  );
  const isKnown = (word) => {
    const lower = word.toLowerCase();
    return SAFE_PROPER_NOUNS.has(lower) || titleWords.has(lower);
  };
  const words = text.split(/\s+/);
  for (let i = 0; i < words.length - 1; i++) {
    const a = words[i].replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
    const b = words[i + 1].replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
    if (!a || !b) continue;
    if (!/^[A-Z][a-z]{2,}$/.test(a) || !/^[A-Z][a-z]{2,}$/.test(b)) continue;
    // Two capitalised words together, neither recognised: treat as a full name.
    if (!isKnown(a) && !isKnown(b)) return true;
  }
  return false;
}

/**
 * Pull up to `max` clean, self-contained factual sentences from a Wikipedia
 * extract so future topics carry more usable information than a one-line summary.
 */
function extractKeyFacts(extract, max = 5, topicTitle = '') {
  const sentences = splitSentences(extract);
  if (!sentences.length) return [];
  const facts = [];
  for (const raw of sentences) {
    const sentence = raw.trim().replace(/\s+/g, ' ');
    if (sentence.length < 40 || sentence.length > 320) continue;
    if (/[()[\]{}]/.test(sentence)) continue;
    if (/^(may refer to|see also|for other uses)/i.test(sentence)) continue;
    if (/\b(is|was) an? (politician|actor|actress|singer|footballer|cricketer|president|prime minister)\b/i.test(sentence)) continue;
    if (namesRealPerson(sentence, topicTitle)) continue;
    facts.push(sentence);
    if (facts.length >= max) break;
  }
  return facts;
}

/**
 * Build up to 5 slide text objects:
 * Slide 1: Hook (question + title)
 * Slides 2..N: Verified facts strictly from summary
 * Final slide: Follow for tomorrow's story
 */
function buildTopicSlides(topic, enriched = null) {
  const facts = enriched && Array.isArray(enriched.facts) && enriched.facts.length >= 3
    ? enriched.facts.slice(0, 3)
    : (Array.isArray(topic.keyFacts) && topic.keyFacts.length >= 3
      ? topic.keyFacts.slice(0, 3)
      : splitSummaryIntoFacts(topic.summary));

  const hookQuestion = enriched && enriched.hookQuestion
    ? enriched.hookQuestion
    : `What makes ${topic.title} a turning point in history?`;

  const slides = [
    {
      slideIndex: 0,
      label: topic.category,
      heading: topic.title,
      body: hookQuestion,
    },
  ];

  facts.forEach((factText, i) => {
    slides.push({
      slideIndex: i + 1,
      label: `FACT ${i + 1}`,
      heading: '',
      body: factText,
    });
  });

  slides.push({
    slideIndex: 4,
    label: topic.category,
    heading: "Follow for tomorrow's story",
    body: topic.title,
  });

  return slides.slice(0, 5);
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fitTextLines(text, maxChars, maxLines) {
  const source = String(text || '').trim();
  if (!source) return { lines: [], charsPerLine: maxChars };
  let chars = maxChars;
  let lines = wrapLines(source, chars);
  while (lines.length > maxLines && chars < 60) {
    chars += 4;
    lines = wrapLines(source, chars);
  }
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    const last = lines[maxLines - 1];
    lines[maxLines - 1] = last.length > 3 ? `${last.replace(/[.,;:!?-]+\s*$/, '').slice(0, Math.max(3, last.length - 1)).trim()}…` : last;
  }
  return { lines, charsPerLine: chars };
}

function buildSlideSvg(slide, textPosition = 'bottom', options = {}) {
  const width = options.width || 1080;
  const height = options.height || 1080;
  const isHook = slide.slideIndex === 0;
  const cx = Math.round(width / 2);

  const headingLines = slide.heading ? wrapLines(slide.heading, 28) : [];
  // A5: hook uses large text; other slides stay smaller and fit within 3 lines.
  const bodyLines = slide.body ? wrapLines(slide.body, isHook ? 24 : 42) : [];

  const headingFont = 44;
  const bodyFont = isHook ? 52 : 34;
  const bodyLineHeight = isHook ? 62 : 46;
  const labelHeight = slide.label ? 30 : 0;
  const headingHeight = headingLines.length * 54;
  const bodyHeight = bodyLines.length * bodyLineHeight;
  const gap = headingLines.length && bodyLines.length ? 22 : 0;
  const blockHeight = labelHeight + headingHeight + gap + bodyHeight;

  let startY;
  let gradientDef;
  let rectOverlay;

  if (textPosition === 'top') {
    startY = 82;
    gradientDef = `<linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#000000" stop-opacity="0.58"/>
      <stop offset="45%" stop-color="#000000" stop-opacity="0.38"/>
      <stop offset="80%" stop-color="#000000" stop-opacity="0.0"/>
    </linearGradient>`;
    rectOverlay = `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#scrim)"/>`;
  } else if (textPosition === 'center') {
    startY = Math.max(64, Math.round((height - blockHeight) / 2));
    gradientDef = `<radialGradient id="scrim" cx="50%" cy="50%" r="68%">
      <stop offset="0%" stop-color="#000000" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.38"/>
    </radialGradient>`;
    rectOverlay = `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#scrim)"/>`;
  } else {
    startY = Math.max(64, height - blockHeight - (isHook ? 96 : 110));
    gradientDef = `<linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="20%" stop-color="#000000" stop-opacity="0.0"/>
      <stop offset="60%" stop-color="#000000" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.62"/>
    </linearGradient>`;
    rectOverlay = `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#scrim)"/>`;
  }

  let cursorY = startY;
  const elements = [];

  if (slide.label) {
    elements.push(
      `<text x="${cx}" y="${cursorY + 20}" text-anchor="middle" font-family="Inter, Noto Sans, DejaVu Sans, sans-serif" font-size="18" font-weight="700" letter-spacing="3" fill="#F4C95D">${escapeXml(slide.label.toUpperCase())}</text>`
    );
    cursorY += labelHeight + 10;
  }

  headingLines.forEach((line, idx) => {
    const y = cursorY + 42 + idx * 54;
    elements.push(
      `<text x="${cx}" y="${y}" text-anchor="middle" font-family="Inter, Noto Sans, DejaVu Sans, sans-serif" font-size="${headingFont}" font-weight="700" fill="#FFFFFF" filter="url(#shadow)">${escapeXml(line)}</text>`
    );
  });
  cursorY += headingHeight + gap;

  bodyLines.forEach((line, idx) => {
    const y = cursorY + (isHook ? 46 : 34) + idx * bodyLineHeight;
    elements.push(
      `<text x="${cx}" y="${y}" text-anchor="middle" font-family="Inter, Noto Sans, DejaVu Sans, sans-serif" font-size="${bodyFont}" font-weight="${isHook ? 800 : 500}" fill="#FFFFFF" filter="url(#shadow)">${escapeXml(line)}</text>`
    );
  });

  // A5: small counter and page name in the corners at low opacity.
  const pageName = options.pageName ? escapeXml(options.pageName) : '';
  if (pageName) {
    elements.push(
      `<text x="42" y="${height - 38}" font-family="Inter, Noto Sans, DejaVu Sans, sans-serif" font-size="18" fill="#FFFFFF" fill-opacity="0.38">${pageName}</text>`
    );
  }
  if (options.slideNumber && options.totalSlides) {
    elements.push(
      `<text x="${width - 42}" y="${height - 38}" text-anchor="end" font-family="Inter, Noto Sans, DejaVu Sans, sans-serif" font-size="18" fill="#FFFFFF" fill-opacity="0.38">${options.slideNumber}/${options.totalSlides}</text>`
    );
  }

  // A6: recurring series name on slides 1 and 5.
  if (options.seriesName && (slide.slideIndex === 0 || slide.slideIndex === 4)) {
    elements.unshift(
      `<text x="42" y="58" font-family="Inter, Noto Sans, DejaVu Sans, sans-serif" font-size="20" font-weight="700" letter-spacing="2" fill="#F4C95D" fill-opacity="0.62">${escapeXml(options.seriesName.toUpperCase())}</text>`
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    ${gradientDef}
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="120%">
      <feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#000000" flood-opacity="0.85"/>
    </filter>
  </defs>
  ${rectOverlay}
  ${elements.join('\n  ')}
</svg>`;
}

function buildReelCaptionSvg(slide, options = {}) {
  const width = options.width || 1080;
  const height = options.height || 1920;
  const isHook = slide.slideIndex === 0;
  const cx = Math.round(width / 2);

  // Safe zones: keep top 250px and bottom 400px clear of captions/branding.
  const safeTop = 250;
  const safeBottom = height - 400; // 1520 for 1920
  const captionBandTop = Math.round(height * 0.45); // 864
  const captionBandBottom = Math.round(height * 0.65); // 1248
  const bandCenterY = Math.round((captionBandTop + captionBandBottom) / 2);

  // Cap heading+body total to 4 lines (body usually <=3).
  const maxTotalLines = 4;
  let headingMax = slide.heading ? 1 : 0;
  let bodyMax = Math.max(1, maxTotalLines - headingMax);
  if (isHook && slide.heading && slide.body) { headingMax = 1; bodyMax = 3; }

  const heading = fitTextLines(slide.heading || '', 26, headingMax);
  const body = fitTextLines(slide.body || '', isHook ? 22 : 30, bodyMax);

  // Auto-shrink font if text is dense.
  const totalChars = (heading.lines.join(' ') + ' ' + body.lines.join(' ')).trim().length;
  let bodyFont = isHook ? 58 : 46;
  let headingFont = 42;
  let bodyLineHeight = isHook ? 68 : 58;
  let headingLineHeight = 52;
  if (totalChars > 120) { bodyFont -= 4; bodyLineHeight -= 4; }
  if (totalChars > 170) { bodyFont -= 4; bodyLineHeight -= 4; headingFont -= 2; headingLineHeight -= 4; }
  if (body.lines.length >= 3 && !isHook) { bodyFont = Math.min(bodyFont, 42); bodyLineHeight = Math.min(bodyLineHeight, 54); }

  const labelHeight = slide.label ? 28 : 0;
  const headingHeight = heading.lines.length * headingLineHeight;
  const gap = heading.lines.length && body.lines.length ? 18 : 0;
  const bodyHeight = body.lines.length * bodyLineHeight;
  const blockHeight = labelHeight + (labelHeight ? 12 : 0) + headingHeight + gap + bodyHeight;

  // Center the block in the caption band, but clamp inside safe area.
  let startY = Math.round(bandCenterY - blockHeight / 2);
  const minStartY = safeTop + 20;
  const maxStartY = safeBottom - blockHeight - 20;
  startY = Math.max(minStartY, Math.min(maxStartY, startY));

  // Backing box around caption for readability.
  const boxPadX = 54;
  const boxPadY = 28;
  const boxX = 70;
  const boxW = width - 140;
  const boxY = Math.max(safeTop + 8, startY - boxPadY);
  const boxH = Math.min(safeBottom - boxY - 8, blockHeight + boxPadY * 2);
  const boxR = 22;

  const elements = [];
  elements.push(`<rect x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}" rx="${boxR}" ry="${boxR}" fill="#000000" fill-opacity="0.42"/>`);

  let cursorY = startY;
  if (slide.label) {
    elements.push(
      `<text x="${cx}" y="${cursorY + 20}" text-anchor="middle" font-family="Inter, Noto Sans, DejaVu Sans, sans-serif" font-size="20" font-weight="700" letter-spacing="4" fill="#F4C95D">${escapeXml(String(slide.label).toUpperCase())}</text>`
    );
    cursorY += labelHeight + 12;
  }

  heading.lines.forEach((line, idx) => {
    const y = cursorY + headingFont + idx * headingLineHeight;
    elements.push(
      `<text x="${cx}" y="${y}" text-anchor="middle" font-family="Inter, Noto Sans, DejaVu Sans, sans-serif" font-size="${headingFont}" font-weight="700" fill="#FFFFFF" filter="url(#shadow)">${escapeXml(line)}</text>`
    );
  });
  cursorY += headingHeight + gap;

  body.lines.forEach((line, idx) => {
    const y = cursorY + bodyFont + idx * bodyLineHeight;
    elements.push(
      `<text x="${cx}" y="${y}" text-anchor="middle" font-family="Inter, Noto Sans, DejaVu Sans, sans-serif" font-size="${bodyFont}" font-weight="${isHook ? 800 : 600}" fill="#FFFFFF" filter="url(#shadow)">${escapeXml(line)}</text>`
    );
  });

  // Branding outside platform UI zones (top 250 / bottom 400).
  const pageName = options.pageName ? escapeXml(options.pageName) : '';
  if (pageName) {
    elements.push(
      `<text x="64" y="${height - 430}" font-family="Inter, Noto Sans, DejaVu Sans, sans-serif" font-size="24" fill="#FFFFFF" fill-opacity="0.55">${pageName}</text>`
    );
  }

  if (options.seriesName && (slide.slideIndex === 0 || slide.slideIndex === 4)) {
    elements.push(
      `<text x="64" y="290" font-family="Inter, Noto Sans, DejaVu Sans, sans-serif" font-size="24" font-weight="700" letter-spacing="3" fill="#F4C95D" fill-opacity="0.78">${escapeXml(options.seriesName.toUpperCase())}</text>`
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="130%">
      <feDropShadow dx="0" dy="2" stdDeviation="5" flood-color="#000000" flood-opacity="0.85"/>
    </filter>
  </defs>
  ${elements.join('\n  ')}
</svg>`;
}

async function renderHistorySlide(imageBuffer, slide, textPosition, options = {}) {
  const width = options.width || 1080;
  const height = options.height || 1080;
  const svg = buildSlideSvg(slide, textPosition, { ...options, width, height });
  return sharp(imageBuffer)
    .resize(width, height, { fit: 'cover', position: 'centre' })
    .composite([{ input: Buffer.from(svg, 'utf8'), top: 0, left: 0 }])
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();
}

async function renderHistoryBackground(imageBuffer, options = {}) {
  const width = options.width || 1080;
  const height = options.height || 1920;
  return sharp(imageBuffer)
    .resize(width, height, { fit: 'cover', position: 'centre' })
    .jpeg({ quality: 92, mozjpeg: true })
    .toBuffer();
}

async function renderReelCaptionOverlay(slide, options = {}) {
  const width = options.width || 1080;
  const height = options.height || 1920;
  const svg = buildReelCaptionSvg(slide, { ...options, width, height });
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: Buffer.from(svg, 'utf8'), top: 0, left: 0 }])
    .png()
    .toBuffer();
}

function buildTopicCaption(topic, enriched = null) {
  const catTag = '#' + topic.category.replace(/[^a-zA-Z0-9]+/g, '');
  if (enriched && enriched.caption) {
    const tags = enriched.hashtags && enriched.hashtags.length > 0
      ? enriched.hashtags.join(' ')
      : `#History #WorldHistory #HistoryFacts #DidYouKnow ${catTag} #EducationalContent #KhwabGallery`;
    return [
      `${topic.title} — swipe through the story. 📜`,
      '',
      enriched.caption,
      '',
      tags,
    ].join('\n');
  }

  return [
    `${topic.title} — swipe through the story. 📜`,
    '',
    topic.summary,
    '',
    `#History #WorldHistory #HistoryFacts #DidYouKnow ${catTag} #EducationalContent #KhwabGallery`,
  ].join('\n');
}

module.exports = {
  TOPICS_PATH,
  loadTopicsFile,
  saveTopicsFile,
  pickNextTopic,
  setTopicApproval,
  markTopicPosted,
  splitSummaryIntoFacts,
  extractKeyFacts,
  namesRealPerson,
  splitSentences,
  buildTopicSlides,
  buildSlideSvg,
  buildReelCaptionSvg,
  renderHistorySlide,
  renderHistoryBackground,
  renderReelCaptionOverlay,
  buildTopicCaption,
};
