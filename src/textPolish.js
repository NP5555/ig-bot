// Caption polishing + linting, adapted from the ideas in
// Jakeschincariol/instagram-agent-skill (MIT): strip invisible characters,
// normalise typography, remove AI "slop" phrasing, then check the caption the
// way a scrolling stranger reads it.

const INVISIBLE_RE = /[\u{200B}-\u{200D}\u{2060}\u{FEFF}\u{00AD}\u{180E}\u{2061}-\u{2064}\u{E0000}-\u{E007F}]/gu;

// Plain-English replacements for stock AI/marketing phrasing.
const SLOP_REPLACEMENTS = [
  [/\bgame[- ]?changer\b/gi, 'big change'],
  [/\bleverage\b/gi, 'use'],
  [/\bunlock(?:ing)?\b/gi, 'open up'],
  [/\bseamless(?:ly)?\b/gi, 'smooth'],
  [/\bsupercharge\b/gi, 'boost'],
  [/\brevolutioni[sz](?:e|ing|ed)\b/gi, 'change'],
  [/\bdive into\b/gi, 'look at'],
  [/\bin today's video\b/gi, 'here'],
  [/\bstop scrolling\b/gi, 'one thing'],
  [/\byou won't believe\b/gi, 'surprising'],
  [/\bwithout further ado\b/gi, ''],
  [/\bat the end of the day\b/gi, 'finally'],
  [/\bembark(?:ing|ed)?\b/gi, 'start'],
  [/\bdelving\b/gi, 'looking'],
  [/\bever[- ]evolving\b/gi, 'changing'],
  [/\btapestry\b/gi, 'mix'],
  [/\bnavigate\b/gi, 'handle'],
  [/\bfoster(?:ing|ed)?\b/gi, 'build'],
  [/\brobust\b/gi, 'solid'],
];

const TYPOGRAPHY = [
  [/\u2014/g, ', '],       // em dash
  [/\u2013/g, '-'],        // en dash
  [/\u2018|\u2019/g, "'"], // curly single quotes
  [/\u201C|\u201D/g, '"'], // curly double quotes
  [/\u2026/g, '...'],     // ellipsis
  [/\u00A0|\u2009|\u202F/g, ' '],
];

function stripInvisible(text) {
  return String(text || '').replace(INVISIBLE_RE, '');
}

function normalizeTypography(text) {
  let out = String(text || '');
  for (const [pattern, replacement] of TYPOGRAPHY) out = out.replace(pattern, replacement);
  return out;
}

function humanize(text) {
  let out = stripInvisible(text);
  out = normalizeTypography(out);
  for (const [pattern, replacement] of SLOP_REPLACEMENTS) out = out.replace(pattern, replacement);
  return out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([,.;:!?])/g, '$1')
    .replace(/,\s*,+/g, ',')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

const HASHTAG_RE = /(?:^|\s)(#[A-Za-z0-9_]+)/g;
const FILLER_TAGS = new Set([
  '#viral', '#fyp', '#explore', '#explorepage', '#foryou', '#foryoupage', '#trending',
  '#instagood', '#love', '#follow', '#followme', '#like4like', '#reels', '#reelsinstagram',
  '#viralreels', '#instadaily', '#photooftheday',
]);
const CONCRETE_RE = /\$\s?\d|\b\d[\d,.]*\b|\b[A-Z][a-z]{2,}\b/;
const GREETING_RE = /^(hey|hi|hello|what'?s up|assalam|salam|good (morning|evening))\b/i;
const PREAMBLE_RE = /^(in this (video|reel)|today i|i want to talk about|let'?s talk about)\b/i;
const ASKS = [
  [/\bcomment (?:the word |below|["“])?/i, 'comment'],
  [/\b(?:dm|message) me\b/i, 'DM'],
  [/\bsave (?:this|it)\b/i, 'save'],
  [/\bshare (?:this|it)\b/i, 'share'],
  [/\bfollow (?:me|for|us)\b/i, 'follow'],
  [/\blink in (?:my )?bio\b/i, 'link in bio'],
  [/\b(?:swipe|tap) (?:through|left|right|for|to)\b/i, 'swipe'],
  [/\bwhich\b[^?\n]*\?/i, 'question'],
  [/\btell me\b|\bwhat would you\b/i, 'question'],
];

/** Tiny hook panel inspired by the 5-property hook score (frontload, specificity, stakes, address, brevity). */
function scoreHook(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const line = words.join(' ');
  const first3 = words.slice(0, 3).join(' ');

  const frontload = GREETING_RE.test(line) || PREAMBLE_RE.test(line) ? 0 : 100;
  const specificity = Math.min(100, (CONCRETE_RE.test(line) ? 60 : 20) + Math.min(40, words.length * 2));
  const stakes = /\b(why|what|how|changed|first|last|nobody|secret|survived|lost|found|built|never)\b/i.test(line) ? 90 : 55;
  const address = /\byou\b|\byour\b|^\w+\?$/i.test(line) || /^(what|why|how|can|did|do|is|was)\b/i.test(line) ? 90 : 50;
  const brevity = words.length <= 8 ? 100 : words.length <= 12 ? 70 : words.length <= 16 ? 40 : 10;
  const score = Math.round((frontload + specificity + stakes + address + brevity) / 5);
  return {
    score,
    checks: { frontload, specificity, stakes, address, brevity },
    first3,
    dealbreaker: GREETING_RE.test(line) ? 'greeting' : PREAMBLE_RE.test(line) ? 'preamble' : null,
  };
}

/**
 * Lint a caption the way the Instagram feed reads it.
 * Statuses: PASS | WARN | FAIL.
 */
function lintCaption(text, { keywords = [], truncate = 125, hashtagLimit = 5 } = {}) {
  const raw = String(text || '');
  const caption = raw.trim();
  const chars = caption.length;
  const firstLine = caption.split('\n')[0].trim();
  const tags = [...caption.matchAll(HASHTAG_RE)].map((m) => m[1]);
  const asks = [...new Set(ASKS.filter(([re]) => re.test(caption)).map(([, name]) => name))];
  const hook = scoreHook(firstLine);
  const checks = [];
  const add = (check, status, detail) => checks.push({ check, status, detail });

  add('LENGTH', chars <= 2200 ? 'PASS' : 'FAIL', `${chars} / 2200 characters`);

  if (!firstLine) add('FIRST LINE', 'FAIL', 'caption opens on a blank line');
  else if (/^[#@]/.test(firstLine)) add('FIRST LINE', 'FAIL', 'opens on a hashtag or mention');
  else if (firstLine.length > truncate) add('FIRST LINE', 'WARN', `${firstLine.length} chars, gets cut at ${truncate}`);
  else add('FIRST LINE', 'PASS', `${firstLine.length} chars, lands whole`);

  add('HOOK', hook.score >= 65 ? 'PASS' : hook.score >= 45 ? 'WARN' : 'FAIL',
    `score ${hook.score}` + (hook.dealbreaker ? `, dealbreaker: ${hook.dealbreaker}` : '') + `, opens "${hook.first3}"`);

  add('HASHTAGS', tags.length <= hashtagLimit ? 'PASS' : 'FAIL', `${tags.length} / ${hashtagLimit} tags`);
  const filler = tags.filter((t) => FILLER_TAGS.has(t.toLowerCase()));
  if (filler.length) add('FILLER TAGS', 'WARN', filler.join(' '));

  add('ONE ASK', asks.length === 1 ? 'PASS' : asks.length === 0 ? 'WARN' : 'WARN',
    asks.length ? asks.join(', ') : 'no call to action');

  const missing = (keywords || []).filter((k) => k && !caption.toLowerCase().includes(String(k).toLowerCase()));
  if ((keywords || []).length) add('SEARCH TERMS', missing.length ? 'WARN' : 'PASS', missing.length ? `missing: ${missing.join(', ')}` : 'all present');

  return {
    ok: checks.every((c) => c.status !== 'FAIL'),
    checks,
    hook,
    hashtags: tags,
  };
}

module.exports = {
  stripInvisible,
  normalizeTypography,
  humanize,
  scoreHook,
  lintCaption,
  FILLER_TAGS,
};
