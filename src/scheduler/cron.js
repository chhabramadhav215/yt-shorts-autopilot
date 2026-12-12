import cron from 'node-cron';
import { config } from '../config.js';
import { logger } from '../utils/logger.js';
import { publishShort } from '../pipeline.js';
import { notifyTelegramUpload } from '../telegram/bot.js';

export function startScheduler() {
  logger.info('Initializing Daily Sanatan & Mythology Reels Scheduler (2 Reels/Day Niche Lock)...');
  logger.info(`Timezone: ${config.cron.timezone}`);
  logger.info(`Slot 2 (Sanatan Devotional): "${config.cron.slot2}" (09:30 AM IST)`);
  logger.info(`Slot 4 (Epic Scriptures):    "${config.cron.slot4}" (07:30 PM IST)`);

  // 1. Morning Peak Slot 2: Devotional / Sanatan Dharma (09:30 AM IST)
  cron.schedule(
    config.cron.slot2,
    async () => {
      logger.slot('slot2', 'Executing daily morning scheduled run: Sanatan Dharma & Devotional');
      try {
        const result = await publishShort('slot2');
        await notifyTelegramUpload(result);
      } catch (err) {
        logger.error('Scheduled Slot 2 error:', err.message);
      }
    },
    { timezone: config.cron.timezone }
  );

  // 2. Evening Peak Slot 4: Epic Hindu Scriptures & Untold Stories (07:30 PM IST)
  cron.schedule(
    config.cron.slot4,
    async () => {
      logger.slot('slot4', 'Executing daily evening scheduled run: Epic Scriptures (Mahabharata / Ramayana / Gita)');
      try {
        const result = await publishShort('slot4');
        await notifyTelegramUpload(result);
      } catch (err) {
        logger.error('Scheduled Slot 4 error:', err.message);
      }
    },
    { timezone: config.cron.timezone }
  );

  logger.success('Daily 2-Reel Sanatan & Mythology schedule is active and armed!');
}
