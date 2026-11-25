const { loadConfig } = require('../src/config');
const { readState } = require('../src/state');
const { getKarachiDateString } = require('../src/logger');
const { sendTelegram } = require('../src/notify');
const logger = require('../src/logger');

loadConfig({ required: [] });

function daysSince(olderDateStr, newerDateStr) {
  const [y1, m1, d1] = olderDateStr.split('-').map(Number);
  const [y2, m2, d2] = newerDateStr.split('-').map(Number);
  return Math.floor((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

async function main() {
  const state = readState();
  const today = getKarachiDateString();

  if (!state.lastPostDate) {
    logger.warn('No successful post has ever been recorded in state.json.');
    await sendTelegram(`ig-bot alert (${today}): No successful post recorded yet.`);
    return;
  }

  const gapDays = daysSince(state.lastPostDate, today);
  if (gapDays >= 2) {
    const msg = `ig-bot alert (${today}): No successful post recorded for ${gapDays} days (last post: ${state.lastPostDate}).`;
    logger.warn(msg);
    await sendTelegram(msg);
  } else {
    logger.info(`Post health OK (lastPostDate=${state.lastPostDate}, gapDays=${gapDays}).`);
  }
}

main().catch((err) => {
  logger.error(`check-missed-posts failed: ${err.message}`);
  process.exit(1);
});
