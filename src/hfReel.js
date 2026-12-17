// Builds a HyperFrames (HTML -> video) reel project from a topic and its copy.
// The rendered MP4 is posted through the existing Instagram pipeline.

const fs = require('fs');
const path = require('path');

const WIDTH = 1080;
const HEIGHT = 1920;

const PALETTE_SETS = [
  { glow: '227, 168, 59', accent: '#e3a83b', soft: '#7fa6a0' },
  { glow: '201, 124, 74', accent: '#d98c4a', soft: '#8fb3a8' },
  { glow: '127, 166, 160', accent: '#e0b04b', soft: '#6f9a94' },
  { glow: '190, 150, 95', accent: '#e8c06a', soft: '#a58f6b' },
  { glow: '120, 150, 170', accent: '#d9b45a', soft: '#7d9ea8' },
  { glow: '165, 120, 140', accent: '#e0a35f', soft: '#a08a95' },
];

function paletteFor(topic) {
  return PALETTE_SETS[(Number(topic.id) || 0) % PALETTE_SETS.length];
}

const PALETTES = PALETTE_SETS;

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function words(text) {
  return String(text || '').trim().split(/\s+/).filter(Boolean);
}

function splitCaption(text, maxWords = 10) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const all = words(clean);
  if (all.length <= maxWords) return [clean];

  // Prefer a real clause boundary (comma, semicolon, dash) near the middle so
  // the second caption is a phrase, not a dangling fragment.
  const mid = all.length / 2;
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 1; i < all.length - 1; i++) {
    if (!/[,;:\u2014-]$/.test(all[i])) continue;
    const dist = Math.abs(i - mid);
    if (dist < bestDist) { bestDist = dist; bestIdx = i; }
  }
  if (bestIdx > 0 && Math.abs(bestIdx - mid) <= maxWords / 2) {
    const first = all.slice(0, bestIdx + 1).join(' ').replace(/[,;:\u2014-]+$/, '');
    const second = all.slice(bestIdx + 1).join(' ');
    if (first && second) return [first, second];
  }

  // Otherwise split on a word boundary near the middle, but never leave the
  // first caption hanging on a connector ("... back to Earth for").
  const CONNECTORS = new Set([
    'for', 'the', 'a', 'an', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at',
    'by', 'with', 'from', 'as', 'into', 'that', 'which', 'its', 'their', 'his',
    'her', 'our', 'your', 'my', 'than', 'then', 'when', 'while', 'before', 'after',
  ]);
  let best = -1;
  let bestScore = Infinity;
  for (let i = 2; i <= all.length - 2; i++) {
    const prev = all[i - 1].replace(/[^A-Za-z'-]/g, '').toLowerCase();
    if (CONNECTORS.has(prev)) continue;
    if (/^[,;:.\u2014-]/.test(all[i])) continue;
    const score = Math.abs(i - mid);
    if (score < bestScore) { bestScore = score; best = i; }
  }
  if (best > 0) return [all.slice(0, best).join(' '), all.slice(best).join(' ')];
  let split = Math.ceil(all.length / 2);
  while (split < all.length - 1 && /^[,;:.\u2014-]/.test(all[split])) split++;
  return [all.slice(0, split).join(' '), all.slice(split).join(' ')];
}

const KEYWORD_STOPWORDS = new Set([
  'about', 'after', 'against', 'because', 'before', 'between', 'during', 'however',
  'including', 'instead', 'through', 'without', 'which', 'their', 'there', 'these',
  'those', 'would', 'could', 'should', 'first', 'second', 'third', 'later', 'today',
  'other', 'where', 'while', 'under', 'often', 'simply', 'called', 'known', 'became',
  'become', 'referred', 'usually', 'around', 'almost', 'nearly', 'still', 'began',
  'artificial', 'average', 'organic', 'primary', 'expected', 'typical', 'typically',
  'modern', 'several', 'various', 'entire', 'simply', 'rather', 'quite',
]);

function keywordFor(slide, index, topicTitle = '') {
  const body = String(slide.body || '');
  // The year already sits in the top-right badge, so it never becomes the headline.
  const titleWords = new Set(words(topicTitle).map((w) => w.toLowerCase()));
  const candidates = words(body)
    .map((w) => w.replace(/[^A-Za-z-]/g, ''))
    .filter((w) => w.length >= 6 && !KEYWORD_STOPWORDS.has(w.toLowerCase()) && !titleWords.has(w.toLowerCase()));
  if (!candidates.length) return `PART ${index + 1}`;
  // Nouns read better as headlines than verbs or month names.
  const MONTHS = /^(january|february|march|april|may|june|july|august|september|october|november|december)$/i;
  const nouns = candidates.filter((w) => !MONTHS.test(w) && !/(?:ed|ing)$/i.test(w));
  const pool = nouns.length ? nouns : candidates;
  // Longest distinctive word reads as a headline and varies act to act.
  pool.sort((a, b) => b.length - a.length);
  return pool[0].toUpperCase();
}

function shortTitle(title, max = 32) {
  const clean = String(title || '').split(':')[0].trim();
  const w = words(clean);
  let out = [];
  for (const word of w) {
    if (words(out.concat(word).join(' ')).join(' ').length > max) break;
    out.push(word);
  }
  return (out.join(' ') || clean).toUpperCase();
}

const LATTICE = (id) => `
    <svg class="${id}-lattice" viewBox="0 0 1080 1920" preserveAspectRatio="xMidYMid slice" aria-hidden="true" data-layout-ignore>
      <defs>
        <pattern id="${id}-pat" width="180" height="180" patternUnits="userSpaceOnUse">
          <g fill="none" stroke="#7fa6a0" stroke-width="1" opacity="0.16">
            <rect x="35" y="35" width="110" height="110" />
            <rect x="35" y="35" width="110" height="110" transform="rotate(45 90 90)" />
            <circle cx="90" cy="90" r="78" />
          </g>
        </pattern>
      </defs>
      <rect width="1080" height="1920" fill="url(#${id}-pat)" />
    </svg>`;

const MOTIFS = {
  square: (id) => ({
    html: `
    <svg class="${id}-motif" viewBox="0 0 320 320" aria-hidden="true" data-layout-ignore>
      <rect id="${id}-inner" x="40" y="40" width="160" height="160" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
      <rect id="${id}-r1" x="40" y="40" width="120" height="160" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
      <rect id="${id}-r2" x="40" y="40" width="160" height="120" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
      <rect id="${id}-outer" class="soft" x="40" y="40" width="240" height="240" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
    </svg>`,
    js: `
    tl.fromTo("#${id}-inner", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 0.9, ease: "power2.inOut" }, 0.15);
    tl.fromTo("#${id}-r1", { x: 0, strokeDashoffset: 100 }, { x: 120, strokeDashoffset: 0, duration: 0.7, ease: "power3.inOut" }, 1.0);
    tl.fromTo("#${id}-r2", { y: 0, strokeDashoffset: 100 }, { y: 120, strokeDashoffset: 0, duration: 0.7, ease: "power3.inOut" }, 1.35);
    tl.fromTo("#${id}-outer", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 0.9, ease: "power2.inOut" }, 2.0);`,
  }),
  arches: (id) => ({
    html: `
    <svg class="${id}-motif" viewBox="0 0 840 380" aria-hidden="true" data-layout-ignore>
      <path id="${id}-a1" class="gold" d="M 40 360 L 40 190 A 80 80 0 0 1 200 190 L 200 360" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
      <path id="${id}-a2" d="M 280 360 L 280 160 A 100 100 0 0 1 480 160 L 480 360" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
      <path id="${id}-a3" d="M 560 360 L 560 200 A 70 70 0 0 1 700 200 L 700 360" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
      <path id="${id}-ground" d="M 0 360 L 840 360" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
    </svg>`,
    js: `
    tl.fromTo("#${id}-ground", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 0.8, ease: "power2.inOut" }, 0.1);
    tl.fromTo("#${id}-a1", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 0.9, ease: "power2.inOut" }, 0.25);
    tl.fromTo("#${id}-a2", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 1, ease: "power2.inOut" }, 0.45);
    tl.fromTo("#${id}-a3", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 0.9, ease: "power2.inOut" }, 0.65);`,
  }),
  book: (id) => ({
    html: `
    <svg class="${id}-motif book" viewBox="0 0 720 420" aria-hidden="true" data-layout-ignore>
      <path id="${id}-left" d="M 360 70 L 40 120 L 40 330 L 360 380 Z" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
      <path id="${id}-right" d="M 360 70 L 680 120 L 680 330 L 360 380 Z" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
      <path id="${id}-spine" class="gold" d="M 360 70 L 360 380" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
      <line class="ink-line" x1="90" y1="170" x2="310" y2="150" />
      <line class="ink-line" x1="90" y1="205" x2="310" y2="185" />
      <line class="ink-line" x1="90" y1="240" x2="310" y2="220" />
      <line class="ink-line" x1="410" y1="150" x2="630" y2="170" />
      <line class="ink-line" x1="410" y1="185" x2="630" y2="205" />
      <line class="ink-line" x1="410" y1="220" x2="630" y2="240" />
    </svg>`,
    js: `
    tl.fromTo("#${id}-left", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 0.9, ease: "power2.inOut" }, 0.2);
    tl.fromTo("#${id}-right", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 0.9, ease: "power2.inOut" }, 0.4);
    tl.fromTo("#${id}-spine", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 0.5, ease: "power2.inOut" }, 0.6);
    tl.fromTo(".${id}-motif .ink-line", { opacity: 0, x: -14 }, { opacity: 1, x: 0, duration: 0.3, stagger: 0.08, ease: "power2.out" }, 1.2);`,
  }),
  orbit: (id) => ({
    html: `
    <svg class="${id}-motif orbit" viewBox="0 0 900 500" aria-hidden="true" data-layout-ignore>
      <ellipse id="${id}-ellipse" cx="450" cy="250" rx="400" ry="140" transform="rotate(-16 450 250)" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
      <circle id="${id}-earth" class="earth" cx="450" cy="250" r="46" opacity="0" />
      <circle id="${id}-moon" class="moon" cx="830" cy="120" r="14" opacity="0" />
    </svg>`,
    js: `
    tl.fromTo("#${id}-ellipse", { strokeDashoffset: 100, rotate: -22 }, { strokeDashoffset: 0, rotate: -16, duration: 1.1, ease: "power2.inOut", transformOrigin: "50% 50%" }, 0.2);
    tl.fromTo("#${id}-earth", { opacity: 0, scale: 0 }, { opacity: 1, scale: 1, duration: 0.5, ease: "back.out(1.8)", transformOrigin: "50% 50%" }, 0.9);
    tl.fromTo("#${id}-moon", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 1.3);`,
  }),
  star: (id) => ({
    html: `
    <svg class="${id}-motif star" viewBox="0 0 260 260" aria-hidden="true" data-layout-ignore>
      <rect id="${id}-sq1" x="20" y="20" width="220" height="220" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
      <rect id="${id}-sq2" x="20" y="20" width="220" height="220" transform="rotate(45 130 130)" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
      <circle id="${id}-dot" cx="130" cy="130" r="6" opacity="0" />
    </svg>`,
    js: `
    tl.fromTo("#${id}-sq1", { strokeDashoffset: 100, rotate: -45 }, { strokeDashoffset: 0, rotate: 0, duration: 1.1, ease: "power2.inOut", transformOrigin: "50% 50%" }, 0.15);
    tl.fromTo("#${id}-sq2", { strokeDashoffset: 100, rotate: 45 }, { strokeDashoffset: 0, rotate: 90, duration: 1.1, ease: "power2.inOut", transformOrigin: "50% 50%" }, 0.4);
    tl.fromTo("#${id}-dot", { opacity: 0, scale: 0 }, { opacity: 1, scale: 1, duration: 0.4, ease: "back.out(2)", transformOrigin: "50% 50%" }, 1.3);`,
  }),
};

const MOTIF_ORDER = ['square', 'arches', 'book', 'orbit', 'star'];

function captionGroup(id, text, start, duration, accentWord) {
  const ws = words(text).map((w) => {
    const accent = accentWord && w.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() === accentWord.toLowerCase();
    return `<span class="w${accent ? ' accent' : ''}">${escapeHtml(w)}</span>`;
  }).join(' ');
  return `
    <div id="${id}" class="clip cap" data-start="${start.toFixed(2)}" data-duration="${duration.toFixed(2)}" data-track-index="2">
      <div class="cap-inner">${ws}</div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Code-drawn scenes: the artwork is generated from numbers, not from an image
// API. Each category gets its own animated vocabulary, seeded by topic id so
// two reels never look identical.
// ---------------------------------------------------------------------------

function scenePrng(seed) {
  let state = (Number(seed) || 1) >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function sceneCss(id, palette) {
  return `
    .${id}-scene {
      position: absolute; inset: 0; width: 100%; height: 100%;
      -webkit-mask-image: linear-gradient(180deg, #000 0%, #000 54%, rgba(0,0,0,0.55) 68%, rgba(0,0,0,0) 84%);
      mask-image: linear-gradient(180deg, #000 0%, #000 54%, rgba(0,0,0,0.55) 68%, rgba(0,0,0,0) 84%);
    }
    .${id}-scene .star { fill: #f4ecdc; }
    .${id}-scene .orbit { fill: none; stroke: ${palette.soft}; stroke-width: 2; opacity: 0.75; }
    .${id}-scene .planet { fill: none; stroke: ${palette.accent}; stroke-width: 2.5; opacity: 0.6; }
    .${id}-scene .sat { fill: ${palette.accent}; }
    .${id}-scene .comet { stroke: ${palette.accent}; stroke-width: 2; opacity: 0; }
    .${id}-scene .grid { stroke: ${palette.soft}; stroke-width: 1; opacity: 0.16; }
    .${id}-scene .node { fill: ${palette.accent}; opacity: 0.75; }
    .${id}-scene .pulse { fill: ${palette.accent}; opacity: 0.5; }
    .${id}-scene .hex { fill: none; stroke: ${palette.soft}; stroke-width: 2; opacity: 0.45; }
    .${id}-scene .ring { fill: none; stroke: ${palette.soft}; stroke-width: 1.6; opacity: 0.5; }
    .${id}-scene .particle { fill: ${palette.accent}; opacity: 0.5; }
    .${id}-scene .dune { fill: none; stroke: ${palette.soft}; stroke-width: 1.6; opacity: 0.4; }
    .${id}-scene .arch { fill: none; stroke: ${palette.accent}; stroke-width: 2.4; opacity: 0.55; }
  `;
}

function spaceScene(id, palette, rand) {
  const stars = Array.from({ length: 54 }, () => {
    const x = (40 + rand() * 1000).toFixed(0);
    const y = (60 + rand() * 860).toFixed(0);
    const r = (0.8 + rand() * 1.9).toFixed(1);
    const o = (0.25 + rand() * 0.65).toFixed(2);
    return `<circle class="star" cx="${x}" cy="${y}" r="${r}" opacity="${o}" />`;
  }).join('');

  return {
    html: `<svg class="${id}-scene" viewBox="0 0 1080 1920" preserveAspectRatio="xMidYMid slice" aria-hidden="true" data-layout-ignore>
      <g>${stars}</g>
      <ellipse class="orbit" id="${id}-orbit" cx="540" cy="700" rx="420" ry="148" transform="rotate(-14 540 700)" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
      <circle class="planet" id="${id}-planet" cx="540" cy="700" r="132" />
      <circle class="sat" id="${id}-sat" cx="946" cy="600" r="9" />
      <line class="comet" id="${id}-comet" x1="0" y1="0" x2="190" y2="96" />
    </svg>`,
    css: sceneCss(id, palette),
    js: `
    tl.fromTo(".${id}-scene .star", { opacity: 0, scale: 0.4 }, { opacity: 1, scale: 1, duration: 1.1, stagger: { each: 0.012, from: "random" }, ease: "power1.out", transformOrigin: "50% 50%" }, 0.05);
    tl.fromTo("#${id}-orbit", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 1.6, ease: "power2.inOut" }, 0.15);
    tl.fromTo("#${id}-planet", { opacity: 0, scale: 0.82 }, { opacity: 0.6, scale: 1, duration: 1.2, ease: "power2.out", transformOrigin: "540px 700px" }, 0.35);
    tl.fromTo("#${id}-sat", { opacity: 0, x: -400, y: 30 }, { opacity: 1, x: 400, y: -30, duration: 6, ease: "none" }, 0.5);
    tl.fromTo("#${id}-comet", { opacity: 0, x: -260, y: -120 }, { opacity: 0.9, x: 1180, y: 420, duration: 1.5, ease: "power2.in" }, 1.4);
    tl.to("#${id}-comet", { opacity: 0, duration: 0.3 }, 2.75);`,
  };
}

function techScene(id, palette, rand) {
  const verticals = [140, 280, 420, 540, 660, 800, 940]
    .map((x) => `<line class="grid" x1="${x}" y1="120" x2="${x}" y2="1040" />`).join('');
  const horizontals = [200, 340, 480, 620, 760, 900, 1040]
    .map((y) => `<line class="grid" x1="80" y1="${y}" x2="1000" y2="${y}" />`).join('');
  const nodes = Array.from({ length: 16 }, () => {
    const x = [140, 280, 420, 540, 660, 800, 940][Math.floor(rand() * 7)];
    const y = [200, 340, 480, 620, 760, 900, 1040][Math.floor(rand() * 7)];
    return `<circle class="node" cx="${x}" cy="${y}" r="${(2.5 + rand() * 2.5).toFixed(1)}" />`;
  }).join('');
  const pulses = Array.from({ length: 5 }, (_, i) => {
    const y = [200, 340, 480, 620, 760][i];
    return `<rect class="pulse" id="${id}-pulse${i}" x="80" y="${y - 1.5}" width="120" height="3" />`;
  }).join('');

  return {
    html: `<svg class="${id}-scene" viewBox="0 0 1080 1920" preserveAspectRatio="xMidYMid slice" aria-hidden="true" data-layout-ignore>
      <g>${verticals}${horizontals}${nodes}</g>
      ${pulses}
      <path class="hex" id="${id}-hex" d="M 540 430 L 700 522 L 700 706 L 540 798 L 380 706 L 380 522 Z" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
    </svg>`,
    css: sceneCss(id, palette),
    js: `
    tl.fromTo(".${id}-scene .grid", { opacity: 0 }, { opacity: 0.16, duration: 1, stagger: 0.03, ease: "power1.out" }, 0.05);
    tl.fromTo(".${id}-scene .node", { opacity: 0, scale: 0 }, { opacity: 0.75, scale: 1, duration: 0.5, stagger: 0.04, ease: "back.out(2)", transformOrigin: "50% 50%" }, 0.3);
    tl.fromTo("#${id}-hex", { strokeDashoffset: 100, rotate: -30 }, { strokeDashoffset: 0, rotate: 0, duration: 1.4, ease: "power2.inOut", transformOrigin: "540px 614px" }, 0.4);
    tl.to("#${id}-hex", { rotate: 12, duration: 4.5, ease: "none", transformOrigin: "540px 614px" }, 1.8);
    ${[0, 1, 2, 3, 4].map((i) => `tl.fromTo("#${id}-pulse${i}", { x: -160, opacity: 0 }, { x: 900, opacity: 0.55, duration: 1.6, ease: "none" }, ${(0.6 + i * 0.7).toFixed(1)});`).join('\n    ')}`,
  };
}

function mysteryScene(id, palette, rand) {
  const rings = [130, 205, 280, 355, 430]
    .map((r, i) => `<circle class="ring" id="${id}-ring${i}" cx="540" cy="640" r="${r}" pathLength="100" stroke-dasharray="${(i % 2 ? '3 7' : '100')}" stroke-dashoffset="${i % 2 ? 0 : 100}" />`)
    .join('');
  const particles = Array.from({ length: 26 }, () => {
    const x = (100 + rand() * 880).toFixed(0);
    const y = (240 + rand() * 780).toFixed(0);
    const r = (1 + rand() * 2.2).toFixed(1);
    return `<circle class="particle" cx="${x}" cy="${y}" r="${r}" />`;
  }).join('');

  return {
    html: `<svg class="${id}-scene" viewBox="0 0 1080 1920" preserveAspectRatio="xMidYMid slice" aria-hidden="true" data-layout-ignore>
      ${rings}
      <g>${particles}</g>
    </svg>`,
    css: sceneCss(id, palette),
    js: `
    tl.fromTo(".${id}-scene .ring", { opacity: 0, scale: 0.86 }, { opacity: 0.66, scale: 1, duration: 1.2, stagger: 0.12, ease: "power2.out", transformOrigin: "540px 640px" }, 0.1);
    tl.to(".${id}-scene .ring", { scale: 1.06, opacity: 0.42, duration: 5, ease: "sine.inOut", transformOrigin: "540px 640px", stagger: 0.08 }, 1.4);
    tl.fromTo(".${id}-scene .particle", { opacity: 0, y: 40 }, { opacity: 0.5, y: -60, duration: 5.5, ease: "none", stagger: { each: 0.05, from: "random" } }, 0.2);`,
  };
}

function heritageScene(id, palette, rand) {
  const arches = [300, 540, 780]
    .map((x, i) => `<path class="arch" id="${id}-arch${i}" d="M ${x - 90} 900 L ${x - 90} 700 A 90 90 0 0 1 ${x + 90} 700 L ${x + 90} 900" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />`)
    .join('');
  const dunes = [980, 1030, 1080]
    .map((y, i) => `<path class="dune" id="${id}-dune${i}" d="M 0 ${y} Q 300 ${y - 60 - i * 10} 540 ${y} T 1080 ${y - 20}" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />`)
    .join('');
  const dots = Array.from({ length: 18 }, () => {
    const x = (120 + rand() * 840).toFixed(0);
    const y = (300 + rand() * 480).toFixed(0);
    return `<circle class="particle" cx="${x}" cy="${y}" r="${(1.2 + rand() * 1.6).toFixed(1)}" />`;
  }).join('');

  return {
    html: `<svg class="${id}-scene" viewBox="0 0 1080 1920" preserveAspectRatio="xMidYMid slice" aria-hidden="true" data-layout-ignore>
      <g>${dots}</g>
      ${arches}
      ${dunes}
    </svg>`,
    css: sceneCss(id, palette),
    js: `
    tl.fromTo(".${id}-scene .particle", { opacity: 0 }, { opacity: 0.45, duration: 1.2, stagger: 0.04 }, 0.1);
    tl.fromTo(".${id}-scene .arch", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 1.1, stagger: 0.15, ease: "power2.inOut" }, 0.25);
    tl.fromTo(".${id}-scene .dune", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 1.3, stagger: 0.12, ease: "power2.inOut" }, 0.5);`,
  };
}

// Every act gets a different drawing, but the vocabulary stays inside the
// category's world: space reels mix orbits, grids and sonar rings, heritage
// reels keep their arches.
const SCENE_ORDER = [
  { match: /space|science/i, scenes: [spaceScene, techScene, mysteryScene, spaceScene, mysteryScene] },
  { match: /tech/i, scenes: [techScene, mysteryScene, spaceScene, techScene, spaceScene] },
  { match: /myster/i, scenes: [mysteryScene, spaceScene, techScene, mysteryScene, spaceScene] },
];

function sceneFor(category, id, palette, seed, actIndex = 0) {
  const rand = scenePrng(seed);
  const cat = String(category || '');
  const slot = ((actIndex % 5) + 5) % 5;
  const order = SCENE_ORDER.find((entry) => entry.match.test(cat));
  const builder = order ? order.scenes[slot] : [heritageScene, mysteryScene, techScene, heritageScene, mysteryScene][slot];
  return builder(id, palette, rand);
}

function actCss(id, palette) {
  return `
    #root {
      position: absolute; inset: 0; overflow: hidden;
      background: #0a1416; color: #f4ecdc; font-family: Inter, sans-serif;
    }
    .${id}-lattice { position: absolute; inset: -240px; width: calc(100% + 480px); height: calc(100% + 480px); opacity: 0.5; }
    .${id}-glow {
      position: absolute; inset: 0;
      background: radial-gradient(ellipse 64% 42% at 50% 30%, rgba(${palette.glow}, 0.15), rgba(10, 20, 22, 0) 70%);
    }
    .${id}-bg {
      position: absolute; left: -6%; top: -6%; width: 112%; height: 112%;
      object-fit: cover; transform-origin: 50% 50%;
    }
    /* Artwork stays visible up top; the lower half is always darkened so the
       copy is readable whatever the generated image turns out to be. */
    .${id}-scrim {
      position: absolute; inset: 0;
      background: linear-gradient(180deg,
        rgba(10,20,22,0.66) 0%,
        rgba(10,20,22,0.18) 18%,
        rgba(10,20,22,0.04) 34%,
        rgba(10,20,22,0.42) 52%,
        rgba(10,20,22,0.86) 66%,
        rgba(10,20,22,0.97) 78%,
        #0a1416 100%);
    }
    .${id}-label {
      position: absolute; left: 96px; top: 126px;
      font: 700 24px Inter, sans-serif; letter-spacing: 0.38em;
      color: rgba(244,236,220,0.72); text-transform: uppercase;
    }
    .${id}-year-badge {
      position: absolute; right: 96px; top: 118px; text-align: right;
      font: 800 40px Montserrat, Inter, sans-serif; letter-spacing: 0.06em;
      color: ${palette.accent};
    }
    .${id}-year-badge span {
      display: block; font: 700 16px Inter, sans-serif; letter-spacing: 0.34em;
      color: rgba(244,236,220,0.5); margin-top: 6px;
    }
    .${id}-motif {
      position: absolute; left: 50%; top: 300px; width: 300px; height: 300px;
      transform: translateX(-50%); opacity: 0.9;
    }
    .${id}-motif rect, .${id}-motif path, .${id}-motif line, .${id}-motif circle, .${id}-motif ellipse {
      fill: none; stroke: ${palette.soft}; stroke-width: 2.2;
    }
    .${id}-motif .gold { stroke: ${palette.accent}; }
    .${id}-motif .soft { stroke: ${palette.soft}; stroke-width: 1.4; }
    .${id}-motif.book { width: 660px; height: 350px; top: 290px; }
    .${id}-motif.book .ink-line { stroke: #8fa8a3; stroke-width: 1.5; opacity: 0; }
    .${id}-motif.orbit { width: 820px; height: 460px; top: 270px; }
    .${id}-motif.orbit .earth { fill: #0a1416; stroke: ${palette.accent}; }
    .${id}-motif.orbit .moon { fill: ${palette.accent}; stroke: ${palette.accent}; }
    .${id}-motif.star { width: 240px; height: 240px; top: 330px; }
    .${id}-motif.star circle { fill: ${palette.accent}; stroke: ${palette.accent}; }
    .${id}-progress {
      position: absolute; left: 96px; right: 96px; top: 206px; height: 3px;
      background: rgba(244, 236, 220, 0.16);
    }
    .${id}-progress-fill {
      position: absolute; left: 0; top: 0; height: 100%; width: 100%;
      background: ${palette.accent}; transform-origin: 0 50%;
    }
    /* Headline block: anchored above the caption band, auto-fitted to the frame. */
    .${id}-key {
      position: absolute; left: 96px; right: 96px; top: 1010px; text-align: center;
      font: 900 88px Montserrat, Inter, sans-serif; letter-spacing: 0.005em;
      line-height: 1.04; text-transform: uppercase;
      text-shadow: 0 6px 34px rgba(0,0,0,0.75);
    }
    .${id}-key-line { display: block; }
    .${id}-key .gold { color: ${palette.accent}; }
    .${id}-rule { position: absolute; left: 50%; top: 1268px; width: 180px; height: 3px; margin-left: -90px; background: ${palette.accent}; transform-origin: 50% 50%; }
    .cap {
      position: absolute; left: 104px; right: 104px; top: 1330px; text-align: center;
      font: 600 46px Inter, sans-serif; line-height: 1.34; letter-spacing: -0.005em;
      text-shadow: 0 4px 24px rgba(0,0,0,0.8);
    }
    .cap .w { display: inline-block; opacity: 0; }
    .cap .accent { color: ${palette.accent}; }
    .${id}-flash { position: absolute; inset: 0; pointer-events: none; }
    .${id}-flash-inner { position: absolute; inset: 0; background: ${palette.accent}; opacity: 0; }
    .${id}-end {
      position: absolute; left: 104px; right: 104px; top: 1040px; text-align: center;
    }
    .${id}-series {
      font: 700 30px Inter, sans-serif; letter-spacing: 0.42em; color: ${palette.accent};
      text-transform: uppercase; white-space: nowrap;
    }
    .${id}-cta { margin-top: 44px; font: 800 64px Inter, sans-serif; line-height: 1.2; }
    .${id}-cta .w { display: inline-block; opacity: 0; }
    .${id}-handle { position: absolute; left: 0; right: 0; top: 1470px; text-align: center; font: 500 30px Inter, sans-serif; color: rgba(244,236,220,0.62); letter-spacing: 0.06em; }
    .${id}-footer {
      position: absolute; left: 96px; right: 96px; bottom: 128px;
      display: flex; justify-content: space-between; align-items: center;
      font: 600 22px Inter, sans-serif; letter-spacing: 0.24em; text-transform: uppercase;
      color: rgba(244,236,220,0.42);
    }
    .${id}-footer .dot { width: 6px; height: 6px; border-radius: 50%; background: ${palette.accent}; display: inline-block; margin: 0 16px 4px; }
  `;
}

// Headlines must never clip. Split into at most two balanced lines and let the
// caller fit the font size to the longest line.
function wrapKey(text, maxLines = 2) {
  const w = words(text);
  const full = w.join(' ');
  if (!w.length) return [''];
  if (maxLines < 2 || w.length === 1 || full.length <= 15) return [full];
  let best = null;
  for (let split = 1; split < w.length; split++) {
    const a = w.slice(0, split).join(' ');
    const b = w.slice(split).join(' ');
    // Penalise orphan lines ("Sputnik" / "1") so the break stays balanced.
    const score = Math.max(a.length, b.length) + (Math.min(a.length, b.length) < 4 ? 8 : 0);
    if (!best || score < best.score) best = { a, b, score };
  }
  return best ? [best.a, best.b] : [full];
}

function buildAct({ index, topic, slide, palette, isLast, background, voice, brand }) {
  const id = `a${index + 1}`;
  const motifName = MOTIF_ORDER[index % MOTIF_ORDER.length];
  const motif = MOTIFS[motifName](id);
  // No AI artwork? Draw the background instead. Seeded by topic+act so every
  // reel and every act gets a different arrangement.
  const scene = background
    ? null
    : sceneFor(topic.category, id, palette, Number(topic.id || 1) * 977 + index * 131, index);

  if (isLast) {
    return `<template>
  <style>${actCss(id, palette)}${scene ? scene.css : ''}</style>
  <div id="root" data-composition-id="${id}" data-width="${WIDTH}" data-height="${HEIGHT}">
${LATTICE(id)}
    ${background ? `<img class="${id}-bg" id="${id}-bg" src="${background}" alt="" data-layout-ignore />` : ''}
${scene ? scene.html : ''}
    <div class="${id}-glow"></div>
    ${background ? `<div class="${id}-scrim"></div>` : ''}
${scene ? '' : motif.html}
    <div class="${id}-end">
      <div class="${id}-series" id="${id}-series">Khwab Gallery</div>
      <div class="${id}-cta" id="${id}-cta"><span class="w">Follow</span> <span class="w">for</span> <span class="w">tomorrow's</span> <span class="w">story.</span></div>
    </div>
    <div class="${id}-handle" id="${id}-handle">@khwabgallery.pk</div>
    <div class="${id}-footer"><span>${escapeHtml(String(topic.category || 'History'))}</span><span>5<span class="dot"></span>5</span></div>
    <div id="${id}-flash" class="clip ${id}-flash" data-start="0" data-duration="0.25" data-track-index="9">
      <div id="${id}-flash-inner" class="${id}-flash-inner"></div>
    </div>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.fromTo(".${id}-lattice", { x: 0, y: 0 }, { x: -30, y: -24, duration: 6, ease: "none" }, 0);
${background ? `    tl.fromTo("#${id}-bg", { scale: 1.10, x: 0, y: 0 }, { scale: 1.02, x: 8, y: 6, duration: 6, ease: "none" }, 0);` : ''}
${scene ? scene.js : ''}
    tl.fromTo("#${id}-flash-inner", { opacity: 0.22 }, { opacity: 0, duration: 0.25, ease: "power2.out" }, 0);
${scene ? '' : motif.js}
    tl.fromTo("#${id}-series", { opacity: 0, scale: 0.92 }, { opacity: 1, scale: 1, duration: 0.8, ease: "power3.out" }, 0.6);
    tl.fromTo("#${id}-handle", { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.5, ease: "power2.out" }, 1.4);
    tl.fromTo("#${id}-cta .w", { y: 30, opacity: 0 }, { y: 0, opacity: 1, duration: 0.4, stagger: 0.09, ease: "power3.out" }, 0.9);
    window.__timelines["${id}"] = tl;
  </script>
</template>
`;
  }

  const isHook = index === 0;
  const key = isHook ? shortTitle(topic.title) : keywordFor(slide, index - 1, topic.title);
  const keyLines = wrapKey(key);
  // Montserrat 900 caps run ~0.95x the font size per character; 888px of usable width.
  const longestLine = Math.max(...keyLines.map((line) => line.length), 1);
  const keySize = Math.max(34, Math.min(88, Math.floor(888 / (0.95 * longestLine))));
  const capTexts = splitCaption(slide.body, 8);
  const cap1 = capTexts[0];
  const cap2 = capTexts[1] || '';
  const accent = words(slide.body || '').filter((w) => /\d/.test(w))[0] || '';

  const accentWord = accent.replace(/[^a-zA-Z0-9]/g, '');
  const year = Number((String(slide.body || '').match(/\b(1[0-9]{3}|20[0-2][0-9])\b/) || [])[0]) || null;
  const actProgress = (index + 1) / 5;
  let cap1Start = 0.7;
  let cap1Dur = 2.6;
  let cap2Start = 3.5;
  let cap2Dur = 2.4;
  if (voice && Number.isFinite(voice.duration) && voice.duration > 0.5) {
    // Sync caption groups to the spoken line, in this act's own clock.
    const localStart = Math.max(0, voice.start - index * 6);
    cap1Start = Math.max(0.3, Math.min(4.2, localStart + 0.05));
    cap1Dur = Math.min(4, Math.max(1.8, voice.duration * 0.55));
    cap2Start = cap1Start + cap1Dur;
    cap2Dur = Math.min(3.2, Math.max(1.4, voice.start + voice.duration + 0.35 - cap2Start));
  }
  const groups = [captionGroup(`${id}-cap1`, cap1, cap1Start, cap1Dur, accentWord)];
  if (cap2) groups.push(captionGroup(`${id}-cap2`, cap2, cap2Start, cap2Dur, accentWord));

  return `<template>
  <style>${actCss(id, palette)}${scene ? scene.css : ''}</style>
  <div id="root" data-composition-id="${id}" data-width="${WIDTH}" data-height="${HEIGHT}">
${LATTICE(id)}
    ${background ? `<img class="${id}-bg" id="${id}-bg" src="${background}" alt="" data-layout-ignore />` : ''}
${scene ? scene.html : ''}
    <div class="${id}-glow"></div>
    ${background ? `<div class="${id}-scrim"></div>` : ''}
    <div class="${id}-label">Khwab Gallery</div>
${year ? `<div class="${id}-year-badge" id="${id}-year">${year - 120}<span>Est.</span></div>` : ''}
${scene ? '' : motif.html}
    <div class="${id}-key" id="${id}-key" style="font-size:${keySize}px">${keyLines.map((line) => `<span class="${id}-key-line">${escapeHtml(line)}</span>`).join('')}</div>
    <div class="${id}-progress" id="${id}-progress"><div class="${id}-progress-fill" id="${id}-progress-fill"></div></div>
    <div class="${id}-rule" id="${id}-rule"></div>
${groups.join('')}
    <div class="${id}-footer"><span>${escapeHtml(String(topic.category || 'History'))}</span><span>${index + 1}<span class="dot"></span>5</span></div>
    <div id="${id}-flash" class="clip ${id}-flash" data-start="0" data-duration="0.25" data-track-index="9">
      <div id="${id}-flash-inner" class="${id}-flash-inner"></div>
    </div>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.fromTo(".${id}-lattice", { x: 0, y: 0 }, { x: 26, y: -26, duration: 6, ease: "none" }, 0);
${background ? `    tl.fromTo("#${id}-bg", { scale: 1.03, x: 0, y: 0 }, { scale: 1.12, x: -8, y: -10, duration: 6, ease: "none" }, 0);` : ''}
${scene ? scene.js : ''}
    tl.fromTo("#${id}-flash-inner", { opacity: 0.22 }, { opacity: 0, duration: 0.25, ease: "power2.out" }, 0);
    tl.fromTo("#${id}-label", { opacity: 0, y: -10 }, { opacity: 1, y: 0, duration: 0.5, ease: "power2.out" }, 0.1);
${scene ? '' : motif.js}
    tl.fromTo("#${id}-key", { opacity: 0, y: 34, scale: 0.97 }, { opacity: 1, y: 0, scale: 1, duration: 0.6, ease: "power3.out" }, 0.35);
    tl.fromTo("#${id}-rule", { scaleX: 0 }, { scaleX: 1, duration: 0.6, ease: "power3.inOut" }, 0.9);
    tl.fromTo("#${id}-progress-fill", { scaleX: ${((index) / 5).toFixed(2)} }, { scaleX: ${actProgress.toFixed(2)}, duration: 0.8, ease: "power2.inOut" }, 0.3);
${year ? `    tl.fromTo("#${id}-year", { opacity: 0, y: -14 }, { opacity: 1, y: 0, duration: 0.45, ease: "power2.out" }, 0.2);
    const ${id}Year = { v: ${year - 120} };
    tl.to(${id}Year, { v: ${year}, duration: 1.1, ease: "power2.out", snap: { v: 1 }, onUpdate: () => { document.getElementById("${id}-year").firstChild.textContent = Math.round(${id}Year.v); } }, 0.25);` : ''}
    tl.fromTo("#${id}-cap1 .w", { y: 26, opacity: 0 }, { y: 0, opacity: 1, duration: 0.36, stagger: 0.07, ease: "power3.out" }, ${cap1Start.toFixed(2)});
    tl.to("#${id}-cap1 .cap-inner", { opacity: 0, duration: 0.18, ease: "power2.in" }, ${(cap1Start + cap1Dur - 0.12).toFixed(2)});
${cap2 ? `    tl.fromTo("#${id}-cap2 .w", { y: 26, opacity: 0 }, { y: 0, opacity: 1, duration: 0.36, stagger: 0.07, ease: "power3.out" }, ${cap2Start.toFixed(2)});
    tl.to("#${id}-cap2 .cap-inner", { opacity: 0, duration: 0.2, ease: "power2.in" }, ${(cap2Start + cap2Dur - 0.1).toFixed(2)});` : ''}
    window.__timelines["${id}"] = tl;
  </script>
</template>
`;
}

/**
 * Write a complete HyperFrames project for one topic.
 * @param {object} opts
 * @param {string} opts.projectDir
 * @param {object} opts.topic
 * @param {object} opts.copy  - from copywriter (slides[])
 * @param {string} [opts.musicPath]
 * @returns {{projectDir:string, entry:string}}
 */
function buildHfProject({ projectDir, topic, copy, musicPath, voiceoverPath, backgrounds = [], voiceLines = [] }) {
  const palette = paletteFor(topic);
  const compositionsDir = path.join(projectDir, 'compositions');
  fs.mkdirSync(compositionsDir, { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });

  const slides = Array.isArray(copy.slides) ? copy.slides : [];
  const actCount = 5;
  const hosts = [];

  for (let i = 0; i < actCount; i++) {
    const isLast = i === actCount - 1;
    const slide = slides[Math.min(i, slides.length - 1)] || { body: topic.summary || '' };
    let background = null;
    if (backgrounds[i]) {
      const name = `act${i + 1}.jpg`;
      fs.writeFileSync(path.join(projectDir, 'assets', name), backgrounds[i]);
      background = `assets/${name}`;
    }
    const html = buildAct({ index: i, topic, slide, palette, isLast, background, voice: voiceLines[i] });
    fs.writeFileSync(path.join(compositionsDir, `act${i + 1}.html`), html);
    hosts.push(`      <div id="act${i + 1}" data-composition-id="act${i + 1}" data-composition-src="compositions/act${i + 1}.html" data-start="${i * 6}" data-duration="6" data-track-index="1" data-track-kind="graphics" data-width="${WIDTH}" data-height="${HEIGHT}"></div>`);
  }

  const audioTags = [];
  const hasVoice = Boolean(voiceoverPath && fs.existsSync(voiceoverPath));
  if (hasVoice) {
    fs.copyFileSync(voiceoverPath, path.join(projectDir, 'assets', 'voiceover.mp3'));
    audioTags.push(`      <audio id="voice" class="clip" src="assets/voiceover.mp3" data-start="0" data-duration="30" data-track-index="11" data-volume="1"></audio>`);
  }
  if (musicPath && fs.existsSync(musicPath)) {
    fs.copyFileSync(musicPath, path.join(projectDir, 'assets', 'music.mp3'));
    audioTags.push(`      <audio id="music" class="clip" src="assets/music.mp3" data-start="0" data-duration="30" data-track-index="10" data-volume="${hasVoice ? '0.22' : '0.7'}"></audio>`);
  }
  const audioTag = audioTags.join('\n');

  const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${WIDTH}, height=${HEIGHT}" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { margin: 0; width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden; background: #0a1416; }
      #root { width: 100%; height: 100%; position: relative; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="30" data-width="${WIDTH}" data-height="${HEIGHT}">
${hosts.join('\n')}
${audioTag}
    </div>
    <script>
      window.__timelines["main"] = gsap.timeline({ paused: true });
    </script>
  </body>
</html>
`;

  fs.writeFileSync(path.join(projectDir, 'index.html'), indexHtml);
  fs.writeFileSync(path.join(projectDir, 'hyperframes.json'), JSON.stringify({
    $schema: 'https://hyperframes.heygen.com/schema/hyperframes.json',
    registry: 'https://raw.githubusercontent.com/heygen-com/hyperframes/main/registry',
    paths: { blocks: 'compositions', components: 'compositions/components', assets: 'assets' },
    media: { autoProxy: true },
    authoringSkill: 'hyperframes',
  }, null, 2) + '\n');

  return { projectDir, entry: path.join(projectDir, 'index.html') };
}

module.exports = {
  buildHfProject,
  sceneFor,
  paletteFor,
  PALETTES,
  splitCaption,
  shortTitle,
  keywordFor,
};
