const { getKarachiDateString } = require('./logger');

/**
 * Editable weekday-to-theme schedule (evaluated in Asia/Karachi timezone).
 */
const WEEKLY_SCHEDULE = {
  Mon: 'abstract',
  Tue: 'flowers',
  Wed: 'truckart',
  Thu: 'abstract',
  Fri: 'flowers',
  Sat: 'truckart',
  Sun: 'abstract',
};

function getKarachiWeekday(date = new Date(), timeZone = 'Asia/Karachi') {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
  }).format(date);
}

function getThemeForDate(date = new Date(), timeZone = 'Asia/Karachi') {
  const weekday = getKarachiWeekday(date, timeZone);
  const theme = WEEKLY_SCHEDULE[weekday];
  if (!theme) {
    throw new Error(`No theme configured for weekday "${weekday}"`);
  }
  return {
    date: getKarachiDateString(date, timeZone),
    weekday,
    theme,
  };
}

module.exports = {
  WEEKLY_SCHEDULE,
  getKarachiWeekday,
  getThemeForDate,
};
