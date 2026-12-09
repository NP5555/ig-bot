const STYLE_PREFIX = 'Epic historical illustration, detailed digital painting, cinematic lighting, rich colors';
const STYLE_SUFFIX = 'highly detailed, sharp focus, professional concept art, 1:1 square composition';

function getStyleSuffix(aspect = '1:1') {
  if (aspect === '9:16') {
    return 'highly detailed, sharp focus, professional concept art, 9:16 vertical portrait composition';
  }
  return 'highly detailed, sharp focus, professional concept art, 1:1 square composition';
}

const SLIDE_CONFIGS = [
  {
    role: 'hook',
    shot: 'dramatic wide establishing shot, strong focal point, high contrast',
    composition: 'empty darker area in the lower third for a headline',
    textPosition: 'bottom',
    steps: 8,
  },
  {
    role: 'fact1',
    shot: 'medium shot of the key landmark or object',
    composition: 'calm empty area in the upper third',
    textPosition: 'top',
    steps: 6,
  },
  {
    role: 'fact2',
    shot: 'close-up detail shot of a symbolic object or texture from the scene',
    composition: 'soft blurred background on one side',
    textPosition: 'bottom',
    steps: 6,
  },
  {
    role: 'fact3',
    shot: 'aerial or panoramic view of the wider landscape or setting',
    composition: 'clear sky or open ground across the lower half',
    textPosition: 'bottom',
    steps: 6,
  },
  {
    role: 'closing',
    shot: 'peaceful atmospheric silhouette scene at dusk',
    composition: 'large empty center area, soft gradient',
    textPosition: 'center',
    steps: 6,
  },
];

const CATEGORY_STYLES = {
  'Pakistan & Subcontinent': 'warm earthy palette of saffron, terracotta and deep teal, Mughal miniature influence, golden hour light',
  'World History': 'classic oil painting style, rich warm tones, dramatic skies, museum-quality',
  'Science & Discovery': 'vintage illustrated look, sepia and teal palette, glowing light accents, antique scientific atmosphere',
};

// IMAGE_PROMPTS.md section 4: never name real people or ask for recognisable faces.
// Names found in topics are replaced with distant silhouettes. Add names here as topics grow.
const HISTORICAL_FIGURE_NAMES = [
  'Muhammad Ali Jinnah', 'Allama Iqbal', 'Quaid-e-Azam', 'Alexander the Great',
  'Napoleon Bonaparte', 'Genghis Khan', 'Julius Caesar', 'William the Conqueror',
  'Richard the Lionheart', 'Suleiman the Magnificent', 'Mehmed II', 'Saladin',
  'Timur', 'Tamerlane', 'Babur', 'Akbar', 'Shah Jahan', 'Aurangzeb',
  'Gandhi', 'Jinnah', 'Napoleon', 'Columbus', 'Magellan', 'Marco Polo',
  'Ibn Battuta', 'Al-Biruni', 'Ibn Sina', 'Al-Khwarizmi', 'Rumi', 'Ghalib',
  'Einstein', 'Newton', 'Darwin', 'Turing', 'Curie', 'Lincoln', 'Churchill',
  'Cleopatra', 'Constantine', 'Augustus',
];

// Positive-only phrasing: describe what SHOULD be seen instead of negatives.
const SAFE_REPLACEMENTS = [
  [/\bno close-up faces?\b/gi, 'distant silhouettes'],
  [/\bclose-up faces?\b/gi, 'distant silhouettes'],
  [/\bclose-up face\b/gi, 'distant silhouette'],
  [/\bportraits? of\b/gi, 'distant view of'],
  [/\bfaces? of\b/gi, 'silhouettes of'],
  [/\bno faces?\b/gi, 'distant silhouettes'],
  [/\bno living people\b/gi, 'tranquil uninhabited scene'],
  [/\bno people\b/gi, 'tranquil uninhabited scene'],
  [/\bno text\b/gi, ''],
  [/\bno watermark\b/gi, ''],
  [/\bno logos?\b/gi, 'unbranded historical setting'],
  [/\blogos?\b/gi, 'unbranded historical setting'],
  [/\bflags? with text\b/gi, 'plain historical banners'],
  [/\bmodern signage\b/gi, 'timeless historical setting'],
  [/\bsignage\b/gi, 'timeless historical setting'],
  [/\bmaps? with labels?\b/gi, 'unmarked landscape'],
  [/\blettered signs?\b/gi, 'plain stone walls'],
  [/\bprophets?\b/gi, 'distant silhouettes'],
  [/\bholy figures?\b/gi, 'distant silhouettes'],
];

/**
 * Enforce IMAGE_PROMPTS.md sections 1 and 4 safety & positive-phrasing rules.
 */
function sanitizeTopicScene(rawScene) {
  let scene = String(rawScene || '').trim();

  for (const name of HISTORICAL_FIGURE_NAMES) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    scene = scene.replace(new RegExp(`\\b${escaped}(?:'s)?\\b`, 'gi'), 'a distant silhouette');
  }

  for (const [pattern, replacement] of SAFE_REPLACEMENTS) {
    scene = scene.replace(pattern, replacement);
  }

  return scene
    .replace(/\s+,/g, ',')
    .replace(/,\s*,+/g, ',')
    .replace(/^,\s*|,\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// Cloudflare's flux-1-schnell REST API no longer accepts a `seed` field.
// Use the seed to pick a harmless visual variation so slides are not near-identical.
const VARIATION_PHRASES = [
  'slightly low camera angle',
  'slightly elevated viewpoint',
  'soft atmospheric haze in the distance',
  'strong warm side lighting',
  'wider frame with a distant horizon',
  'closer foreground detail',
  'cool early morning light',
  'warm late afternoon light',
];

function randomSeed() {
  return Math.floor(Math.random() * 10000);
}

function buildPrompt(topic, slideIndex, { aspect = '1:1' } = {}) {
  const slide = SLIDE_CONFIGS[slideIndex];
  if (!slide) {
    throw new Error(`Invalid slideIndex ${slideIndex}; expected 0..${SLIDE_CONFIGS.length - 1}`);
  }

  const categoryStyle = CATEGORY_STYLES[topic.category] || CATEGORY_STYLES['World History'];
  const topicScene = sanitizeTopicScene(topic.image_prompt);
  const seed = randomSeed();
  const variation = VARIATION_PHRASES[seed % VARIATION_PHRASES.length];

  const safeZone = aspect === '9:16'
    ? 'keep the main subject in the upper third or lower third, keep the vertical middle band clear of faces hands and key objects, generous margins on all sides'
    : slide.composition;

  const prompt = [
    STYLE_PREFIX,
    slide.shot,
    topicScene,
    categoryStyle,
    safeZone,
    variation,
    getStyleSuffix(aspect),
  ].join(', ');

  return {
    prompt,
    steps: slide.steps,
    textPosition: slide.textPosition,
    role: slide.role,
    seed,
    aspect,
  };
}

module.exports = {
  STYLE_PREFIX,
  STYLE_SUFFIX,
  SLIDE_CONFIGS,
  CATEGORY_STYLES,
  HISTORICAL_FIGURE_NAMES,
  SAFE_REPLACEMENTS,
  VARIATION_PHRASES,
  sanitizeTopicScene,
  randomSeed,
  buildPrompt,
};
