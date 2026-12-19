import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { isDryRun } from '../config.js';
import { logger } from './logger.js';

const ROOT_DIR = process.cwd();
const VISUALS_LOG_FILE = path.join(ROOT_DIR, 'data', 'visuals_log.json');

/**
 * Computes SHA-256 hex digest of a Buffer or local file path.
 * @param {Buffer|string} input
 * @returns {string}
 */
export function computeImageSha256(input) {
  const buf = Buffer.isBuffer(input) ? input : fs.readFileSync(input);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Normalizes a remote image URL (especially Wikimedia Commons URLs) for deduplication.
 * @param {string} rawUrl
 * @returns {string}
 */
export function normalizeVisualSourceUrl(rawUrl = '') {
  if (!rawUrl) return '';
  try {
    const u = new URL(String(rawUrl).trim());
    let pathname = u.pathname;
    // Normalize Wikimedia /thumb/<h1/h2>/<file>/<width>px-<file> to base file path
    if (pathname.includes('/thumb/')) {
      const parts = pathname.split('/thumb/');
      const tailParts = (parts[1] || '').split('/');
      if (tailParts.length >= 3) {
        pathname = `${parts[0]}/${tailParts.slice(0, 3).join('/')}`;
      }
    }
    return `${u.protocol}//${u.hostname.toLowerCase()}${pathname}`;
  } catch {
    return String(rawUrl).split('?')[0].trim().toLowerCase();
  }
}

/**
 * Loads all visual entries from data/visuals_log.json.
 * @returns {Array<{ topic_id: string, scene: number, source: string, image_hash: string, license: string, date: string, source_url?: string }>}
 */
export function loadVisualsLog() {
  try {
    if (fs.existsSync(VISUALS_LOG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(VISUALS_LOG_FILE, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    logger.warn(`[Visuals Log] Failed to read visuals_log.json: ${err.message}`);
  }
  return [];
}

/**
 * Checks whether an image_hash or normalized source_url has already been used in any prior Reel.
 * @param {string} imageHash
 * @param {string} [sourceUrl='']
 * @returns {boolean}
 */
export function isVisualAlreadyUsed(imageHash, sourceUrl = '') {
  const log = loadVisualsLog();
  const normTargetUrl = normalizeVisualSourceUrl(sourceUrl);
  for (const entry of log) {
    if (imageHash && entry.image_hash === imageHash) return true;
    if (normTargetUrl && entry.source_url && normalizeVisualSourceUrl(entry.source_url) === normTargetUrl) {
      return true;
    }
  }
  return false;
}

/**
 * Records used scene visual entries to data/visuals_log.json ONLY after a real successful upload.
 * Skipped automatically when DRY_RUN=true.
 * @param {Array<Object>} entries
 * @returns {Array<Object>}
 */
export function recordVisualsLogEntries(entries = []) {
  if (isDryRun()) {
    logger.info('[Visuals Log] DRY_RUN=true -> skipping write to data/visuals_log.json.');
    return [];
  }
  if (!Array.isArray(entries) || entries.length === 0) return [];

  const existing = loadVisualsLog();
  const seen = new Set(existing.map((e) => `${e.topic_id}|${e.scene}|${e.image_hash}`));
  const added = [];
  const nowIso = new Date().toISOString();

  for (const item of entries) {
    if (!item?.topic_id || !item?.image_hash) continue;
    const record = {
      topic_id: String(item.topic_id),
      scene: Number(item.scene) || 1,
      source: String(item.source || 'unknown'),
      image_hash: String(item.image_hash),
      license: String(item.license || 'unknown'),
      date: item.date || nowIso,
    };
    if (item.source_url) {
      record.source_url = normalizeVisualSourceUrl(item.source_url);
    }
    const key = `${record.topic_id}|${record.scene}|${record.image_hash}`;
    if (!seen.has(key)) {
      seen.add(key);
      existing.push(record);
      added.push(record);
    }
  }

  if (added.length > 0) {
    const dir = path.dirname(VISUALS_LOG_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(VISUALS_LOG_FILE, JSON.stringify(existing, null, 2) + '\n', 'utf8');
    logger.success(`[Visuals Log] Recorded ${added.length} unique scene visual(s) in data/visuals_log.json.`);
  }
  return added;
}
