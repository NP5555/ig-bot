#!/usr/bin/env bash
# deploy.sh — Set up ig-bot on a fresh VPS (Ubuntu/Debian)
# Run as: bash scripts/deploy.sh
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_DIR"

echo "=== ig-bot VPS Deployment Setup ==="

# 1. Install system dependencies (Node.js 20+, fonts, sharp deps)
if ! command -v node &>/dev/null || [[ "$(node -v | tr -d 'v' | cut -d. -f1)" -lt 20 ]]; then
  echo "Installing Node.js 20..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

echo "Installing fonts and build tools..."
sudo apt-get install -y fonts-noto fonts-noto-cjk build-essential
# Inter is preferred for slide text; fall back to Noto Sans if unavailable on this distro.
sudo apt-get install -y fonts-inter 2>/dev/null || true

# 2. Install npm dependencies
echo "Installing npm packages..."
npm ci --production

# 3. Check .env exists
if [[ ! -f .env ]]; then
  echo "ERROR: .env file not found. Copy .env.example to .env and fill in your keys."
  exit 1
fi

# 4. Create required directories
mkdir -p data logs output

# 5. Run offline preflight check
echo ""
echo "Running offline preflight check..."
node scripts/preflight.js

# 6. Set up cron jobs
CRON_FILE="/tmp/igbot_cron_$$"
(crontab -l 2>/dev/null || true) | grep -v 'ig-bot' | grep -v 'post-topic' | grep -v 'check-missed' > "$CRON_FILE" || true

# Trending topic suggestions: 7:00 PM PKT (14:00 UTC), before the post job
echo "0 14 * * * cd $REPO_DIR && /usr/bin/node src/trends.js >> logs/cron.log 2>&1 # ig-bot trends" >> "$CRON_FILE"

# Daily post: 7:30 PM PKT (14:30 UTC)
echo "30 14 * * * cd $REPO_DIR && /usr/bin/node src/index.js >> logs/cron.log 2>&1 # ig-bot daily" >> "$CRON_FILE"

# Missed-post check: 9:00 PM PKT (16:00 UTC)
echo "0 16 * * * cd $REPO_DIR && /usr/bin/node scripts/check-missed-posts.js >> logs/cron.log 2>&1 # ig-bot missed check" >> "$CRON_FILE"

# Token refresh check: Every Sunday at 3:00 AM PKT (22:00 UTC Saturday)
echo "0 22 * * 6 cd $REPO_DIR && /usr/bin/node scripts/refresh-token.js >> logs/cron.log 2>&1 # ig-bot token refresh" >> "$CRON_FILE"

crontab "$CRON_FILE"
rm -f "$CRON_FILE"

echo ""
echo "=== Deployment Complete ==="
echo ""
echo "Cron jobs installed:"
crontab -l | grep ig-bot
echo ""
echo "Schedule (Asia/Karachi):"
echo "  • 7:00 PM daily  — Suggest trending topics (approval required)"
echo "  • 7:30 PM daily  — Post 2 topic carousels"
echo "  • 9:00 PM daily  — Check for missed posts"
echo "  • 3:00 AM Sunday — Token refresh"
echo ""
echo "Next steps:"
echo "  1. Run 'npm run check:online' to verify live API connections"
echo "  2. Run 'node src/index.js --dry-run' to test image generation"
echo "  3. Monitor: tail -f logs/cron.log"
echo ""
read -r REMAINING_TOPICS TOPICS_PER_DAY < <(node <<'NODE'
const fs = require('fs');
const remaining = require('./topics.json').topics.filter((t) => t.approved && !t.posted).length;
const line = fs.readFileSync('.env', 'utf8').split(/\r?\n/).find((l) => l.startsWith('TOPICS_PER_DAY='));
const perDay = Math.max(1, Number(line ? line.split('=')[1] : 2) || 2);
console.log(remaining, perDay);
NODE
)
echo "At ${TOPICS_PER_DAY} topics/day, your ${REMAINING_TOPICS} remaining topics will last ~$(( (REMAINING_TOPICS + TOPICS_PER_DAY - 1) / TOPICS_PER_DAY )) days."
echo "Add more topics to topics.json when needed."
