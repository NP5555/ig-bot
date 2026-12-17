# ig-bot — full context (how content and videos are made)

Last updated: 2026-12-14. Written to hand the project to another agent or person.

## 1. What this bot is

An Instagram posting bot for **@khwabgallery.pk** (series name: **Untold History**). It publishes
short history stories sourced from Wikipedia, two per day, as **Reels**, at **19:30 PKT**
(`30 14 * * *` UTC cron).

Repo: `NP5555/ig-bot` (private), local clone `/home/naeem/code/Instagram-bot`.
The rules for posting are in `CONTENT_AND_TRENDS.md`.

## 2. Where things run

| Piece | Where | Notes |
| --- | --- | --- |
| Posting, Instagram API, Cloudinary | **VPS** | `ubuntu@130.210.17.190`, app dir `/home/ubuntu/ig-bot`, TZ `Asia/Karachi`, 952 MB RAM + 2 GB swap |
| SSH key | local | `/home/naeem/Downloads/ssh-key-2026-11-18 (1).key` |
| HyperFrames rendering | **local machine** | VPS has no Chrome headroom; renders happen on the laptop and are pushed to the VPS |
| Cron | VPS | see §7 |

VPS layout: `topics.json`, `.env`, `data/state.json`, `logs/cron.log`, `output/`,
`hf-queue/` (pre-rendered reels waiting to post), `hf-queue/posted/`.

## 3. The content pipeline (what gets said)

1. **Trend discovery** (19:00 PKT, VPS cron): `src/trends.js` pulls Wikipedia "on this day" and
   pageview data, scores candidates, and writes `data/suggestions.json`. It never posts anything.
2. **Owner approval**: `node scripts/approve.js <suggestion-id>` copies a suggestion into
   `topics.json` with `summary` (2 sentences), `extract` (full Wikipedia extract) and
   `keyFacts` (up to 5 clean source sentences). `approved: true`, `posted: false`.
3. **Topic selection**: `src/topics.js#pickNextTopic` picks the next approved, unposted topic,
   rotating categories (never the same category three times in a row), skipping ids already
   used in the same run. `markTopicPosted` sets `posted`/`postedDate` after a successful publish.
4. **Copy generation**: `src/copywriter.js` uses Cloudflare Workers AI text models
   (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`, `@cf/ibm/granite-4.0-h-micro`) to write 5 slides
   with strict word bands (A2): hook 8–12, context 15–20, surprise 15–20, impact 15–20, close 8–10.
   Every digit in a slide must already exist in the source text. If the models miss the bands,
   a deterministic **source-derived template** is used (same rules, fixed framing phrases).
5. **Caption**: `src/captions.js` builds lead + detail + question + reminder + **max 5 hashtags**
   (Instagram's current cap) + optional source line + music credit + "Illustrated with AI.".
   Captions are run through `src/textPolish.js` (invisible characters removed, typography
   normalised, stock AI phrases replaced) and linted (first line, hook score, hashtags, asks).

## 4. The video pipeline (how it becomes a reel)

### 4a. HyperFrames reels (current default)

HyperFrames renders HTML compositions to video: a paused GSAP timeline is seeked frame by frame
in headless Chrome, then encoded with ffmpeg. CLI: `npx hyperframes …` (skill docs in
`~/.config/opencode/skills/hyperframes`).

- `src/hfReel.js#buildHfProject` writes a 5-act project (`index.html` + `compositions/act1..5.html`):
  - 1080×1920, 30 fps, 30 s, 5 acts × 6 s.
  - Ground `#0a1416`, ink `#f4ecdc`, accent `#e3a83b` (gold), teal `#7fa6a0`; palette varies by category.
  - Each act: geometric lattice background, one animated motif (completing square, arches, book,
    orbit, star), a big keyword, kinetic caption groups (`.clip` + `data-start`/`data-duration`),
    "UNTOLD HISTORY" label, and a 0.25 s flash.
  - Act 5 is the end card: star motif, series name, "Follow for tomorrow's story.", `@khwabgallery.pk`.
  - Music (`assets/music.mp3`, from Jamendo) and voiceover (`assets/voiceover.mp3`) are `<audio>`
    clips; music ducks to 0.22 volume when a voice is present.
- **Visuals are code-drawn by default** (`sceneFor` in `src/hfReel.js`): seeded animated SVG
  scenes per category — starfield + orbit for space/science, circuit grid for tech, sonar rings
  for mysteries, arches/dunes for heritage. No image API is called, so a render costs zero
  Workers AI neurons and can be retried freely. `--artwork` (or `REEL_ARTWORK=true`) restores the
  five Cloudflare FLUX backgrounds; `--no-artwork` always forces scenes.
- **Copy is source-driven by default** (`sourceCopy` in `src/reelCopy.js`): three verified facts
  from the Wikipedia extract plus a hook and the CTA. `--ai-copy` (or `REEL_AI_COPY=true`) opts
  back into the Cloudflare text models, which still fall back to `sourceCopy` on failure.
- `src/voiceover.js#buildVoiceoverTrack` speaks with **local Piper** on the VPS
  (`/home/ubuntu/piper/piper`, model `en_US-ryan-high.onnx`, `PIPER_BIN`/`PIPER_MODEL` override;
  `REEL_TTS=cloudflare` forces the old path). Cloudflare **Deepgram Aura-2**
  (`@cf/deepgram/aura-2-en`) is the fallback when Piper is missing or a line fails. Text is
  normalised for speech, each line is measured with ffprobe, placed sequentially (no overlap; the
  closing CTA is pinned so it always finishes), and assembled into one 30 s track with ffmpeg.
- `scripts/render-hf-reels.js` is the local renderer:
  - `--count=N` (default `TOPICS_PER_DAY`), `--topic-id=N`, `--push`, `--sync`, `--no-voice`,
    `--quality=draft|looks`, `--artwork`, `--ai-copy`, `--allow-silent`, `--local-topics`.
  - A fully offline laptop test needs no VPS and no API keys:
    `PIPER_BIN=/home/naeem/piper/piper PIPER_MODEL=/home/naeem/piper/voices/en_US-ryan-high.onnx \
     node scripts/render-hf-reels.js --local-topics --topic-id=53 --quality=draft`
    (no `--push`/`--sync`, so the VPS queue and state are untouched).
  - With `--sync`/`--push` it pulls `topics.json` + `data/state.json` from the VPS into `data/vps/`
    so it picks topics that are really unposted.
  - For each topic: generate copy + caption, build the project under `hf-work/topic-N/`,
    synthesize the voiceover, run `hyperframes check --safe-zone reels`, then
    `hyperframes render`, and write `hf-renders/<date>-topic-N.{mp4,json}`.
  - `--push` copies MP4 + manifest to `VPS:hf-queue/`.
- `scripts/post-hf-queue.js` is the VPS poster:
  - Reads `hf-queue/*.json` sorted by name, respects `TOPICS_PER_DAY` and `topicPostCountToday`.
  - Skips topics already marked posted (and moves stale files to `hf-queue/posted/`).
  - Uploads the MP4 to Cloudinary (`resource_type=video`), creates an Instagram `REELS`
    container (`media_type=REELS`, `video_url`, `share_to_feed` from `REEL_SHARE_TO_FEED`),
    polls until `FINISHED`, publishes, marks the topic posted, updates `data/state.json`.
  - On Instagram rate limits it stops the run (never retries blindly, to avoid duplicates).

### 4b. Legacy renderer (still in the repo, not used by cron)

`src/index.js` → `scripts/post-topic.js`: generates 5 AI slide images
(Cloudflare FLUX → Pollinations → Hugging Face fallback), burns text into them with Sharp/SVG,
then either posts a carousel or builds an ffmpeg slideshow reel (Ken Burns + crossfades +
timed caption PNG overlays). Useful for carousels or emergencies, but the scheduled job no
longer uses it.

## 5. Instagram publishing

`src/instagram.js`:
- Graph API base is `graph.facebook.com` when the token starts with `EAA` (Page token), else `graph.instagram.com`.
- Carousel: child containers → `CAROUSEL` container → poll → `media_publish`.
- Reel: `REELS` container → poll (up to 5 min) → `media_publish`.
- On publish errors it **does not retry**: it looks for recently published media with a matching
  caption fingerprint and treats that as success. Rate-limit errors stop the run.
- Token refresh: `scripts/refresh-token.js` (weekly cron) and `refreshTokenIfDue` (30-day age).

## 6. State and data files

- `topics.json` (VPS is source of truth): topic queue. Fields: `id`, `title`, `category`,
  `summary`, `extract`, `keyFacts`, `image_prompt`, `approved`, `posted`, `postedDate`,
  `source`, `sourceUrl`, `onThisDayDate`.
- `data/state.json` (VPS): `igToken`, `igTokenUpdatedAt`, `lastPostDate`, `lastTopicPostDate`,
  `topicPostCountToday`, `lastMediaId`, `recentTopicCategories`, `lastHookFormula`,
  `hashtagSetIndex`, `manualReview`, `posts`, `usedPrompts`, `usedQuoteIds`.
- `data/suggestions.json`: trend suggestions awaiting approval.
- `hf-queue/`: pre-rendered reel MP4s + JSON manifests (`topicId`, `title`, `caption`,
  `hashtags`, `videoPath`, `renderedAt`).
- `logs/cron.log`: authoritative run log (also per-day `logs/<date>.log`).
- `hf-work/topic-N/`: generated HyperFrames project (keep for debugging).
- `hf-renders/`: rendered MP4 + manifest before pushing.
- `data/vps/`: local cache of VPS `topics.json`/`state.json` used by `--sync`.

## 7. VPS crontab

```
0 14 * * *   cd /home/ubuntu/ig-bot && /usr/bin/node src/trends.js >> logs/cron.log 2>&1          # trends (19:00 PKT)
30 14 * * *  cd /home/ubuntu/ig-bot && /usr/bin/node scripts/post-hf-queue.js >> logs/cron.log 2>&1 # post queued HF reels (19:30 PKT)
0 16 * * *   cd /home/ubuntu/ig-bot && /usr/bin/node scripts/check-missed-posts.js >> logs/cron.log 2>&1 # missed-post check
0 22 * * 6   cd /home/ubuntu/ig-bot && /usr/bin/node scripts/refresh-token.js >> logs/cron.log 2>&1     # token refresh
```

The queue must be refilled from the laptop (`npm run hf:daily`) whenever it is on; the VPS cron
posts whatever is in `hf-queue/`.

## 8. Environment (VPS `.env`, never commit)

`CF_ACCOUNT_ID`, `CF_API_TOKEN`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`,
`CLOUDINARY_API_SECRET`, `IG_USER_ID`, `IG_ACCESS_TOKEN`, `FB_APP_ID`, `FB_APP_SECRET`,
`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `BOT_MODE=topics`, `TOPICS_PER_DAY=2`,
`POST_FORMAT=reel`, `REEL_FPS=24`, `REEL_MUSIC_PATH`, `REEL_MUSIC_CREDIT`,
`REEL_SHARE_TO_FEED=false`, `JAMENDO_CLIENT_ID`, `TZ=Asia/Karachi`.
Optional: `CAPTION_AI_NOTE`, `CONTACT_EMAIL`, `REEL_DURATION_SEC`.

## 9. Common commands

Local (laptop):
- `npm run hf:daily` — render 2 reels from the next unposted VPS topics and push them to the queue.
- `node scripts/render-hf-reels.js --count=1 --topic-id=27 --no-voice`
- `npm run find-music -- --mood="cinematic ambient"` (needs `JAMENDO_CLIENT_ID`)
- `npm run topic:dry-run`, `npm run trends`, `npm run approve -- <id>`, `npm run check:online`

VPS:
- `npm run hf:post` (or `node scripts/post-hf-queue.js`) — post queued reels now.
- `node scripts/post-topic.js --topic-id=N --video=/path/reel.mp4` — post one prepared video.
- `tail -f logs/cron.log`

Deploy code (never overwrite `.env`, `topics.json`, `data/state.json`):
`scp -i "$KEY" <files> ubuntu@130.210.17.190:/tmp/igbot-deploy/` then `cp` into place on the VPS.
`scripts/deploy.sh` sets up the environment and cron on a fresh VPS.

## 10. Hard rules (do not break)

- Facts and numbers only from `topic.summary` / `topic.extract` / stored Wikipedia source; every
  digit on a slide must exist in the source.
- Never repost a topic marked posted (`--force` only if the owner explicitly asks).
- Image prompts: no real people by name, no recognisable faces, no logos, no holy figures, no
  lettered signs, no maps with labels (`sanitizeTopicScene` enforces this).
- Instagram publish errors are never retried blindly (duplicate posts); rate limits stop the run.
- Keep `Illustrated with AI.` in captions unless `CAPTION_AI_NOTE` says otherwise.
- Trends are suggestions only; the owner approves them.

## 11. Known limitations / good next work

- Text models usually miss the A2 bands, so reels often use the source-derived template with
  repeated framing phrases. Better prompts or a local model would improve variety.
- Voiceover timing can drift on long facts: lines are placed sequentially and the CTA is pinned,
  but a very long fact can push the next line late (a warning is logged).
- Caption text is rendered as PNG overlays by the HF project, not live text nodes.
- One Jamendo track is configured; swap with `find-music` + `REEL_MUSIC_PATH`.
- No Telegram alerts configured (token/chat id missing).
- The HF render depends on the laptop being on to refill the queue; a cloud renderer or a
  bigger VPS would remove that dependency.
- `scripts/check-missed-posts.js` only checks the last post date, not per-platform media.

## 12. Key file map

```
src/index.js             entry (legacy carousel/reel renderer, cron no longer uses it)
src/topics.js            topic selection, slide text, rendering helpers
src/copywriter.js        verified 5-slide copy via CF text models + source template
src/captions.js          caption builder (max 5 hashtags, humanize, lint)
src/textPolish.js        humanizer + caption lint + hook score
src/hfReel.js            HyperFrames project generator (5 acts, motifs, captions)
src/voiceover.js         Piper local TTS (Cloudflare Aura fallback) + timed voiceover track
src/reel.js              legacy ffmpeg slideshow reel renderer
src/instagram.js         Graph API publishing (carousel + Reels) + token refresh
src/storage.js           Cloudinary image/video upload
src/config.js            env/config loading
src/cloudflare.js        FLUX image generation (primary)
src/pollinations.js      keyless image fallback
src/huggingface.js       legacy image fallback
src/trends.js            trend suggestions from Wikipedia
scripts/post-hf-queue.js post queued HyperFrames reels on the VPS
scripts/render-hf-reels.js render HF reels locally and push to the VPS
scripts/post-topic.js    post one topic (carousel/reel/prepared video)
scripts/approve.js       approve a trend suggestion into topics.json
scripts/enrich-topics.js backfill extract/keyFacts for queued topics
scripts/find-music.js    search/download royalty-free Jamendo music
scripts/deploy.sh        fresh-VPS setup (deps, cron)
```
