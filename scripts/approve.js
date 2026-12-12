const fs = require('fs');
const { loadConfig } = require('../src/config');
const logger = require('../src/logger');
const { loadTopicsFile, saveTopicsFile, extractKeyFacts } = require('../src/topics');
const { sanitizeTopicScene } = require('../src/imagePrompts');
const { SUGGESTIONS_PATH } = require('../src/trends');
const { sendTelegram } = require('../src/notify');

function readSuggestions() {
  if (!fs.existsSync(SUGGESTIONS_PATH)) return [];
  const parsed = JSON.parse(fs.readFileSync(SUGGESTIONS_PATH, 'utf8'));
  return Array.isArray(parsed.suggestions) ? parsed.suggestions : [];
}

function writeSuggestions(suggestions) {
  const tmp = `${SUGGESTIONS_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ generatedAt: new Date().toISOString(), suggestions }, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, SUGGESTIONS_PATH);
}

function buildImagePrompt(topicTitle) {
  // Keep the scene generic: Wikipedia extracts often name real people, which
  // IMAGE_PROMPTS.md forbids in image prompts.
  const title = String(topicTitle || '');
  let scene = 'historic architecture and landscape';
  if (/\b(battle|war|siege|naval|army|conquest)\b/i.test(title)) scene = 'historic battlefield and period setting';
  else if (/\b(discovery|science|invention|gravity|vaccine)\b/i.test(title)) scene = 'antique scientific setting';
  return sanitizeTopicScene(`Painted illustration of ${title}, ${scene}`);
}

function approve(id) {
  const suggestions = readSuggestions();
  const suggestion = suggestions.find((s) => String(s.id) === String(id));
  if (!suggestion) {
    throw new Error(`Suggestion "${id}" not found in data/suggestions.json`);
  }
  if (suggestion.needsReview) {
    throw new Error(`Suggestion "${id}" is marked needs review; fix its extract before approving.`);
  }
  if (suggestion.copiedToTopics) {
    logger.info(`Suggestion "${id}" was already copied into topics.json.`);
    return null;
  }

  const data = loadTopicsFile();
  const nextId = data.topics.reduce((max, t) => Math.max(max, Number(t.id) || 0), 0) + 1;
  const today = logger.getKarachiDateString(new Date());

  const extract = String(suggestion.extract || '').replace(/\s+/g, ' ').trim();
  const keyFacts = extractKeyFacts(extract, 5);
  const summarySentences = (extract.match(/[^.!?]+[.!?]+/g) || [extract])
    .map((s) => s.trim())
    .filter(Boolean);
  let summary = summarySentences.slice(0, 2).join(' ').trim();
  if (!summary) summary = extract.slice(0, 320);

  data.topics.push({
    id: nextId,
    title: suggestion.title,
    category: suggestion.category || 'World History',
    summary,
    extract,
    keyFacts,
    image_prompt: buildImagePrompt(suggestion.title),
    approved: true,
    posted: false,
    postedDate: null,
    source: 'Wikipedia',
    sourceUrl: suggestion.sourceUrl,
    onThisDayDate: suggestion.onThisDayDate || (suggestion.suggestedOn === today ? today : null),
    approvedFromSuggestion: suggestion.id,
  });
  saveTopicsFile(data);

  suggestion.approved = true;
  suggestion.copiedToTopics = true;
  writeSuggestions(suggestions);

  logger.info(`Approved suggestion "${id}" as topic #${nextId}: "${suggestion.title}".`);
  return nextId;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--list') || args.length === 0) {
    const suggestions = readSuggestions();
    if (!suggestions.length) {
      console.log('No suggestions yet. Run: node src/trends.js');
      return;
    }
    for (const s of suggestions) {
      console.log(
        `${s.id} | ${s.approved ? 'approved' : 'pending'} | ${s.needsReview ? 'needs-review' : 'ok'} ` +
        `| ${s.category} | score ${s.score} | ${s.title}`
      );
    }
    return;
  }

  const id = args[0];
  const topicId = approve(id);
  if (topicId) {
    await sendTelegram(`ig-bot: approved "${id}" into the posting queue as topic #${topicId}.`, loadConfig({ required: [] }));
  }
}

main().catch((err) => {
  logger.error(`Approve failed: ${err.message}`);
  process.exit(1);
});
