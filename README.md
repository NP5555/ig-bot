# Daily AI Image Instagram Bot (`ig-bot`)

A small, reliable Node.js bot that runs daily at **19:30 Asia/Karachi (UTC+5)**, generates AI carousel images using Cloudflare Workers AI (`FLUX.1-schnell`) with an optional Hugging Face fallback, uploads to Cloudinary, and publishes one carousel via the official Meta Graph API (`graph.facebook.com` or `graph.instagram.com`).

> **IMPORTANT — Proofread Content Before Going Live**  
> - If using **topics mode** (`topics.json`), verify topic summaries before setting `"approved": true` (or using `scripts/approve-topics.js`).  
> - If using **quotes mode** (`data/quotes.json`), **the owner must proofread the Urdu text in `data/quotes.json` before going live.**

---

## Two Supported Daily Modes (`BOT_MODE`)

Set `BOT_MODE` in `.env` (or pass `--mode=themes` / `--mode=topics` to `src/index.js`):

1. **`BOT_MODE=themes`** *(default)* — 3-image daily carousels following `WEEKLY_SCHEDULE` in [`src/schedule.js`](src/schedule.js) (`abstract`, `flowers`, `truckart`, plus optional `nature` and `quotes`).
2. **`BOT_MODE=topics`** — Up to 5-slide illustrated history carousels from [`topics.json`](topics.json) using [`IMAGE_PROMPTS.md`](IMAGE_PROMPTS.md) formulas, quality checks, category rotation, and optional Gemini enrichment (`GEMINI_API_KEY`). Posts **`TOPICS_PER_DAY`** topics per run (default: 2), with a 30-second gap between each. At 2/day, 49 remaining topics last ~24 days.

---

## Project Structure

- `src/index.js` — Main daily orchestrator (`BOT_MODE=themes|topics`, supports `--dry-run`, `--mode=...`, `--theme=...`)
- `src/config.js` — Loads `.env` + `data/state.json`, forces IPv4-first DNS, validates required variables
- `src/schedule.js` — Weekday-to-theme mapping (`Asia/Karachi`)
- `src/prompts.js` — Prompt bank (`abstract`, `flowers`, `truckart`, `nature`, `quotes`) with 30-day repeat avoidance
- `src/imagePrompts.js` — `IMAGE_PROMPTS.md` prompt builder, safety sanitizer, per-slide seed variation
- `src/topics.js` — Approved topic selector (Wikipedia "on this day" priority), category rotation, `sharp` slide renderer with series branding, and `topics.json` state updates
- `src/copywriter.js` — `CONTENT_AND_TRENDS.md` 5-slide copy via Cloudflare Workers AI text models, strict A2 word-count enforcement, number/year verification, hook rotation, and a source-derived template when the model misses the word-count bands
- `src/captions.js` — Rotating hashtag sets and A4 caption builder (under 600 chars)
- `src/trends.js` — Daily Wikipedia/Google Trends suggestions into `data/suggestions.json` (never posts automatically)
- `src/gemini.js` — Optional legacy enrichment used by preflight checks
- `src/cloudflare.js` — Primary image generator (`@cf/black-forest-labs/flux-1-schnell`) + `sharp` 1080x1080 JPEG normalization + quality checks
- `src/pollinations.js` — Keyless image fallback used when the Cloudflare free-tier neuron quota is exhausted; honors the API's `Retry-After` rate-limit header instead of retrying too quickly
- `src/huggingface.js` — Legacy fallback image generator (currently deprecated by the HF inference provider)
- `src/quotes.js` — Picks 3 unused quotes and renders Noto Nastaliq Urdu + English SVG overlays
- `src/storage.js` — Uploads JPEG buffers to Cloudinary (`ig-bot` folder)
- `src/instagram.js` — Carousel publisher, caption builder, and 60-day token refresh (`graph.facebook.com` & `graph.instagram.com`)
- `src/notify.js` — Telegram failure alert sender
- `src/state.js` — Atomic read/write for `data/state.json`
- `src/retry.js` — Exponential backoff retry helper
- `src/logger.js` — Daily file logger (`logs/YYYY-MM-DD.log`) with secret redaction
- `scripts/` — `post-topic.js`, `approve-topics.js`, `preflight.js`, `refresh-token.js`, `check-missed-posts.js`, `test-*.js`

---

## Local Setup

1. **Requirements:** Node.js 20+ and fonts (`Noto Sans`, `Noto Serif`, and `Noto Nastaliq Urdu` if using quotes).
   ```bash
   fc-list | grep -i nastaliq
   ```
2. **Install dependencies:**
   ```bash
   npm ci
   ```
3. **Configure environment:**
   ```bash
   cp .env.example .env
   ```
   - **Required:** `CF_ACCOUNT_ID`, `CF_API_TOKEN`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `IG_USER_ID`, `IG_ACCESS_TOKEN`
   - **Recommended for Facebook Login auto-refresh:** `FB_APP_ID`, `FB_APP_SECRET`
   - **Optional (graceful degradation):** `BOT_MODE` (`themes` or `topics`), `TOPICS_PER_DAY` (default `2`), `GEMINI_API_KEY`, `HF_TOKEN`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
   - **Timezone:** `TZ=Asia/Karachi`

4. **Run preflight check:**
   ```bash
   npm run check
   npm run check:online
   ```

---

## Instagram Token Setup & Auto-Refresh

- **Facebook Login (`graph.facebook.com`, tokens starting with `EAA`):**
  1. Link your Instagram Professional (Business/Creator) account to a Facebook Page.
  2. In Meta Graph API Explorer, select **Get User Access Token** with `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement`.
  3. Set `IG_USER_ID`, `IG_ACCESS_TOKEN`, `FB_APP_ID`, and `FB_APP_SECRET` in `.env`, then run:
     ```bash
     npm run refresh-token
     ```
     This exchanges the 1-hour token for a **60-day token** saved in `data/state.json` (`src/config.js` prefers `state.json` over `.env` and auto-refreshes every 30 days).
- **Instagram Login (`graph.instagram.com`):**
  - Uses `GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token` automatically when `IG_ACCESS_TOKEN` does not start with `EAA`.

---

## Verification & Helper Commands

- **Preflight & live API ping:** `npm run check` / `npm run check:online`
- **Dry run (themes mode):** `npm run dry-run` or `node src/index.js --dry-run --theme=abstract`
- **Dry run (topics mode):** `node scripts/post-topic.js --dry-run --allow-unapproved --topic-id=11`
- **Preview 3 topics with different hooks:** `npm run preview:3` (saves rendered slides to `output/` and logs every slide text plus the caption)
- **Text-only preview (no image API use):** `npm run preview:text` (logs the same slide texts and captions without generating images; useful when the daily image quota is exhausted)
- **Find trending topic suggestions:** `npm run trends` (writes unapproved suggestions to `data/suggestions.json`; never publishes)
- **Approve trending suggestions:**
  ```bash
  npm run approve -- --list
  npm run approve -- S-20261130-04
  ```
  Only approved suggestions are copied into `topics.json`. Set `CAPTION_AI_NOTE=` in `.env` to remove the `Illustrated with AI.` caption line.
- **Approve topics for posting:**
  ```bash
  node scripts/approve-topics.js --list
  node scripts/approve-topics.js --ids=2,11,21
  node scripts/approve-topics.js --next=10
  ```
- **14-day schedule & no-repeat check:** `node scripts/test-schedule.js`
- **Cloudflare single image test:** `node scripts/test-cloudflare.js`
- **Cloudinary upload test:** `node scripts/test-cloudinary.js`
- **Manual token refresh:** `npm run refresh-token`

---

## Oracle Cloud Always Free VPS Deployment

1. Create an **Always Free Ubuntu** compute instance on Oracle Cloud. Open **SSH (port 22) only** in the security list.
2. Set the server timezone to Pakistan time:
   ```bash
   sudo timedatectl set-timezone Asia/Karachi
   ```
3. Install Node.js 20, git, and fonts:
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
   sudo apt update
   sudo apt install -y nodejs git fonts-noto-core fonts-noto-extra fontconfig
   fc-list | grep -i nastaliq
   ```
4. Clone your private repository, install dependencies, copy `.env`, and verify everything:
   ```bash
   git clone <YOUR_PRIVATE_REPO_URL> /home/ubuntu/ig-bot
   cd /home/ubuntu/ig-bot
   npm ci
   nano .env
   npm run check:online
   npm run dry-run
   ```
   *(If you want the VPS to post history topics from `topics.json`, set `BOT_MODE=topics` in `.env` and approve topics with `node scripts/approve-topics.js --next=10`, then test `npm run topic:dry-run`.)*
5. **Quick deploy** (or manual cron):
   ```bash
   # Automated setup (installs deps, fonts, sets up cron):
   bash scripts/deploy.sh

   # --- OR manual cron (crontab -e; UTC times shown): ---
   0 14 * * * cd /home/ubuntu/ig-bot && /usr/bin/node src/trends.js >> logs/cron.log 2>&1
   30 14 * * * cd /home/ubuntu/ig-bot && /usr/bin/node src/index.js >> logs/cron.log 2>&1
   0 16 * * * cd /home/ubuntu/ig-bot && /usr/bin/node scripts/check-missed-posts.js >> logs/cron.log 2>&1
   0 22 * * 6 cd /home/ubuntu/ig-bot && /usr/bin/node scripts/refresh-token.js >> logs/cron.log 2>&1
   ```
   *(Note: Cron runs `src/index.js` without `--dry-run`, which checks `BOT_MODE` in `.env` and posts up to `TOPICS_PER_DAY` topics. It tracks the daily count in `data/state.json` to avoid duplicates.)*
6. **Keep the instance active & backed up:** Check `logs/cron.log` and `logs/YYYY-MM-DD.log` weekly. Keep the repository (without `.env` or `data/state.json`) backed up on GitHub, and store a copy of `.env` somewhere safe.
7. **2-day missed-post alert:** `scripts/check-missed-posts.js` runs daily at 21:00 via cron and sends a Telegram alert if no successful post is recorded in `data/state.json` for 2+ days.
