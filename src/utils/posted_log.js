import fs from 'fs';
import path from 'path';
import { logger } from './logger.js';
import { isDryRun } from '../config.js';
import { isTopicRecentlyPublished } from './publish_history.js';

const ROOT_DIR = process.cwd();
const POSTED_LOG_FILE = path.join(ROOT_DIR, 'data', 'posted_log.json');

function normalizeStr(str = '') {
  return String(str)
    .toLowerCase()
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenOverlap(a = '', b = '') {
  const wordsA = new Set(normalizeStr(a).split(' ').filter((w) => w.length > 3));
  const wordsB = new Set(normalizeStr(b).split(' ').filter((w) => w.length > 3));
  if (wordsA.size === 0 || wordsB.size === 0) return 0;
  let common = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) common++;
  }
  return (2 * common) / (wordsA.size + wordsB.size);
}

/**
 * Loads all entries from data/posted_log.json.
 * @returns {Array<{ topic_id: string, title: string, platform: string, post_id: string, date: string }>}
 */
export function loadPostedLog() {
  try {
    if (fs.existsSync(POSTED_LOG_FILE)) {
      const raw = fs.readFileSync(POSTED_LOG_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && Array.isArray(parsed.entries)) return parsed.entries;
    }
  } catch (err) {
    logger.warn(`[Posted Log] Failed to read posted_log.json: ${err.message}`);
  }
  return [];
}

/**
 * Saves entries array to data/posted_log.json.
 * Skipped automatically when DRY_RUN=true.
 */
export function savePostedLog(entries) {
  if (isDryRun()) {
    logger.info('[Posted Log] DRY_RUN=true -> skipping write to data/posted_log.json.');
    return entries;
  }
  const dir = path.dirname(POSTED_LOG_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(POSTED_LOG_FILE, JSON.stringify(entries, null, 2) + '\n', 'utf8');
  return entries;
}

/**
 * Checks whether a topic_id or title has already been posted (permanently locked in posted_log.json).
 * @param {string} topicId
 * @param {string} [title='']
 * @returns {boolean}
 */
export function isTopicAlreadyPosted(topicId, title = '') {
  const entries = loadPostedLog();
  const targetId = String(topicId || '').trim().toLowerCase();
  const normTitle = normalizeStr(title);

  for (const entry of entries) {
    const entryId = String(entry.topic_id || '').trim().toLowerCase();
    if (targetId && entryId === targetId) {
      return true;
    }
    if (normTitle && entry.title) {
      const entryTitle = normalizeStr(entry.title);
      if (entryTitle === normTitle || tokenOverlap(normTitle, entryTitle) >= 0.72) {
        return true;
      }
    }
  }

  if (title && isTopicRecentlyPublished(title, 365)) {
    return true;
  }

  return false;
}

/**
 * Checks if a specific platform upload has already succeeded for a topic_id
 * (or within the current run window), preventing retry loops from re-uploading.
 * @param {string} topicId
 * @param {string} platform - 'instagram' | 'facebook' | 'youtube'
 * @returns {boolean}
 */
export function isPlatformAlreadyPosted(topicId, platform) {
  if (!topicId || !platform) return false;
  const targetId = String(topicId).trim().toLowerCase();
  const targetPlat = String(platform).trim().toLowerCase();
  const entries = loadPostedLog();
  return entries.some(
    (e) =>
      String(e.topic_id || '').trim().toLowerCase() === targetId &&
      String(e.platform || '').trim().toLowerCase() === targetPlat &&
      Boolean(e.post_id)
  );
}

/**
 * Records a successful platform upload immediately into data/posted_log.json.
 * Respects DRY_RUN=true (no-op).
 * @param {Object} entry
 * @param {string} entry.topic_id
 * @param {string} entry.title
 * @param {string} entry.platform - 'instagram' | 'facebook' | 'youtube'
 * @param {string} entry.post_id
 * @param {string} [entry.date]
 */
export function recordPostedLogEntry({ topic_id, title, platform, post_id, date = new Date().toISOString() }) {
  if (isDryRun()) {
    logger.info(`[Posted Log] DRY_RUN=true -> would record ${platform} post for "${topic_id}" (skipped).`);
    return null;
  }
  if (!topic_id || !platform || !post_id) {
    logger.warn(`[Posted Log] Incomplete entry ignored (topic_id=${topic_id}, platform=${platform}, post_id=${post_id}).`);
    return null;
  }

  const entries = loadPostedLog();
  const cleanEntry = {
    topic_id: String(topic_id),
    title: String(title || '').slice(0, 140),
    platform: String(platform).toLowerCase(),
    post_id: String(post_id),
    date: date || new Date().toISOString(),
  };

  const duplicate = entries.some(
    (e) =>
      e.topic_id === cleanEntry.topic_id &&
      e.platform === cleanEntry.platform &&
      e.post_id === cleanEntry.post_id
  );

  if (!duplicate) {
    entries.push(cleanEntry);
    savePostedLog(entries);
    logger.success(`[Posted Log] Saved ${cleanEntry.platform} post (${cleanEntry.post_id}) for topic "${cleanEntry.topic_id}".`);
  }
  return cleanEntry;
}
