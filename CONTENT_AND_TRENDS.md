# CONTENT_AND_TRENDS.md: Make posts worth reading, and find trending topics

Agent: read this together with `AGENT_BRIEF.md`, `topics.json` and `IMAGE_PROMPTS.md`. This file adds two things: (A) how to write slide text and captions that make people read and swipe, and (B) a trending-topics finder that suggests new topics for the owner to approve.

## A. Writing slides that people actually read

### A1. Source of truth for facts
- Slide facts come only from the topic's `summary` in `topics.json` (or the Wikipedia extract for approved trending topics). Never add dates, numbers or names that are not in the source text.
- Text writing is done with a Cloudflare Workers AI text model (for example `@cf/meta/llama-3.1-8b-instruct`, check the current model list), called with the rules below. The model rewrites facts into hooks; it must not invent facts.
- After generation, run a check in code: every number and year in the slide text must appear in the source text. If not, regenerate once, then flag the post for manual review and do not publish.

### A2. Carousel structure (5 slides)
| Slide | Purpose | Text limit |
|---|---|---|
| 1 Hook | Stop the scroll. A question, surprise or bold claim. | 8 to 12 words |
| 2 Context | Set the scene in one line. | 15 to 20 words |
| 3 Surprise | The most unexpected fact from the source. | 15 to 20 words |
| 4 Impact | Why it still matters today. | 15 to 20 words |
| 5 Close | Call to action. | 8 to 10 words |

Rules: one idea per slide, short sentences, plain words, no jargon. Slide 1 must create a curiosity gap (promise something the reader only gets by swiping). Slide 5 invites a comment and a follow.

### A3. Hook formulas (rotate; never use the same one twice in a row)
1. Curiosity question: "What really happened when {event}?"
2. Surprising contrast: "{Big thing} began with something tiny."
3. Numbers: "In {year}, {number} {things} changed everything."
4. Myth buster: "You were taught this about {topic}. It's only half true." (only if the source supports it)
5. Stakes: "One decision in {year} changed {region} forever."
6. Direct challenge: "Can you guess how {event} ended?"
7. Hidden story: "The part of {event} nobody talks about."
Avoid clickbait that the post does not deliver on. Never use "shocking", "you won't believe" or fear language. Never exaggerate beyond the source.

### A4. Caption formula
- Line 1: repeat the hook in different words (this is what shows before "more").
- Lines 2 to 3: one extra interesting detail from the source, 2 short sentences.
- Question to the reader: "Which {region/era} story should we cover next? Comment below."
- Reminder: "Save this for later and follow for a new story every day."
- 6 to 8 hashtags: 2 broad, 3 topic-specific, 2 region-specific. Do not repeat the same set every day; rotate.
- End with "Illustrated with AI." Keep captions under 600 characters.

### A5. Slide text rendering
- Hook slide: large bold text, bottom third, white text over a dark gradient. Other slides: smaller text, top or bottom, max 3 lines.
- Add a small slide counter (1/5) and the page name in a corner at low opacity.
- Use a clean, highly readable font (for example Inter or Poppins). Check contrast; text must be readable at phone size.
- Use the same layout and font on every post so the page looks like a series.

### A6. Series branding
Give the page one recurring name and frame, for example "Untold History" with a fixed daily format. Put the series name on slide 1 and 5.

## B. Trending topics finder (suggestions only)

Goal: suggest history topics that connect to what people are interested in right now. The owner approves everything before it can be posted. Trending topics must never be posted automatically.

### B1. Allowed sources (official or open data only)
- **Wikipedia "On this day"** events for today's date (Wikimedia REST feed). Good, reliable source of history tied to the calendar.
- **Wikipedia most-viewed articles** (Wikimedia Pageviews API, top articles for yesterday). Shows what people are curious about; keep only entries that are history, places, science or people from the past.
- **Google Trends daily trending RSS** for Pakistan (`geo=PK`), used only as a keyword signal to spot history angles.
- Check each service's current documentation and terms before coding. Send a proper `User-Agent` header with a contact email to Wikimedia APIs.

### B2. What not to do
- Do not scrape Instagram, TikTok, X or Facebook pages or use unofficial endpoints or login scraping. It breaks their terms and risks the account being banned.
- Do not cover live news, politics, deaths, tragedies or ongoing conflicts. Skip anything that is current news rather than history.
- Do not suggest living people as subjects.

### B3. Flow (run once per day, before the post job)
1. Fetch today's "On this day" events and yesterday's top Wikipedia articles and the PK trends list.
2. Filter: keep items about events or topics older than 25 years, and drop sensitive categories (see B2).
3. Score each candidate: +3 if it appears in "On this day" today, +2 if it appears in top viewed pages, +2 if it matches a trend keyword, +1 if it relates to Pakistan, the subcontinent or the Muslim world, +1 if the category is currently underused on the page.
4. For the top 5, fetch the Wikipedia page summary (REST `page/summary` endpoint) as the factual source and store: title, extract, source URL, score, suggested category.
5. Write them to `data/suggestions.json` with `approved: false`. Send the owner a Telegram message listing the 5 titles.
6. The owner approves a suggestion by setting `approved: true` (or by replying through a simple approval step the agent builds, for example a CLI command `node scripts/approve.js <id>`). Only then it is copied into the posting queue.
7. Approved suggestions get priority over the normal topics list on the matching date (for example an "On this day" topic posts that day).

### B4. Fact safety
- Every approved trending topic must have its source URL stored and included in the caption as "Source: Wikipedia".
- Slide text for these topics must be built only from the stored extract.
- If the extract is under 200 characters or ambiguous, mark as "needs review" instead of suggesting.

## C. Build order for the agent
1. Add `src/copywriter.js` (text generation, number check, hook rotation).
2. Add `src/captions.js` (caption and hashtag builder, rotating sets).
3. Update slide rendering for the layout in A5.
4. Add `src/trends.js` and `scripts/approve.js`, plus `data/suggestions.json`.
5. Dry run 3 topics and show the owner every slide text and caption for review before posting live.
