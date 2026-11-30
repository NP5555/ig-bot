const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const STATE_PATH = path.join(DATA_DIR, 'state.json');

const DEFAULT_STATE = {
  lastPostDate: null,
  lastMediaId: null,
  posts: [],
  usedPrompts: [],
  usedQuoteIds: [],
  manualReview: [],
  igToken: null,
  igTokenUpdatedAt: null,
};

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function readState() {
  try {
    if (!fs.existsSync(STATE_PATH)) {
      return { ...DEFAULT_STATE, posts: [], usedPrompts: [], usedQuoteIds: [] };
    }
    const raw = fs.readFileSync(STATE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_STATE,
      ...parsed,
      posts: Array.isArray(parsed.posts) ? parsed.posts : [],
      usedPrompts: Array.isArray(parsed.usedPrompts) ? parsed.usedPrompts : [],
      usedQuoteIds: Array.isArray(parsed.usedQuoteIds) ? parsed.usedQuoteIds : [],
      manualReview: Array.isArray(parsed.manualReview) ? parsed.manualReview : [],
    };
  } catch (err) {
    throw new Error(`Failed to read state file (${STATE_PATH}): ${err.message}`);
  }
}

function writeState(nextState) {
  ensureDir(DATA_DIR);
  const tmpPath = `${STATE_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(nextState, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, STATE_PATH);
}

function updateState(updater) {
  const current = readState();
  const updated = typeof updater === 'function' ? updater(current) : { ...current, ...updater };
  writeState(updated);
  return updated;
}

module.exports = {
  STATE_PATH,
  readState,
  writeState,
  updateState,
};
