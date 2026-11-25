const { loadConfig } = require('../src/config');
const { refreshToken } = require('../src/instagram');
const { sendTelegram } = require('../src/notify');
const logger = require('../src/logger');

async function main() {
  const config = loadConfig({ required: ['IG_ACCESS_TOKEN'] });
  logger.info('Refreshing Instagram long-lived access token...');
  const result = await refreshToken(config);
  logger.info(`Token refresh completed at ${result.updatedAt}`);
}

main().catch(async (err) => {
  logger.error(`Token refresh failed: ${err.message}`);
  await sendTelegram(`ig-bot alert: Instagram token refresh failed: ${err.message}`).catch(() => {});
  process.exit(1);
});
