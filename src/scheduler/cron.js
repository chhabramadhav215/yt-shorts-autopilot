import cron from 'node-cron';
import { config } from '../config.js';
import { logger } from '../utils/logger.js';
import { publishShort } from '../pipeline.js';
import { notifyTelegramUpload } from '../telegram/bot.js';

export function startScheduler() {
  logger.info('Local cron scheduler is PAUSED (disabled by default; use GitHub Actions workflow or uncomment cron to run).');
  logger.info(`Target daily schedule (when enabled): 7:30 PM IST ("${config.cron.slot4}", TZ=${config.cron.timezone})`);
  // Local node-cron jobs intentionally disabled so nothing auto-posts unexpectedly.
  return;
}
