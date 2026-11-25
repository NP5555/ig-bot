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
function pickNextTopic({ topicId = null, requireApproved = true, allowPosted = false, recentCategories = [] } = {}) {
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

  const candidates = data.topics.filter((t) => (!requireApproved || t.approved === true) && !t.posted);
  if (candidates.length === 0) {
    throw new Error(
      requireApproved
        ? 'No unposted approved topics found in topics.json (set "approved": true on topics you want to post).'
        : 'No unposted topics remaining in topics.json.'
    );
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

function markTopicPosted(topicId, postedDate) {
  const data = loadTopicsFile();
  const idx = data.topics.findIndex((t) => Number(t.id) === Number(topicId));
  if (idx === -1) {
    throw new Error(`Topic id ${topicId} not found in topics.json`);
  }
  data.topics[idx].posted = true;
  data.topics[idx].postedDate = postedDate;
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

/**
 * Build up to 5 slide text objects:
 * Slide 1: Hook (question + title)
 * Slides 2..N: Verified facts strictly from summary
 * Final slide: Follow for tomorrow's story
 */
function buildTopicSlides(topic, enriched = null) {
  const facts = enriched && Array.isArray(enriched.facts) && enriched.facts.length >= 3
    ? enriched.facts.slice(0, 3)
    : splitSummaryIntoFacts(topic.summary);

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

function buildSlideSvg(slide, textPosition = 'bottom') {
  const width = 1080;
  const height = 1080;

  const headingLines = slide.heading ? wrapLines(slide.heading, 28) : [];
  const bodyLines = slide.body ? wrapLines(slide.body, 38) : [];

  const labelHeight = slide.label ? 36 : 0;
  const headingHeight = headingLines.length * 54;
  const bodyHeight = bodyLines.length * 44;
  const gap = headingLines.length && bodyLines.length ? 22 : 0;
  const blockHeight = labelHeight + headingHeight + gap + bodyHeight;

  let startY;
  let gradientDef;
  let rectOverlay;

  if (textPosition === 'top') {
    startY = 82;
    gradientDef = `<linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#000000" stop-opacity="0.72"/>
      <stop offset="48%" stop-color="#000000" stop-opacity="0.48"/>
      <stop offset="80%" stop-color="#000000" stop-opacity="0.0"/>
    </linearGradient>`;
    rectOverlay = `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#scrim)"/>`;
  } else if (textPosition === 'center') {
    startY = Math.max(64, Math.round((height - blockHeight) / 2));
    gradientDef = `<radialGradient id="scrim" cx="50%" cy="50%" r="68%">
      <stop offset="0%" stop-color="#000000" stop-opacity="0.68"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.45"/>
    </radialGradient>`;
    rectOverlay = `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#scrim)"/>`;
  } else {
    startY = Math.max(64, height - blockHeight - 86);
    gradientDef = `<linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="25%" stop-color="#000000" stop-opacity="0.0"/>
      <stop offset="65%" stop-color="#000000" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.80"/>
    </linearGradient>`;
    rectOverlay = `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#scrim)"/>`;
  }

  let cursorY = startY;
  const elements = [];

  if (slide.label) {
    elements.push(
      `<text x="540" y="${cursorY + 22}" text-anchor="middle" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="20" font-weight="700" letter-spacing="3" fill="#F4C95D">${escapeXml(slide.label.toUpperCase())}</text>`
    );
    cursorY += labelHeight + 10;
  }

  headingLines.forEach((line, idx) => {
    const y = cursorY + 42 + idx * 54;
    elements.push(
      `<text x="540" y="${y}" text-anchor="middle" font-family="Noto Serif, DejaVu Serif, Georgia, serif" font-size="44" font-weight="700" fill="#FFFFFF" filter="url(#shadow)">${escapeXml(line)}</text>`
    );
  });
  cursorY += headingHeight + gap;

  bodyLines.forEach((line, idx) => {
    const y = cursorY + 32 + idx * 44;
    elements.push(
      `<text x="540" y="${y}" text-anchor="middle" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="31" font-weight="400" fill="#F3F4F6" filter="url(#shadow)">${escapeXml(line)}</text>`
    );
  });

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

async function renderHistorySlide(imageBuffer, slide, textPosition) {
  const svg = buildSlideSvg(slide, textPosition);
  return sharp(imageBuffer)
    .resize(1080, 1080, { fit: 'cover', position: 'centre' })
    .composite([{ input: Buffer.from(svg, 'utf8'), top: 0, left: 0 }])
    .jpeg({ quality: 90, mozjpeg: true })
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
      '',
      'AI-generated illustrations',
    ].join('\n');
  }

  return [
    `${topic.title} — swipe through the story. 📜`,
    '',
    topic.summary,
    '',
    `#History #WorldHistory #HistoryFacts #DidYouKnow ${catTag} #EducationalContent #KhwabGallery`,
    '',
    'AI-generated illustrations',
  ].join('\n');
}

module.exports = {
  TOPICS_PATH,
  loadTopicsFile,
  saveTopicsFile,
  pickNextTopic,
  markTopicPosted,
  splitSummaryIntoFacts,
  buildTopicSlides,
  renderHistorySlide,
  buildTopicCaption,
};
