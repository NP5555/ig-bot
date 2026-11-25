# AGENT_BRIEF: Daily AI Image Instagram Bot

You are building a small, reliable Node.js bot. Work phase by phase. After each phase run its acceptance test and fix problems before moving on. Do not skip phases. Do not add features that are not listed here.

## 1. Goal

Every day at 19:30 Pakistan time (Asia/Karachi, UTC+5) the bot:
1. Picks today's theme (quotes, nature, or truck art).
2. Generates 3 images with Cloudflare Workers AI (FLUX.1-schnell).
3. For the quotes theme, overlays a short quote on each image.
4. Uploads the images to Cloudinary to get public URLs.
5. Publishes them as one Instagram carousel via the official Instagram Graph API.
6. Logs the result and sends a Telegram alert on failure.

Runs free for 3 months on an Oracle Cloud Always Free VPS with cron.

## 2. Hard rules

- Node.js 20+, plain JavaScript (CommonJS). Keep dependencies minimal: `sharp`, `cloudinary`, `dotenv`. Use built-in `fetch`.
- Secrets only in `.env`. Never log secrets. `.env` must be in `.gitignore`.
- Official Instagram Graph API only. Never use unofficial or private Instagram libraries.
- Never generate: realistic faces of real people, prophets or holy figures, official team or brand logos, or Quran/hadith text inside images (AI garbles Arabic/Urdu script).
- Never ask the image model to render text. Quote text is always added by code with `sharp`.
- The bot must be idempotent per day: if today's post already succeeded (see `data/state.json`), exit without posting again.
- Support `--dry-run`: runs everything except the Instagram publish step and saves images to `output/`.

## 3. Folder structure

```
ig-bot/
  .env.example
  .gitignore
  package.json
  README.md
  src/
    index.js          # orchestrator: main daily flow
    config.js         # loads env, validates required vars
    schedule.js       # which theme for which weekday
    prompts.js        # prompt bank per theme + picker
    cloudflare.js     # generateImage(prompt) -> Buffer (JPEG)
    huggingface.js    # fallback generateImage(prompt) -> Buffer
    quotes.js         # picks unused quote, renders text onto image
    storage.js        # uploadImage(buffer) -> public URL (Cloudinary)
    instagram.js      # publishCarousel(urls, caption), refreshToken()
    notify.js         # sendTelegram(message)
    state.js          # read/write data/state.json
    retry.js          # retry(fn, {tries, delayMs})
  data/
    quotes.json       # bilingual quotes (see section 6)
    state.json        # created at runtime
  output/             # dry-run images
  logs/               # daily log files
  scripts/
    test-cloudflare.js
    test-instagram.js
    refresh-token.js
```

## 4. Environment variables (`.env.example`)

```
CF_ACCOUNT_ID=
CF_API_TOKEN=
HF_TOKEN=
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
IG_USER_ID=
IG_ACCESS_TOKEN=
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
TZ=Asia/Karachi
```

`config.js` must fail fast with a clear message listing any missing required variable. `HF_TOKEN` and Telegram vars are optional (features degrade gracefully).

## 5. Themes and schedule

| Day | Theme |
|---|---|
| Mon | quotes |
| Tue | nature |
| Wed | truckart |
| Thu | quotes |
| Fri | nature |
| Sat | truckart |
| Sun | nature |

Make this a plain object in `schedule.js` so the owner can edit it easily. Use the Asia/Karachi date, not UTC, to decide the day.

### Prompt bank (`prompts.js`)

Each theme has an array of at least 30 varied prompts. The picker avoids repeating a prompt used in the last 30 days (tracked in `state.json`). Examples to extend from:

- nature: "Hunza valley at sunrise, golden light, mist over mountains, cinematic landscape photo", "Swat river through green forest, long exposure, serene", "Lahore old city street in monsoon rain, reflections, warm lights, no people".
- truckart: "Colorful Pakistani truck art pattern, intricate floral motifs, vivid red green yellow, ornate border, no text", "Hand-painted Pakistani truck back panel, birds and flowers, glossy detailed folk art, no text".
- quotes (background only): "Calm misty mountain lake at dawn, soft pastel sky, empty space in the center, minimalist, no text", "Peaceful mosque silhouette at golden hour, soft gradient sky, no people, no text, empty sky area".

Always append: `high quality, no text, no watermark`.

## 6. Quotes

`data/quotes.json` format:

```json
[
  { "id": 1, "en": "Short original English line.", "ur": "مختصر اردو سطر۔" }
]
```

- Generate 90 short original motivational quotes (max ~12 words each), English and Urdu. No religious texts, no copied quotes. Mark the file clearly in README: **owner must proofread the Urdu before going live**.
- `quotes.js` picks 3 unused quotes per quotes day and records them in `state.json`; when all are used, reset.
- Rendering: use `sharp` to resize the AI background to 1080x1080 JPEG, darken it slightly with a semi-transparent overlay, and composite an SVG text layer: Urdu line large (RTL, centered), English line smaller below it. Wrap long lines.
- Urdu font: use "Noto Nastaliq Urdu" (install with `fonts-noto-core` or the Nastaliq package on Ubuntu, and document `fc-list | grep -i nastaliq` as the check). Verify visually in a dry run that Urdu shapes and joins correctly (not disconnected letters). If it renders wrongly, fix before continuing.

## 7. Image generation

### Cloudflare (primary)

`POST https://api.cloudflare.com/client/v4/accounts/{CF_ACCOUNT_ID}/ai/run/@cf/black-forest-labs/flux-1-schnell`
Headers: `Authorization: Bearer {CF_API_TOKEN}`, `Content-Type: application/json`
Body: `{ "prompt": "...", "steps": 6 }`
Response: `data.result.image` is base64. Decode, then normalize with `sharp` to 1080x1080 JPEG quality 90 (Instagram requires JPEG).

Free allowance is 10,000 neurons per day; the daily need is far below that. Wrap in `retry` (3 tries, 5s then 15s backoff). On total failure fall back to `huggingface.js` (FLUX.1-schnell via the Hugging Face Inference API). If both fail for any image, abort the whole run (never post a partial carousel) and alert.

## 8. Upload (Cloudinary)

Use the official `cloudinary` package. Upload each JPEG buffer via `upload_stream` into folder `ig-bot`. Return `secure_url`. Retry 3 times.

## 9. Instagram publishing (carousel)

Use the Instagram API with Instagram Login (host `graph.instagram.com`), for a Business or Creator account. Before coding, check the current official docs for the exact version and required permissions (`instagram_business_basic`, `instagram_business_content_publish`) and adjust if they changed.

Flow in `instagram.js`:
1. For each image URL: `POST /{IG_USER_ID}/media` with `image_url`, `is_carousel_item=true`. Collect the child container IDs.
2. `POST /{IG_USER_ID}/media` with `media_type=CAROUSEL`, `children=id1,id2,id3`, `caption`.
3. Poll `GET /{container_id}?fields=status_code` every 5s (max 2 minutes) until `FINISHED`. Abort on `ERROR`/`EXPIRED`.
4. `POST /{IG_USER_ID}/media_publish` with `creation_id`.
5. Save the returned media ID in `state.json`.

Caption builder: one short line per theme (rotating from a small list), a blank line, then 6 to 8 hashtags relevant to the theme. For quotes days include the first quote. Add "AI-generated art" at the end.

### Token refresh

Long-lived tokens last about 60 days. `refreshToken()` calls the official refresh endpoint (`GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=...`), then stores the new token in `state.json`; `config.js` prefers the token in `state.json` over `.env`. Run the refresh check at the start of every daily run; refresh if the token is older than 30 days. If refresh fails, alert via Telegram immediately.

## 10. Orchestrator (`index.js`) flow

```
load config -> read state -> if posted today: exit
refresh token if due
theme = schedule[today]
prompts = pick 3
images = []
for each prompt: buffer = retry(cloudflare) || huggingface
if theme == quotes: overlay a quote on each image
if dry-run: save to output/, print summary, exit
urls = upload all images
publish carousel
update state (date, theme, prompts, quotes, media id)
log success
on any error: log full error, sendTelegram(short message), exit code 1
```

Logging: append to `logs/YYYY-MM-DD.log`, with timestamps; never include tokens.

## 11. Build phases and acceptance tests

1. **Scaffold.** package.json, folders, config, `.gitignore`, `.env.example`, retry, state, logger. Test: `node src/index.js --dry-run` fails with a clear missing-env message.
2. **Cloudflare generation.** `scripts/test-cloudflare.js` saves one 1080x1080 JPEG. Test: file opens and looks correct.
3. **Prompts and schedule.** Test: a script prints the next 14 days of themes and picks with no repeats.
4. **Quotes overlay.** Generate `quotes.json`, build the renderer. Test: dry-run on a quotes day produces 3 images; Urdu displays with correctly joined letters; English readable on the background.
5. **Cloudinary upload.** Test: returns public URLs that open in a browser.
6. **Instagram publish.** `scripts/test-instagram.js` publishes a single test carousel to the owner's account only after the owner confirms. Test: post appears.
7. **Failure handling.** Simulate Cloudflare failure (bad token) and confirm HF fallback or abort plus Telegram alert, and that no partial post is made.
8. **Token refresh.** Test the refresh script and confirm state is updated.
9. **Deploy docs.** Write README with the Oracle VPS steps below.

## 12. Oracle VPS deployment (put in README)

1. Create an Always Free Ubuntu instance. Open SSH only.
2. `sudo timedatectl set-timezone Asia/Karachi`
3. Install Node 20, git, fonts (`sudo apt install fonts-noto-core fontconfig`), plus the Noto Nastaliq Urdu font.
4. `git clone` the private repo, `npm ci`, create `.env`, run `node src/index.js --dry-run`.
5. Cron (`crontab -e`): `30 19 * * * cd /home/ubuntu/ig-bot && /usr/bin/node src/index.js >> logs/cron.log 2>&1`
6. Keep the instance active: the daily job counts, but also check it weekly. Keep the repo (without secrets) on GitHub as backup, and keep a copy of `.env` somewhere safe.
7. Add a Telegram alert if no successful post is recorded for 2 days (a small separate check script run by cron at 21:00).

## 13. Definition of done

- 7 days of dry runs produce correct themes with no repeated prompts or quotes.
- One real carousel posts successfully from the VPS via cron.
- Failure paths alert via Telegram and never post partial content.
- README explains setup, the Instagram token steps, and how to edit schedule, prompts, and quotes.

## 14. Owner decisions (defaults used; change if needed)

- Format: single carousel of 3 images per day.
- Quote language: Urdu and English together on each quote image.
- Post time: 19:30 Asia/Karachi.
