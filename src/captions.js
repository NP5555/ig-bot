const { countWords } = require('./copywriter');
const { humanize, lintCaption } = require('./textPolish');

// Instagram caps hashtags at 5 per post/reel (since Dec 2025).
const MAX_HASHTAGS = 5;

// A4: 2 broad, 3 topic-specific, 2 region-specific hashtags, rotated per post.
const BROAD_TAGS = ['#History', '#DidYouKnow', '#HistoryFacts', '#LearnHistory'];
const GENERIC_TOPIC_TAGS = ['#HistoricalFacts', '#HistoryTime', '#PastAndPresent', '#StoriesFromThePast'];

const REGION_TAGS = {
  'Pakistan & Subcontinent': [
    ['#PakistanHistory', '#SouthAsia'],
    ['#Subcontinent', '#PakistanHeritage'],
    ['#MughalHistory', '#Pakistan'],
  ],
  'World History': [
    ['#WorldHistory', '#GlobalHistory'],
    ['#HistoryLovers', '#WorldHistory'],
    ['#HistoryBuff', '#GlobalHistory'],
  ],
  'Science & Discovery': [
    ['#ScienceHistory', '#Discovery'],
    ['#ScienceFacts', '#Innovation'],
    ['#HistoryOfScience', '#Discoveries'],
  ],
};

const REGION_LABELS = {
  'Pakistan & Subcontinent': 'Pakistan history',
  'World History': 'world history',
  'Science & Discovery': 'science history',
};

function tagFromText(text) {
  return '#' + String(text || '').replace(/[^a-zA-Z0-9]+/g, '');
}

function topicTags(topic, variant) {
  const words = String(topic.title || '')
    .replace(/^(the|a|an)\s+/i, '')
    .split(/[^a-zA-Z0-9]+/)
    .filter((w) => w.length > 3 && !/^\d+$/.test(w));
  const tags = words.slice(0, 3).map(tagFromText);
  let i = 0;
  while (tags.length < 3) {
    const candidate = GENERIC_TOPIC_TAGS[(variant + i) % GENERIC_TOPIC_TAGS.length];
    if (!tags.includes(candidate)) tags.push(candidate);
    i++;
  }
  return tags.slice(0, 3);
}

function regionTags(category, variant) {
  const sets = REGION_TAGS[category] || REGION_TAGS['World History'];
  return sets[variant % sets.length];
}

function enforceLength(caption, hashtags, detail) {
  let parts = caption.split('\n');
  const tagLineIndex = parts.findIndex((line) => line.startsWith('#'));
  let currentTags = [...hashtags];
  let currentDetail = detail;

  while (parts.join('\n').length > 600 && currentTags.length > 6) {
    currentTags.pop();
    parts[tagLineIndex] = currentTags.join(' ');
  }

  if (parts.join('\n').length > 600 && currentDetail.length > 180) {
    currentDetail = currentDetail.slice(0, 180).replace(/\s+\S*$/, '') + '...';
    const detailIndex = parts.findIndex((line) => line === detail);
    if (detailIndex >= 0) parts[detailIndex] = currentDetail;
  }

  return { caption: parts.join('\n'), hashtags: currentTags };
}

/**
 * A4 caption builder. `copy` comes from src/copywriter.js.
 * `config.captionAiNote` can be set to '' to remove the disclosure line.
 */
function buildCaption(topic, copy, config = {}, { hashtagSetIndex = 0 } = {}) {
  if (!copy || !copy.captionLead || !copy.captionDetail) {
    throw new Error('buildCaption requires captionLead and captionDetail from copywriter');
  }

  const lead = String(copy.captionLead).trim();
  const detail = String(copy.captionDetail).trim();
  const regionLabel = REGION_LABELS[topic.category] || 'history';
  const question = `Which ${regionLabel} story should we cover next? Comment below.`;
  const reminder = 'Save this for later and follow for a new story every day.';

  const hashtags = [...new Set([
    BROAD_TAGS[hashtagSetIndex % BROAD_TAGS.length],
    ...topicTags(topic, hashtagSetIndex).slice(0, 2),
    ...regionTags(topic.category, hashtagSetIndex),
  ])].slice(0, MAX_HASHTAGS);

  const aiNote = config.captionAiNote !== undefined
    ? config.captionAiNote
    : (process.env.CAPTION_AI_NOTE !== undefined ? process.env.CAPTION_AI_NOTE : 'Illustrated with AI.');
  const sourceLine = topic.sourceUrl ? 'Source: Wikipedia' : null;

  const musicCredit = config.reelMusicCredit || '';
  const parts = [lead, '', detail, '', question, reminder, '', hashtags.join(' ')];
  if (sourceLine) parts.push(sourceLine);
  if (musicCredit) parts.push(musicCredit);
  if (aiNote) parts.push(aiNote);

  const sized = enforceLength(parts.join('\n'), hashtags, detail);
  const caption = humanize(sized.caption);
  const lint = lintCaption(caption);
  return {
    caption,
    hashtags: sized.hashtags,
    nextHashtagSetIndex: hashtagSetIndex + 1,
    length: caption.length,
    leadWords: countWords(lead),
    lint,
  };
}

module.exports = {
  BROAD_TAGS,
  REGION_TAGS,
  MAX_HASHTAGS,
  buildCaption,
};
