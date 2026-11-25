const logger = require('./logger');

async function sendTelegram(message, config = {}) {
  const botToken = config.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN;
  const chatId = config.telegramChatId || process.env.TELEGRAM_CHAT_ID;

  if (!botToken || !chatId) {
    logger.warn('Telegram credentials not configured; skipping alert.');
    return false;
  }

  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const text = String(message).slice(0, 4000);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      logger.error(`Telegram alert failed (HTTP ${response.status}): ${body.slice(0, 200)}`);
      return false;
    }

    return true;
  } catch (err) {
    logger.error(`Telegram alert failed: ${err.message}`);
    return false;
  }
}

module.exports = {
  sendTelegram,
};
