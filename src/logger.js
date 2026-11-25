const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const LOGS_DIR = path.join(ROOT_DIR, 'logs');
const DEFAULT_TZ = 'Asia/Karachi';

function getKarachiDateString(date = new Date(), timeZone = process.env.TZ || DEFAULT_TZ) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function getTimestamp(date = new Date(), timeZone = process.env.TZ || DEFAULT_TZ) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second}`;
}

function redactSecrets(text) {
  let out = String(text ?? '');
  const secretKeys = [
    'CF_API_TOKEN',
    'HF_TOKEN',
    'CLOUDINARY_API_KEY',
    'CLOUDINARY_API_SECRET',
    'IG_ACCESS_TOKEN',
    'FB_APP_SECRET',
    'TELEGRAM_BOT_TOKEN',
    'GEMINI_API_KEY',
  ];
  for (const key of secretKeys) {
    const val = process.env[key];
    if (val && val.length > 4) {
      out = out.split(val).join(`[REDACTED:${key}]`);
    }
  }
  return out;
}

function writeLog(level, message) {
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  const now = new Date();
  const dateStr = getKarachiDateString(now);
  const ts = getTimestamp(now);
  const safeMessage = redactSecrets(message);
  const line = `[${ts}] [${level}] ${safeMessage}`;

  const logFile = path.join(LOGS_DIR, `${dateStr}.log`);
  fs.appendFileSync(logFile, line + '\n', 'utf8');

  if (level === 'ERROR') {
    console.error(line);
  } else {
    console.log(line);
  }
}

module.exports = {
  LOGS_DIR,
  getKarachiDateString,
  info: (msg) => writeLog('INFO', msg),
  warn: (msg) => writeLog('WARN', msg),
  error: (msg) => writeLog('ERROR', msg),
};
