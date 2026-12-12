import { generateShortVideo } from './pipeline.js';
import { uploadShort, isUploadLimitExceeded } from './youtube/uploader.js';
import { config, isYouTubeUploadEnabled } from './config.js';
import { logger } from './utils/logger.js';
import { checkYouTubeAuth } from './youtube/client.js';
import { publishToMetaReels } from './social/meta_publisher.js';
import { recordPublishedTopic } from './utils/publish_history.js';

/**
 * Resolves target slot from CLI args, environment variables, GitHub Actions schedule cron, or IST time.
 * Channel niche is locked to Mythology / Sanatan Stories (slot2 & slot4) for automatic runs,
 * while preserving explicit manual workflow_dispatch slot overrides.
 */
function resolveTargetSlot() {
  const explicitSlot = (process.env.TARGET_SLOT || process.argv[2] || '').trim().toLowerCase();
  if (explicitSlot && explicitSlot !== 'auto') {
    if (explicitSlot.includes('1')) return 'slot1';
    if (explicitSlot.includes('2') || explicitSlot.includes('devo') || explicitSlot.includes('sanatan')) return 'slot2';
    if (explicitSlot.includes('3')) return 'slot3';
    if (explicitSlot.includes('4') || explicitSlot.includes('scrip') || explicitSlot.includes('myth') || explicitSlot.includes('epic')) return 'slot4';
    if (explicitSlot.includes('5') || explicitSlot.includes('cric') || explicitSlot.includes('ipl')) return 'slot5';
    if (explicitSlot.includes('6') || explicitSlot.includes('explain') || explicitSlot.includes('tact') || explicitSlot.includes('auction')) return 'slot6';
  }

  const cronSchedule = (process.env.SCHEDULE_CRON || '').trim();
  if (cronSchedule) {
    // 9:30 AM IST (04:00 UTC) -> slot2 (Devotional / Sanatan Dharma)
    if (cronSchedule.includes('0 4')) return 'slot2';
    // 7:30 PM IST (14:00 UTC) -> slot4 (Epic Scriptures: Mahabharata, Ramayana, Bhagavad Gita)
    if (cronSchedule.includes('0 14')) return 'slot4';
  }

  // Fallback: Resolve by current Indian Standard Time (UTC + 5:30)
  // Morning / pre-noon runs -> slot2; afternoon / evening runs -> slot4
  const now = new Date();
  const utcHours = now.getUTCHours();
  const utcMinutes = now.getUTCMinutes();
  const istMinutesTotal = (utcHours * 60 + utcMinutes) + 330;
  const istHour = Math.floor((istMinutesTotal % 1440) / 60);
  const istMin = String(istMinutesTotal % 60).padStart(2, '0');

  logger.info(`Resolving Mythology/Sanatan slot based on current IST time: ${String(istHour).padStart(2, '0')}:${istMin}`);

  if (istHour < 12) return 'slot2'; // Morning / Pre-noon peak (09:30 AM IST) -> Devotional / Sanatan Dharma
  return 'slot4';                     // Afternoon / Evening peak (07:30 PM IST) -> Epic Scriptures
}

async function run() {
  const slot = resolveTargetSlot();
  const customTopic = process.env.CUSTOM_TOPIC || process.argv[3] || null;
  const privacyStatus = process.env.PRIVACY_STATUS || process.env.UPLOAD_PRIVACY || 'public';
  const youtubeEnabled = isYouTubeUploadEnabled();

  console.log('\n=============================================================');
  console.log(` 🚀 GITHUB ACTIONS CLOUD SHORTS PUBLISHER `);
  console.log(` Target Slot:    [${slot.toUpperCase()}]`);
  console.log(` Privacy Status: [${privacyStatus.toUpperCase()}]`);
  console.log(` YouTube Upload: [${youtubeEnabled ? 'ENABLED' : 'DISABLED (Meta Reels Only)'}]`);
  if (customTopic) console.log(` Custom Topic:   "${customTopic}"`);
  console.log('=============================================================\n');

  // Verify YouTube Authentication headlessly before starting heavy rendering only when enabled
  if (youtubeEnabled) {
    logger.info('Verifying YouTube OAuth authentication credentials...');
    const authStatus = await checkYouTubeAuth();
    if (!authStatus.authenticated) {
      throw new Error(`YouTube authentication check failed: ${authStatus.error}`);
    }
    logger.success(`Authenticated Channel: "${authStatus.channelTitle}" (ID: ${authStatus.channelId})`);
  } else {
    logger.info('YouTube upload disabled (ENABLE_YOUTUBE_UPLOAD !== "true"). Skipping YouTube OAuth credential verification.');
  }

  // 1. Run media pipeline: content -> TTS -> subtitles -> video synthesis
  const startTime = Date.now();
  const generated = await generateShortVideo(slot, customTopic);

  // 2. Upload to YouTube only when ENABLE_YOUTUBE_UPLOAD === 'true'
  let uploadResult = null;
  if (youtubeEnabled) {
    try {
      logger.info('Uploading Short to YouTube...');
      uploadResult = await uploadShort({
        videoPath: generated.videoPath,
        title: generated.title,
        description: generated.description,
        tags: generated.tags,
        categoryId: generated.categoryId,
        privacyStatus: privacyStatus || config.youtube.privacyStatus,
        slot: generated.slot || slot,
      });
    } catch (err) {
      if (isUploadLimitExceeded(err)) {
        logger.warn('⚠️ YouTube daily upload limit reached. Skipping YouTube upload and continuing with Instagram and Facebook Reels.');
        uploadResult = {
          success: false,
          skipped: true,
          reason: 'uploadLimitExceeded',
          url: 'Skipped (YouTube daily upload limit reached)',
          title: generated.title,
          privacyStatus: privacyStatus || config.youtube.privacyStatus,
        };
      } else {
        throw err;
      }
    }
  } else {
    uploadResult = {
      success: false,
      skipped: true,
      reason: 'disabled',
      url: 'Skipped (disabled via ENABLE_YOUTUBE_UPLOAD)',
      title: generated.title,
      privacyStatus: privacyStatus || config.youtube.privacyStatus,
    };
  }

  const result = {
    ...generated,
    upload: uploadResult,
  };
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

  console.log('\n-------------------------------------------------------------');
  if (result.upload?.success) {
    logger.success(`🎉 Video Published Successfully to YouTube in ${elapsed}s!`);
    console.log(`• Slot:         ${result.slotName}`);
    console.log(`• Title:        ${result.title}`);
    console.log(`• Privacy:      ${result.upload.privacyStatus.toUpperCase()}`);
    console.log(`• YouTube URL:  ${result.upload.url}`);
  } else if (result.upload?.reason === 'disabled') {
    logger.info(`🎬 Video Generated in ${elapsed}s! YouTube upload disabled; publishing directly to Instagram and Facebook Reels.`);
    console.log(`• Slot:         ${result.slotName}`);
    console.log(`• Title:        ${result.title}`);
    console.log(`• YouTube:      Skipped (disabled via ENABLE_YOUTUBE_UPLOAD)`);
  } else {
    logger.warn('⚠️ YouTube daily upload limit reached. Skipping YouTube upload and continuing with Instagram and Facebook Reels.');
    console.log(`• Slot:         ${result.slotName}`);
    console.log(`• Title:        ${result.title}`);
    console.log(`• YouTube:      Skipped (YouTube daily upload limit reached)`);
  }
  console.log('-------------------------------------------------------------\n');

  // Immediately publish to Instagram Reels & Facebook Reels if Meta credentials configured
  let metaResult = null;
  try {
    metaResult = await publishToMetaReels({
      videoPath: result.videoPath,
      title: result.title,
      description: result.description,
      tags: result.tags,
      slot: result.slot || slot,
      captionHook: result.captionHook || '',
      commentQuestion: result.commentQuestion || '',
      hashtags: result.hashtags || [],
    });

    // Explicitly print status for each platform so no failures or skips are silent
    if (metaResult.instagram?.permalink) {
      console.log(`• Instagram:    ${metaResult.instagram.permalink}`);
    } else if (metaResult.instagramError) {
      console.log(`• Instagram:    FAILED -> ${metaResult.instagramError}`);
    } else if (metaResult.instagramSkipped) {
      console.log(`• Instagram:    SKIPPED -> ${metaResult.instagramSkipReason || 'Not configured'}`);
    } else if (metaResult.skipped) {
      console.log(`• Instagram:    SKIPPED -> ${metaResult.reason || 'Meta credentials missing'}`);
    }

    if (metaResult.facebook?.permalink) {
      console.log(`• Facebook:     ${metaResult.facebook.permalink}`);
    } else if (metaResult.facebookError) {
      console.log(`• Facebook:     FAILED -> ${metaResult.facebookError}`);
    } else if (metaResult.facebookSkipped) {
      console.log(`• Facebook:     SKIPPED -> ${metaResult.facebookSkipReason || 'Not configured'}`);
    } else if (metaResult.skipped) {
      console.log(`• Facebook:     SKIPPED -> ${metaResult.reason || 'Meta credentials missing'}`);
    }
  } catch (err) {
    logger.warn(`Meta publishing encountered an error: ${err.message}`);
    console.log(`• Instagram:    FAILED -> ${err.message}`);
    console.log(`• Facebook:     FAILED -> ${err.message}`);
  }

  // Record published URLs (YouTube and/or Meta Reels) into publish_history.json
  const youtubeUrl = result.upload?.success ? result.upload.url : '';
  const instagramUrl = metaResult?.instagram?.permalink || '';
  const facebookUrl = metaResult?.facebook?.permalink || '';
  if (youtubeUrl || instagramUrl || facebookUrl) {
    try {
      recordPublishedTopic({
        slot,
        title: result.title,
        headline: result.headline || result.title,
        url: youtubeUrl || instagramUrl || facebookUrl,
        youtubeUrl,
        instagramUrl,
        facebookUrl,
      });
    } catch (_) {}
  }

  // Optional: Send Telegram notification if configured
  if (process.env.TELEGRAM_BOT_TOKEN && (process.env.TELEGRAM_ALLOWED_USER_ID || process.env.TELEGRAM_CHAT_ID)) {
    try {
      const chatId = process.env.TELEGRAM_ALLOWED_USER_ID || process.env.TELEGRAM_CHAT_ID;
      let text = `🎬 *Short Published Across Platforms*\n\n` +
        `*Slot:* ${result.slotName}\n` +
        `*Title:* ${result.title}\n`;
      if (result.upload?.success) {
        text += `*YouTube:* ${result.upload.url}\n`;
      } else if (result.upload?.reason === 'disabled') {
        text += `*YouTube:* Disabled (Meta Reels mode)\n`;
      } else {
        text += `*YouTube:* ${result.upload?.url || 'Skipped'}\n`;
      }
      if (metaResult?.instagram?.permalink) {
        text += `*Instagram Reel:* ${metaResult.instagram.permalink}\n`;
      } else if (metaResult?.instagramError) {
        text += `*Instagram Reel:* ❌ Failed (${metaResult.instagramError.slice(0, 80)})\n`;
      }
      if (metaResult?.facebook?.permalink) {
        text += `*Facebook Reel:* ${metaResult.facebook.permalink}\n`;
      } else if (metaResult?.facebookError) {
        text += `*Facebook Reel:* ❌ Failed (${metaResult.facebookError.slice(0, 80)})\n`;
      }
      text += `*Time:* ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST`;

      await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'Markdown' }),
      });
      logger.success('Sent publish notification to Telegram.');
    } catch (e) {
      logger.warn(`Could not send Telegram notification: ${e.message}`);
    }
  }
}

run().catch((err) => {
  logger.error('Cloud publishing job failed:', err);
  process.exit(1);
});
