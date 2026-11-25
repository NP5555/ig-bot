const STYLE_PREFIX = 'Epic historical illustration, detailed digital painting, cinematic lighting, rich colors';
const STYLE_SUFFIX = 'highly detailed, sharp focus, professional concept art, 1:1 square composition';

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

/**
 * Enforce IMAGE_PROMPTS.md section 4 safety & positive-phrasing rules.
 * Replaces negative phrasing or close-up face references with positive equivalents.
 */
function sanitizeTopicScene(rawScene) {
  let scene = String(rawScene || '').trim();
  const replacements = [
    [/,?\s*\bno close-up faces\b/gi, ', distant silhouettes'],
    [/,?\s*\bno faces\b/gi, ', distant silhouettes'],
    [/,?\s*\bno living people\b/gi, ', tranquil uninhabited scene'],
    [/,?\s*\bno people\b/gi, ', tranquil uninhabited scene'],
    [/,?\s*\bno text\b/gi, ''],
    [/,?\s*\bno watermark\b/gi, ''],
  ];

  for (const [pattern, replacement] of replacements) {
    scene = scene.replace(pattern, replacement);
  }

  return scene.replace(/\s+,/g, ',').replace(/,\s*,+/g, ',').replace(/^,\s*|,\s*$/g, '').trim();
}

function buildPrompt(topic, slideIndex) {
  const slide = SLIDE_CONFIGS[slideIndex];
  if (!slide) {
    throw new Error(`Invalid slideIndex ${slideIndex}; expected 0..${SLIDE_CONFIGS.length - 1}`);
  }

  const categoryStyle = CATEGORY_STYLES[topic.category] || CATEGORY_STYLES['World History'];
  const topicScene = sanitizeTopicScene(topic.image_prompt);

  const prompt = [
    STYLE_PREFIX,
    slide.shot,
    topicScene,
    categoryStyle,
    slide.composition,
    STYLE_SUFFIX,
  ].join(', ');

  return {
    prompt,
    steps: slide.steps,
    textPosition: slide.textPosition,
    role: slide.role,
  };
}

module.exports = {
  STYLE_PREFIX,
  STYLE_SUFFIX,
  SLIDE_CONFIGS,
  CATEGORY_STYLES,
  sanitizeTopicScene,
  buildPrompt,
};
