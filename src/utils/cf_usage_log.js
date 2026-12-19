import fs from 'fs';
import path from 'path';
import { isDryRun } from '../config.js';
import { logger } from './logger.js';

const ROOT_DIR = process.cwd();
const CF_USAGE_LOG_FILE = path.join(ROOT_DIR, 'data', 'cf_usage_log.json');

export const CF_DAILY_NEURON_LIMIT = 10000;
export const CF_FLUX_SCHNELL_TILES_1024 = 4; // 4 x 512x512 tiles in native 1024x1024 output
export const CF_NEURONS_PER_TILE = 4.8;
export const CF_NEURONS_PER_STEP_PER_TILE = 9.6;
export const CF_DEFAULT_STEPS = 4;

/**
 * Returns YYYY-MM-DD in UTC (Cloudflare daily Neuron allowance resets at 00:00 UTC).
 * @param {Date|string|number} [input=new Date()]
 * @returns {string}
 */
export function getUtcDateString(input = new Date()) {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

/**
 * Calculates Cloudflare Workers AI Neurons for @cf/black-forest-labs/flux-1-schnell:
 * 4.80 Neurons per 512x512 tile + 9.60 Neurons per step per tile.
 * @param {number} [steps=4]
 * @param {number} [tiles=4]
 * @returns {number}
 */
export function calculateFluxSchnellNeurons(
  steps = CF_DEFAULT_STEPS,
  tiles = CF_FLUX_SCHNELL_TILES_1024
) {
  const safeSteps = Math.max(1, Math.min(8, Number(steps) || CF_DEFAULT_STEPS));
  const safeTiles = Math.max(1, Number(tiles) || CF_FLUX_SCHNELL_TILES_1024);
  return Number((safeTiles * (CF_NEURONS_PER_TILE + safeSteps * CF_NEURONS_PER_STEP_PER_TILE)).toFixed(2));
}

/**
 * Loads daily Cloudflare Neuron usage log from data/cf_usage_log.json.
 * @returns {Object<string, { neurons_used: number, images_generated: number, last_topic_id?: string, updated_at?: string }>}
 */
export function loadCfUsageLog() {
  try {
    if (fs.existsSync(CF_USAGE_LOG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CF_USAGE_LOG_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (err) {
    logger.warn(`[CF Quota] Failed to read data/cf_usage_log.json: ${err.message}`);
  }
  return {};
}

/**
 * Returns today's (UTC) Cloudflare Neuron usage and remaining allowance.
 */
export function getTodayCfUsage(now = new Date(), logOverride = null) {
  const utcDate = getUtcDateString(now);
  const log = logOverride && typeof logOverride === 'object' ? logOverride : loadCfUsageLog();
  const entry = log[utcDate] || {};
  const neuronsUsed = Number(entry.neurons_used || 0);
  const imagesGenerated = Number(entry.images_generated || 0);
  return {
    date: utcDate,
    neurons_used: Number(neuronsUsed.toFixed(2)),
    images_generated: imagesGenerated,
    remaining_neurons: Number(Math.max(0, CF_DAILY_NEURON_LIMIT - neuronsUsed).toFixed(2)),
    limit: CF_DAILY_NEURON_LIMIT,
  };
}

/**
 * Checks whether spending estimatedNeurons fits inside Cloudflare's 10,000 Neurons/day UTC limit.
 */
export function canSpendCfNeurons(estimatedNeurons, extraInRun = 0, now = new Date(), logOverride = null) {
  const usage = getTodayCfUsage(now, logOverride);
  const projected = usage.neurons_used + Number(extraInRun || 0) + Number(estimatedNeurons || 0);
  return {
    allowed: projected <= CF_DAILY_NEURON_LIMIT,
    projected: Number(projected.toFixed(2)),
    usage,
  };
}

/**
 * Persists daily Cloudflare Neuron usage into data/cf_usage_log.json.
 * Automatically skipped during DRY_RUN=true.
 */
export function recordCfNeuronUsage({
  neurons = 0,
  images = 0,
  topicId = '',
  now = new Date(),
} = {}) {
  const addNeurons = Number(neurons || 0);
  const addImages = Number(images || 0);
  if (addNeurons <= 0 && addImages <= 0) return null;

  if (isDryRun()) {
    logger.info(
      `[CF Quota] DRY_RUN=true -> would record ${addNeurons.toFixed(2)} Neurons (${addImages} image(s)) (skipped).`
    );
    return null;
  }

  const utcDate = getUtcDateString(now);
  const log = loadCfUsageLog();
  const prev = log[utcDate] || { neurons_used: 0, images_generated: 0 };
  const next = {
    neurons_used: Number((Number(prev.neurons_used || 0) + addNeurons).toFixed(2)),
    images_generated: Number(prev.images_generated || 0) + addImages,
    last_topic_id: String(topicId || prev.last_topic_id || ''),
    updated_at: new Date().toISOString(),
  };
  log[utcDate] = next;

  const dir = path.dirname(CF_USAGE_LOG_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(CF_USAGE_LOG_FILE, JSON.stringify(log, null, 2) + '\n', 'utf8');
  logger.success(
    `[CF Quota] Saved UTC ${utcDate} usage: ${next.neurons_used}/${CF_DAILY_NEURON_LIMIT} Neurons (${next.images_generated} image(s)).`
  );
  return { date: utcDate, ...next };
}
