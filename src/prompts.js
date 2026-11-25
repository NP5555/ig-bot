const PROMPT_SUFFIX = 'high quality, no text, no watermark';
const DEDUP_WINDOW_DAYS = 30;

const PROMPT_BANK = {
  abstract: [
    'Modern abstract fluid art, swirling obsidian ink and molten gold leaf on matte ivory canvas, gallery aesthetic',
    'Sculptural minimalist 3D plaster wave relief bathed in warm golden-hour side light, clean contemporary gallery art',
    'Iridescent translucent glass ribbons floating in deep midnight blue space, soft neon prism refractions, modern digital art',
    'Bold abstract expressionist oil painting, thick impasto palette knife strokes in burnt terracotta, cobalt blue, and cream',
    'Dreamy aurora-inspired color field painting, smooth gradients of emerald, violet, and warm coral, serene modern art',
    'Minimalist geometric Bauhaus-inspired composition, floating matte spheres and brushed brass arches in soft shadow',
    'Abstract macro liquid chrome and pastel silk ripples, futuristic editorial render, clean luminous reflections',
    'Deep indigo and saffron alcohol ink blooms diffusing across wet textured paper, organic contemporary abstract art',
    'Monochrome charcoal and warm sand brutalist architectural curves with dramatic sunlight beam, minimal fine art',
    'Vibrant contemporary collage of torn painted paper layers in electric ultramarine, marigold, and alabaster',
    'Bioluminescent deep-sea abstract light trails curving gently in dark velvet water, sleek atmospheric art',
    'Soft translucent overlapping silk veils in blush pink, amber, and slate grey, airy minimalist abstract artwork',
    'Textured Japanese wabi-sabi plaster canvas with cracked mineral gold kintsugi veins, serene gallery piece',
    'Kinetic abstract light painting, glowing amber and cyan silk arcs against pitch-black background, crisp focus',
    'Retro-futuristic gradient aura orb glowing in warm peach, magenta, and deep plum on grainy film texture',
    'Layered topographic abstract contours carved from matte limestone and oxidized copper, studio lighting',
    'Crisp stained-glass geometric prism casting rainbow light caustics onto smooth white marble, modern aesthetic',
    'Rich emerald and antique bronze marbled stone texture with sweeping fluid mineral veins, luxury abstract art',
    'Playful contemporary Memphis-inspired sculptural forms in pastel lilac, butter yellow, and matte black',
    'Stormy ocean energy captured as swirling cobalt, silver, and ivory acrylic pours, dramatic fine art canvas',
    'Minimalist horizon abstraction, glowing vermilion sun disc melting into misty indigo sea, Rothko mood',
    'Microscopic crystal lattice abstract render, glowing amethyst and opal facets catching soft studio light',
    'Organic molten glass droplets suspended mid-air reflecting warm sunset tones, ultra-clean studio macro art',
    'Warm desert wind patterns sculpted in matte terracotta clay waves with soft dramatic shadows',
    'Bold neon magenta and electric teal brushstrokes sweeping across deep obsidian canvas, contemporary street-gallery style',
    'Delicate smoke wisps frozen in sculpted translucent pearl and sapphire light against dark charcoal backdrop',
    'Textured linen mixed-media abstraction with burnt sienna blocks, charcoal lines, and raw canvas space',
    'Luminous solar eclipse ring glowing softly through layered frosted glass panels, sleek modern minimalism',
    'Fluid watercolor galaxies in Prussian blue, rose quartz, and champagne gold bleeding softly on cotton paper',
    'Sculptural ribbon of matte ceramic twisting in weightless balance under soft warm gallery spotlights',
    'Abstract mosaic of hand-glazed zellige ceramic shards in turquoise, saffron, and bone white, crisp overhead shot',
    'Velvet dusk gradients blending deep burgundy, smoky plum, and soft peach mist, calm trendy aesthetic',
    'Architectural light and shadow study through curved frosted flutes, warm ivory and cool slate tones',
    'Dynamic fractal flower-like energy waves made of glowing golden dust particles on deep teal background',
    'Contemporary surreal floating basalt stones balanced above mirror-still pastel water, dreamy minimal art',
    'Thick acrylic paint swirls mixing cobalt, lemon yellow, and crimson in crisp macro detail, glossy texture',
    'Soft pastel terrazzo stone abstraction with oversized emerald, coral, and brass inlays, modern design',
    'Atmospheric misty mountain memory reduced to pure layered ink washes in slate, sage, and warm gold',
    'Sculpted translucent amber resin block trapping delicate golden light threads, luxury minimalist object',
    'Crisp cyanotype botanical shadows layered over deep Prussian blue abstract geometric washes',
    'Luminous iridescent pearl oil slick ripples shimmering across dark matte slate surface, trendy macro art',
    'Modern abstract diptych energy, warm crimson glow meeting cool ice-blue geometric mist, gallery quality',
  ],

  flowers: [
    'Moody Dutch-master inspired dark floral still life, luminous crimson peonies and ivory roses emerging from deep shadow',
    'Sunlit macro photograph of white Pakistani jasmine blossoms sparkling with morning dew drops, dreamy bokeh',
    'Ethereal pastel cherry blossom branches glowing against a soft misty lavender dawn sky, serene fine art photo',
    'Vibrant golden marigold petals swirling softly in warm sunlight, rich shallow depth of field, editorial floral art',
    'Single sculptural white calla lily illuminated by dramatic warm side light against a matte charcoal backdrop',
    'Floating pink lotus flower on mirror-still dark emerald pond water at sunrise, soft golden mist',
    'Wildflower meadow of poppies, lavender, and chamomile swaying in golden-hour wind, cinematic dreamy film grain',
    'Close-up artistic macro of velvet deep-burgundy dahlia petals arranged in mesmerizing spiral geometry',
    'Delicate translucent glass-like magnolia petals catching soft pink morning light, calm minimalist botanical photo',
    'Lush cascading bougainvillea in vivid magenta and coral spilling over warm sunlit stone wall, soft shadows',
    'Minimalist Ikebana floral arrangement in a handmade raw ceramic vase beside crisp window sunlight shadows',
    'Soft pastel ranunculus and garden roses floating on milky cream water, overhead fine art flat-lay',
    'Vibrant blue Himalayan poppies glowing softly in misty mountain twilight, rare botanical beauty',
    'Dramatic macro of golden sunflower center geometry dusted with warm sunset light, rich natural contrast',
    'Dreamy lavender field stretching toward soft violet dusk clouds, serene gentle breeze motion blur',
    'Crisp white orchid stems illuminated softly against deep midnight navy studio background, luxury minimal aesthetic',
    'Autumn dried hydrangeas in muted sage, antique rose, and copper tones in soft afternoon window light',
    'Dew-kissed bright hibiscus bloom surrounded by deep tropical emerald leaves, moody editorial botanical shot',
    'Soft-focus peach and apricot English roses glowing in warm dreamy golden backlight, romantic fine art',
    'Pressed botanical wildflowers arranged artistically on textured warm handmade cotton paper, sunlit minimal art',
    'Bioluminescent surreal glowing twilight lilies softly lighting up a dark misty forest clearing',
    'Vibrant orange bird-of-paradise flower photographed against clean cobalt-blue shadow geometry, bold modern floral',
    'Delicate baby-breath cloud of tiny white blooms bathed in soft rose-gold sunset mist, ethereal aesthetic',
    'Deep purple iris petals with golden veins in dramatic high-contrast macro photography, rich velvety texture',
    'Fresh yellow tulips in clear ribbed glass vase casting luminous rainbow water caustics on linen table',
    'Misty alpine meadow dotted with tiny sapphire gentians and white anemones under cool morning light',
    'Sculptural protea flower in dusty pink and warm cream against minimalist terracotta plaster wall',
    'Raindrops resting delicately on vibrant red camellia petals after a monsoon shower, crisp reflections',
    'Dreamy double-exposure style fine art blend of blooming almond branches and soft golden clouds',
    'Warm sunset glow filtering through translucent golden cosmos petals, airy painterly photography',
    'Intricate pastel water lilies resting on dark reflective pond ripples, serene Monet-inspired atmosphere',
    'Minimalist single red poppy standing tall against pale misty ivory fog, poetic negative space',
    'Lush greenhouse conservatory corner filled with hanging ferns and vibrant coral orchids in misty sunbeams',
    'Soft iridescent morning frost crystals outlining deep crimson winter rose petals, crisp macro',
    'Vibrant saffron and magenta zinnia blooms bursting with color against soft blurred sage foliage',
    'Delicate white water jasmine floating in a dark hammered brass bowl with warm candlelight reflections',
  ],

  truckart: [
    'Contemporary abstract fine art painting inspired by Pakistani truck art, swirling impasto brushstrokes in emerald, saffron, crimson, and cobalt blue with gold leaf highlights',
    'Modern abstract expressionist canvas channeling Pakistani folk art energy, bold flowing ribbons of turquoise, marigold, and magenta enamel on deep indigo',
    'Luminous stained-glass style abstract artwork inspired by Pakistani truck art motifs, glowing ruby, amber, and sapphire floral light patterns, museum gallery quality',
    'Marbled abstract fine art painting in Pakistani truck art colors, swirling emerald, saffron yellow, teal, and metallic gold paint on matte canvas',
    'Contemporary minimalist geometric abstraction inspired by Pakistani chamakpatti art, iridescent prism facets and gold arches on matte midnight slate',
    'Richly textured palette-knife abstract painting of stylized lotus petals and paisley curves in electric turquoise, saffron, and deep plum',
    'Surreal contemporary abstract mural inspired by Pakistani folk art, layered Mughal arches and glowing botanical silhouettes in jewel tones, soft gallery lighting',
    'Abstract alcohol-ink artwork blooming in vibrant Pakistani truck art hues, translucent emerald, hot coral, and gold ink clouds diffusing on cotton canvas',
    'Modern sculptural 3D plaster and gold-leaf relief inspired by carved Pakistani floral scrollwork, rich crimson and cobalt shadows, contemporary art',
    'Trendy neo-folk abstract painting, flowing stylized peacock feather arcs and blooming marigold shapes in bold velvety cobalt, tangerine, and ivory',
    'Atmospheric abstract light-and-color field inspired by glowing highway lanterns and Pakistani truck art florals, luminous saffron, teal, and ruby mist',
    'High-fashion editorial abstract collage of hand-painted watercolor florals and crisp geometric emerald and gold shapes, Pakistani folk heritage aesthetic',
    'Symmetrical abstract floral arch artwork inspired by Pakistani folk art, layered petal patterns in vermilion, peacock blue, and antique gold',
    'Contemporary abstract oil painting of swirling botanical vines and crimson roses in vivid Pakistani truck art palette, dramatic impasto texture',
    'Metallic jewel-toned abstract art ripples inspired by Pakistani folk art shimmer, emerald, amber, and sapphire waves on dark indigo canvas',
    'Deconstructed Pakistani folk art abstraction, floating stylized crescent, floral medallions, and golden geometric lines on deep obsidian background',
    'Vibrant contemporary gouache abstract composition mixing warm terracotta, saffron yellow, emerald green, and indigo floral patterns, gallery print style',
    'Abstract macro painting of layered glossy enamel brushstrokes in ruby red, turquoise, and butter yellow, inspired by Lahore truck painters',
    'Ethereal glowing mandala-inspired abstract art in Pakistani folk colors, soft neon coral, teal, and gold dust particles against deep velvet navy',
    'Modern abstract diptych energy blending traditional Pakistani rose motifs with sweeping minimalist cobalt and marigold color blocks',
    'Richly layered mixed-media abstract artwork, textured ivory plaster contrasted with vivid splashes of Pakistani truck-art turquoise, magenta, and gold',
    'Luminous faceted crystal abstract composition echoing Pakistani mirror-work and colorful folk-art glass, warm golden caustics on dark slate',
    'Dreamy contemporary watercolor abstraction of floating marigold petals and emerald leaves, bold painterly Pakistani folk-art palette',
    'Sculptural undulating ribbon waves painted in glossy crimson, peacock teal, and saffron enamel, soft studio gallery shadows',
    'Contemporary pop-art inspired abstract folk piece, crisp graphic floral curves in vibrant coral, lime, ultramarine, and warm cream',
    'Abstract night-sky tapestry woven from glowing Pakistani truck-art floral trails and golden geometric stars, deep indigo mood',
    'Textured linen gallery painting featuring geometric diamond and marigold motifs in burnt orange, emerald, and cobalt blue, South Asian folk art style',
    'Sleek contemporary resin-art abstraction swirling deep sapphire, liquid gold, ruby, and turquoise pigments inspired by Pakistani craft',
    'Minimalist luxury abstract artwork on matte charcoal ground with luminous gold-leaf lotus curves and turquoise accents, gallery aesthetic',
    'Painterly abstract kaleidoscope of blooming jasmine, pomegranates, and swirling vines in rich jewel tones, contemporary fine art',
    'Modern abstract composition of overlapping translucent stained-glass arches in saffron, ruby, and peacock blue, soft glowing rim light',
    'Expressive fluid-ink abstract waves in electric magenta, emerald, and marigold gold, crisp contemporary editorial finish',
    'Textured ceramic-glaze style abstract mosaic echoing Pakistani floral tilework and truck-art colors, luminous turquoise and amber',
    'Dramatic chiaroscuro abstract painting where glowing marigold and crimson floral forms emerge from deep midnight shadow',
    'Contemporary abstract horizon built from flowing colorful brushstrokes in classic Pakistani truck-art pigments, serene gallery composition',
    'Bold tactile acrylic abstraction combining geometric diamond rhythms with fluid organic floral swirls in cobalt, saffron, and rose',
  ],

  nature: [
    'Hunza valley at sunrise, golden light, mist over mountains, cinematic landscape photo',
    'Swat river through green forest, long exposure, serene',
    'Lahore old city street in monsoon rain, reflections, warm lights, no people',
    'Skardu valley turquoise lake reflecting snow-capped peaks at dawn, crisp air',
    'Fairy Meadows pine forest framing Nanga Parbat under soft morning clouds',
    'Attabad lake deep emerald water surrounded by towering rocky cliffs, sunny day',
    'Neelum valley wooden bridge over clear glacial stream, lush autumn trees',
    'Margalla Hills hiking trail in misty morning light, soft fog between pines',
    'Kaghan valley alpine wildflowers beside a winding mountain stream',
    'Saif ul Mulook lake at twilight, purple and gold sky over snowy mountains',
    'Deosai plateau rolling green plains under dramatic cumulus clouds',
    'Khunjerab pass winding mountain road with snow dusting the peaks',
    'Naltar valley vivid blue and green lakes nestled among cedar trees',
    'Makran coastal highway golden sandstone cliffs meeting the Arabian Sea at sunset',
    'Hingol National Park dramatic wind-carved rock formations in warm afternoon light',
    'Thar desert sand dunes with gentle wind ripples at golden hour, warm shadows',
    'Chitral valley autumn poplar trees glowing bright gold beside a river',
    'Ziarat juniper forest in winter mist, ancient twisted trunks and frost',
    'Ratti Gali alpine lake surrounded by rugged rocky ridges and snow patches',
    'Babusar Top winding mountain passes above the clouds at sunrise',
    'Phander valley calm braided river winding through bright green meadows',
    'Shandur pass high altitude lake mirroring drifting white clouds',
    'Kumrat valley dense green cedar forest with sunbeams through morning haze',
    'Kalash valley terraced green hillsides under clear blue sky, peaceful landscape',
    'Moola Chotok hidden canyon waterfall in Balochistan, emerald pools and palms',
    'Astola island turquoise sea waves washing onto rocky desert coastline',
    'Kund Malir beach golden sands and dramatic coastal cliffs at dusk',
    'Rawal lake peaceful glassy water with soft pink sunrise reflections',
    'Cholistan desert dramatic amber sunset sky over rolling sand ridges',
    'Karakoram highway dramatic granite mountains towering above the Indus river',
    'Passu Cones jagged cathedral peaks glowing in warm alpenglow at sunset',
    'Gojal valley terraced apricot orchards in spring blossom beneath snowy peaks',
    'Katas Raj stone arches reflected in calm green spring water, morning light',
    'Khewra salt valley red rocky hills under warm evening sun',
    'Kirthar hills rugged desert canyons bathed in soft golden morning light',
    'Gwadar hammerhead coastline glowing under pastel sunset clouds',
    'Ushu forest towering deodar pines in soft rain and drifting fog',
    'Dudipatsar glacial lake framed by misty green mountains',
    'Shimshal valley dramatic high mountain gorge with sunlit peaks',
    'Toli Pir misty green ridge overlooking layered valley hills at dawn',
    'Panjpir rocks above emerald pine slopes glowing in golden evening light',
    'Banjosa lake serene pine-lined water in morning mist',
  ],

  quotes: [
    'Calm misty mountain lake at dawn, soft pastel sky, empty space in the center, minimalist, no text',
    'Peaceful mosque silhouette at golden hour, soft gradient sky, no people, no text, empty sky area',
    'Soft cream and warm sand abstract watercolor wash, generous clean center space, serene minimalist background',
    'Misty pine forest ridge at sunrise, pale amber sky, clean open sky area in center, calm mood',
    'Gentle ocean waves on dark wet sand at twilight, moody muted tones, wide empty horizon',
    'Warm sunlit linen fabric texture with soft diagonal window shadows, calm minimal aesthetic',
    'Soft blurred cherry blossom branches at edges framing a pale sky center, peaceful spring mood',
    'Minimalist desert dunes at dusk, smooth warm terracotta and slate blue gradient, open composition',
    'Quiet rainy window glass overlooking blurred warm city bokeh lights at night, dark cozy backdrop',
    'Calm indigo night sky with subtle Milky Way glow above dark mountain silhouette, spacious center',
    'Soft morning fog over still rice terraces, muted sage and ivory tones, minimalist serene backdrop',
    'Warm sunset clouds painted in muted peach and lavender over a calm flat sea, open center',
    'Minimalist dark charcoal slate texture with soft warm spotlight glow in the center, subtle vignette',
    'Gentle snowfall over blurred dark evergreen silhouettes, quiet winter twilight, open sky center',
    'Sunlit golden wheat field edge softly out of focus against a pale warm sky, calm natural backdrop',
    'Still lotus pond at early morning mist, muted teal and soft pink tones, plenty of negative space',
    'Softly lit ceramic lantern glow against warm dark earthy plaster wall, blurred background, quiet evening',
    'Calm minimalist coastal horizon at blue hour, smooth lavender and deep navy gradient',
    'Gentle autumn leaves floating on dark still water, moody muted tones, open negative space',
    'Soft cream handmade paper texture with delicate dried eucalyptus shadow on one side, warm minimal',
    'Distant snow-covered mountain peaks under pale rose dawn sky, clean uncluttered middle',
    'Soft golden hour light filtering through misty olive branches, dreamy bokeh background',
    'Dark mossy forest stream in soft overcast light, smooth dark green tones, peaceful atmosphere',
    'Minimalist terracotta arch shadow on warm sunlit plaster wall, soft afternoon light, clean space',
    'Calm twilight meadow with soft firefly bokeh lights against deep twilight blue, open center',
    'Smooth ocean horizon under soft overcast silver sky, minimal calm seascape, negative space',
    'Warm amber sunset glow behind distant desert mesas, wide clean gradient sky',
    'Soft raindrops on dark green leaves, shallow depth of field, calm dark emerald backdrop',
    'Quiet cobblestone courtyard in soft morning mist, warm muted tones, empty center composition',
    'Minimalist twilight sky fading from warm apricot to deep slate blue over calm flat lake',
    'Soft sunlit clouds seen from above, gentle pastel ivory and gold tones, peaceful minimal frame',
    'Dark velvet indigo sky with gentle crescent moon glow at corner, vast open space in center',
    'Blurred warm campfire embers glowing softly against deep night forest tones, tranquil backdrop',
    'Soft beige travertine stone wall bathed in golden morning sunbeams, minimalist calm background',
    'Quiet misty river bend at early dawn, muted silver and slate tones, spacious center',
    'Soft sage green botanical shadows on warm off-white plaster, serene minimal aesthetic',
  ],
};

function parseDateUTC(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function daysBetween(olderDateStr, newerDateStr) {
  const msPerDay = 86400000;
  return Math.floor((parseDateUTC(newerDateStr) - parseDateUTC(olderDateStr)) / msPerDay);
}

function pruneUsedPrompts(usedPrompts, referenceDateStr, windowDays = DEDUP_WINDOW_DAYS) {
  return (usedPrompts || []).filter((entry) => {
    if (!entry || !entry.date || !entry.prompt) return false;
    const diff = daysBetween(entry.date, referenceDateStr);
    return diff >= 0 && diff < windowDays;
  });
}

function formatPrompt(basePrompt) {
  const trimmed = basePrompt.trim();
  if (trimmed.toLowerCase().endsWith(PROMPT_SUFFIX)) {
    return trimmed;
  }
  return `${trimmed}, ${PROMPT_SUFFIX}`;
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickPrompts(theme, count = 3, { usedPrompts = [], dateStr } = {}) {
  const bank = PROMPT_BANK[theme];
  if (!bank || bank.length === 0) {
    throw new Error(`Unknown or empty prompt theme: "${theme}"`);
  }

  const recentEntries = dateStr
    ? pruneUsedPrompts(usedPrompts, dateStr, DEDUP_WINDOW_DAYS)
    : (usedPrompts || []);
  const recentSet = new Set(recentEntries.map((e) => e.prompt));

  const fresh = shuffle(bank.filter((p) => !recentSet.has(p)));
  const selected = fresh.slice(0, count);

  if (selected.length < count) {
    // Fallback only if the entire bank was exhausted within 30 days
    const selectedSet = new Set(selected);
    const remaining = shuffle(bank.filter((p) => !selectedSet.has(p)));
    while (selected.length < count && remaining.length > 0) {
      selected.push(remaining.shift());
    }
  }

  return selected.map((basePrompt) => ({
    basePrompt,
    fullPrompt: formatPrompt(basePrompt),
  }));
}

module.exports = {
  PROMPT_SUFFIX,
  DEDUP_WINDOW_DAYS,
  PROMPT_BANK,
  pruneUsedPrompts,
  formatPrompt,
  pickPrompts,
};
