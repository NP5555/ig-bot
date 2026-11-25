# IMAGE_PROMPTS.md: How to build image prompts for the history bot

Agent: read this file together with `topics.json` and `AGENT_BRIEF.md`. Every slide background is generated with Cloudflare FLUX.1-schnell. Build each prompt in code with the formula below. Never ask the model to draw text; slide text is added afterwards with `sharp`.

## 1. Prompt formula

```
{STYLE_PREFIX}, {SLIDE_SHOT}, {TOPIC_SCENE}, {CATEGORY_STYLE}, {COMPOSITION}, {STYLE_SUFFIX}
```

- `TOPIC_SCENE` = the `image_prompt` field from the topic in `topics.json`.
- `STYLE_PREFIX` (same on every image, keeps the whole page looking like one series):
  `Epic historical illustration, detailed digital painting, cinematic lighting, rich colors`
- `STYLE_SUFFIX`: `highly detailed, sharp focus, professional concept art, 1:1 square composition`
- `SLIDE_SHOT` and `COMPOSITION` change per slide (section 2).
- `CATEGORY_STYLE` is chosen from the topic's `category` (section 3).

Use positive phrasing only. FLUX.1-schnell has no negative prompt, and writing words like "no text" or "no watermark" can make it draw text. Instead describe what you want to see (for example "empty clear sky in the upper third").

## 2. Slide types (5 slides per post)

| Slide | SLIDE_SHOT | COMPOSITION |
|---|---|---|
| 1 Hook | `dramatic wide establishing shot, strong focal point, high contrast` | `empty darker area in the lower third for a headline` |
| 2 Fact 1 | `medium shot of the key landmark or object` | `calm empty area in the upper third` |
| 3 Fact 2 | `close-up detail shot of a symbolic object or texture from the scene` | `soft blurred background on one side` |
| 4 Fact 3 | `aerial or panoramic view of the wider landscape or setting` | `clear sky or open ground across the lower half` |
| 5 Closing | `peaceful atmospheric silhouette scene at dusk` | `large empty center area, soft gradient` |

Use the same topic scene on all 5 slides so they feel related, but change the shot. Use a different `seed` per slide (random integer 0 to 9999) so the images are not near-identical.

## 3. Category style add-ons

- **Pakistan & Subcontinent:** `warm earthy palette of saffron, terracotta and deep teal, Mughal miniature influence, golden hour light`
- **World History:** `classic oil painting style, rich warm tones, dramatic skies, museum-quality`
- **Science & Discovery:** `vintage illustrated look, sepia and teal palette, glowing light accents, antique scientific atmosphere`

## 4. Safety rules for every prompt (enforce in code)

- Never include real people by name in a prompt. Never ask for a recognisable face. Use silhouettes, crowds seen from behind, small distant figures, landscapes, buildings and objects.
- Never include logos, flags with text, brand names or modern signage.
- Never depict prophets or holy figures.
- If a topic's `image_prompt` contains a person's name or "close-up face", strip it or replace it with "distant silhouette".
- Do not generate maps with labels or any lettered signs; the model draws unreliable text.

## 5. Generation settings

- Model: `@cf/black-forest-labs/flux-1-schnell`
- `steps`: 6 (allowed max is 8; use 8 for the hook slide only)
- Free-tier cost is far below the daily limit even at 5 images per post.
- After generation, resize and crop to 1080x1080 JPEG, add a bottom or top gradient overlay (black at 55% opacity) behind the text, then draw slide text.

## 6. Quality check (automatic)

After each image is generated, reject and regenerate (up to 2 retries with a new seed) if:
- Image is almost entirely one flat colour (very low variance).
- Image file is under 40 KB.
Then flag the post for manual review if retries fail rather than posting a bad image.

## 7. Example (topic id 6, Badshahi Mosque)

Slide 1 hook:
`Epic historical illustration, detailed digital painting, cinematic lighting, rich colors, dramatic wide establishing shot, strong focal point, high contrast, Painted illustration of the Badshahi Mosque in Lahore at golden hour, red sandstone, white marble domes, vast courtyard, warm earthy palette of saffron, terracotta and deep teal, Mughal miniature influence, golden hour light, empty darker area in the lower third for a headline, highly detailed, sharp focus, professional concept art, 1:1 square composition`

Slide 3 fact 2:
`Epic historical illustration, detailed digital painting, cinematic lighting, rich colors, close-up detail shot of a symbolic object or texture from the scene, Badshahi Mosque red sandstone carved arch and marble dome detail, warm earthy palette of saffron, terracotta and deep teal, Mughal miniature influence, soft blurred background on one side, highly detailed, sharp focus, professional concept art, 1:1 square composition`

## 8. Implementation notes for the agent

- Put the style strings in a `src/imagePrompts.js` module with `buildPrompt(topic, slideIndex)`; do not hardcode them in `index.js`.
- Log the final prompt for each slide in `logs/` so the owner can tune them.
- Owner can edit section 1 to 3 strings later without touching other code.
