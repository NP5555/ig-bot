const { getThemeForDate } = require('../src/schedule');
const { PROMPT_BANK, pickPrompts, pruneUsedPrompts } = require('../src/prompts');

function main() {
  for (const [theme, list] of Object.entries(PROMPT_BANK)) {
    console.log(`Prompt bank "${theme}": ${list.length} prompts`);
    if (list.length < 30) {
      throw new Error(`Theme "${theme}" has fewer than 30 prompts (${list.length})`);
    }
  }

  console.log('\nNext 14 days (Asia/Karachi):');
  let usedPrompts = [];
  const seenIn14Days = new Set();
  const baseNow = new Date();

  for (let offset = 0; offset < 14; offset++) {
    const simDate = new Date(baseNow.getTime() + offset * 86400000);
    const { date, weekday, theme } = getThemeForDate(simDate);
    usedPrompts = pruneUsedPrompts(usedPrompts, date);

    const picks = pickPrompts(theme, 3, { usedPrompts, dateStr: date });
    console.log(`\nDay ${offset + 1}: ${date} (${weekday}) -> ${theme}`);

    for (const { basePrompt, fullPrompt } of picks) {
      if (seenIn14Days.has(basePrompt)) {
        throw new Error(`Repeated prompt detected within 14 days: "${basePrompt}"`);
      }
      seenIn14Days.add(basePrompt);
      usedPrompts.push({ date, theme, prompt: basePrompt });
      console.log(`  - ${fullPrompt}`);
    }
  }

  console.log(`\nPASS: 14 days simulated, ${seenIn14Days.size} unique prompts picked, 0 repeats.`);
}

main();
