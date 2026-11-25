const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const QUOTES_PATH = path.resolve(__dirname, '..', 'data', 'quotes.json');

function loadQuotes() {
  const raw = fs.readFileSync(QUOTES_PATH, 'utf8');
  const quotes = JSON.parse(raw);
  if (!Array.isArray(quotes) || quotes.length === 0) {
    throw new Error('data/quotes.json must be a non-empty array');
  }
  return quotes;
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Pick `count` unused quotes. When all quotes have been used, resets the pool.
 */
function pickQuotes(count = 3, usedQuoteIds = []) {
  const allQuotes = loadQuotes();
  const usedSet = new Set(usedQuoteIds || []);
  const unused = allQuotes.filter((q) => !usedSet.has(q.id));

  let selected = [];
  let nextUsedIds = [...usedSet];

  if (unused.length >= count) {
    selected = shuffle(unused).slice(0, count);
    nextUsedIds = [...usedSet, ...selected.map((q) => q.id)];
  } else {
    // Use any remaining unused quotes first, then reset pool and fill the rest
    selected = [...unused];
    const selectedIds = new Set(selected.map((q) => q.id));
    const remainingNeeded = count - selected.length;
    const poolAfterReset = shuffle(allQuotes.filter((q) => !selectedIds.has(q.id)));
    const extra = poolAfterReset.slice(0, remainingNeeded);
    selected = [...selected, ...extra];
    nextUsedIds = selected.map((q) => q.id);
  }

  return {
    quotes: selected,
    nextUsedQuoteIds: nextUsedIds,
  };
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapLines(text, maxChars) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ' ' + word;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines;
}

function buildQuoteSvg(quote) {
  const width = 1080;
  const height = 1080;

  const urLines = wrapLines(quote.ur, 28);
  const enLines = wrapLines(quote.en, 42);

  // Noto Nastaliq Urdu needs generous line height for vertical ascenders/descenders
  const urLineHeight = 92;
  const enLineHeight = 42;
  const dividerGap = 44;

  const urBlockHeight = urLines.length * urLineHeight;
  const enBlockHeight = enLines.length * enLineHeight;
  const totalHeight = urBlockHeight + dividerGap + enBlockHeight;

  const startY = Math.round((height - totalHeight) / 2);
  const firstUrBaseline = startY + 58;
  const dividerY = startY + urBlockHeight + 16;
  const firstEnBaseline = dividerY + 46;

  const urTextElements = urLines
    .map((line, idx) => {
      const y = firstUrBaseline + idx * urLineHeight;
      return `<text x="540" y="${y}" text-anchor="middle" direction="rtl" xml:lang="ur" font-family="Noto Nastaliq Urdu" font-size="44" font-weight="400" fill="#FFFFFF" filter="url(#shadow)">${escapeXml(line)}</text>`;
    })
    .join('\n    ');

  const enTextElements = enLines
    .map((line, idx) => {
      const y = firstEnBaseline + idx * enLineHeight;
      return `<text x="540" y="${y}" text-anchor="middle" font-family="Noto Sans, DejaVu Sans, Liberation Sans, sans-serif" font-size="27" font-weight="400" fill="#EAECEF" letter-spacing="0.4" filter="url(#shadow)">${escapeXml(line)}</text>`;
    })
    .join('\n    ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <radialGradient id="vignette" cx="50%" cy="50%" r="72%">
      <stop offset="0%" stop-color="#0A0D14" stop-opacity="0.56"/>
      <stop offset="100%" stop-color="#05070B" stop-opacity="0.72"/>
    </radialGradient>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="120%">
      <feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#000000" flood-opacity="0.75"/>
    </filter>
  </defs>
  <rect x="0" y="0" width="${width}" height="${height}" fill="url(#vignette)"/>
  <rect x="64" y="64" width="${width - 128}" height="${height - 128}" rx="12" fill="none" stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="1.5"/>
  ${urTextElements}
  <line x1="440" y1="${dividerY}" x2="640" y2="${dividerY}" stroke="#FFFFFF" stroke-opacity="0.45" stroke-width="1.5"/>
  ${enTextElements}
</svg>`;
}

async function renderQuoteOnImage(imageBuffer, quote) {
  const svg = buildQuoteSvg(quote);
  const svgBuffer = Buffer.from(svg, 'utf8');

  return sharp(imageBuffer)
    .resize(1080, 1080, { fit: 'cover', position: 'centre' })
    .composite([{ input: svgBuffer, top: 0, left: 0 }])
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();
}

module.exports = {
  QUOTES_PATH,
  loadQuotes,
  pickQuotes,
  wrapLines,
  buildQuoteSvg,
  renderQuoteOnImage,
};
