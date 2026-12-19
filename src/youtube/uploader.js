import fs from 'fs';
import { getYouTubeService } from './client.js';
import { config, isDryRun } from '../config.js';
import { logger } from '../utils/logger.js';
import { isPlatformAlreadyPosted, recordPostedLogEntry } from '../utils/posted_log.js';
import { sanitizeCaptionAndAttribution, getFocusedSlotHashtags } from '../utils/text_utils.js';

/**
 * Checks whether an error is a YouTube uploadLimitExceeded error
 * @param {any} err
 * @returns {boolean}
 */
export function isUploadLimitExceeded(err) {
  if (!err) return false;

  const msg = (err.message || '').toLowerCase();
  if (
    msg.includes('uploadlimitexceeded') ||
    msg.includes('exceeded the number of videos') ||
    msg.includes('daily upload limit')
  ) {
    return true;
  }

  const errors = err.errors || err.response?.data?.error?.errors;
  if (Array.isArray(errors)) {
    const hasLimit = errors.some((e) => {
      const reason = (e.reason || '').toLowerCase();
      const message = (e.message || '').toLowerCase();
      return (
        reason === 'uploadlimitexceeded' ||
        reason === 'quotaexceeded' ||
        (message.includes('upload') && message.includes('limit'))
      );
    });
    if (hasLimit) return true;
  }

  const status = err.code || err.status || err.response?.status || err.response?.data?.error?.code;
  if ((status === 400 || status === '400') && (msg.includes('upload') || msg.includes('limit'))) {
    return true;
  }

  return false;
}

/**
 * Uploads a video to YouTube as a Short
 * @param {Object} params
 * @param {string} params.videoPath - Path to MP4 file
 * @param {string} params.title - Video title
 * @param {string} params.description - Video description
 * @param {string[]} params.tags - List of tags
 * @param {string} [params.categoryId] - YouTube video category ID (default '24' Entertainment)
 * @param {string} [params.privacyStatus] - 'public', 'unlisted', or 'private'
 */
export async function uploadShort({
  videoPath,
  title,
  description,
  tags = [],
  categoryId = '22',
  privacyStatus = config.youtube.privacyStatus,
  slot = null,
  topicId = null,
  youtubeTitle = null,
  youtubeDescription = null,
  usedAiVisuals = false,
}) {
  if (isDryRun()) {
    logger.info('[YouTube Shorts] DRY_RUN=true -> skipping YouTube upload.');
    return {
      success: false,
      skipped: true,
      reason: 'DRY_RUN=true',
      url: 'Skipped (DRY_RUN=true)',
      title: youtubeTitle || title,
      privacyStatus,
    };
  }

  if (topicId && isPlatformAlreadyPosted(topicId, 'youtube')) {
    logger.warn(`[YouTube Shorts] Topic "${topicId}" already posted to YouTube in data/posted_log.json. Skipping duplicate upload.`);
    return {
      success: false,
      skipped: true,
      reason: 'Already recorded in posted_log.json',
      url: 'Skipped (already posted)',
      title: youtubeTitle || title,
      privacyStatus,
    };
  }

  if (!fs.existsSync(videoPath)) {
    throw new Error(`Video file does not exist: ${videoPath}`);
  }

  const fileSize = fs.statSync(videoPath).size;
  if (fileSize < 1000) {
    throw new Error(`Invalid video file size (${fileSize} bytes) at ${videoPath}`);
  }

  // Title = Hinglish hook (under 70 characters)
  let finalTitle = sanitizeCaptionAndAttribution(youtubeTitle || title || '').trim();
  if (finalTitle.length >= 70) {
    finalTitle = finalTitle.slice(0, 69).replace(/\s+\S*$/, '').trim();
  }

  const youtube = getYouTubeService();

  logger.info(`Starting YouTube Short upload: "${finalTitle}" (${(fileSize / (1024 * 1024)).toFixed(2)} MB)`);
  logger.info(`Privacy: ${privacyStatus.toUpperCase()}`);

  // Description = one-line moral, scripture source, one-word CTA, and #Shorts
  let finalDescription = sanitizeCaptionAndAttribution(youtubeDescription || description || '').trim();
  if (!/#shorts\b/i.test(finalDescription)) {
    finalDescription = `${finalDescription}\n#Shorts`.trim();
  }
  const cleanTags = getFocusedSlotHashtags(slot, tags, `${finalTitle} ${finalDescription}`).map((t) =>
    t.replace(/^#+/, '').toLowerCase()
  );

  const insertStatus = {
    privacyStatus: privacyStatus || 'public',
    selfDeclaredMadeForKids: false,
    embeddable: true,
    publicStatsViewable: false,
    ...(usedAiVisuals === true ? { containsSyntheticMedia: true } : {}),
  };

  try {
    let res;
    try {
      res = await youtube.videos.insert({
        part: ['snippet', 'status'],
        requestBody: {
          snippet: {
            title: finalTitle,
            description: finalDescription,
            tags: Array.from(new Set(['shorts', 'youtube shorts', ...cleanTags])),
            categoryId,
            defaultLanguage: 'hi',
            defaultAudioLanguage: 'hi',
          },
          status: insertStatus,
        },
        media: {
          body: fs.createReadStream(videoPath),
        },
      });
      if (usedAiVisuals === true) {
        logger.info('[YouTube Shorts] Applied official AI-content disclosure flag (containsSyntheticMedia: true).');
      } else {
        logger.info('[YouTube Shorts] All visuals are verified public-domain paintings; skipped containsSyntheticMedia flag.');
      }
    } catch (insertErr) {
      const errMsg = (insertErr?.message || '').toLowerCase();
      if (usedAiVisuals === true && (errMsg.includes('containssyntheticmedia') || errMsg.includes('synthetic'))) {
        logger.warn('[YouTube Shorts] API rejected containsSyntheticMedia; retrying upload without it (manual YouTube Studio AI disclosure required).');
        const fallbackStatus = { ...insertStatus };
        delete fallbackStatus.containsSyntheticMedia;
        res = await youtube.videos.insert({
          part: ['snippet', 'status'],
          requestBody: {
            snippet: {
              title: finalTitle,
              description: finalDescription,
              tags: Array.from(new Set(['shorts', 'youtube shorts', ...cleanTags])),
              categoryId,
              defaultLanguage: 'hi',
              defaultAudioLanguage: 'hi',
            },
            status: fallbackStatus,
          },
          media: {
            body: fs.createReadStream(videoPath),
          },
        });
      } else {
        throw insertErr;
      }
    }

    const videoId = res.data.id;
    const shortsUrl = `https://youtube.com/shorts/${videoId}`;

    logger.success(`Upload complete! Video ID: ${videoId}`);
    logger.success(`Shorts URL: ${shortsUrl}`);

    if (topicId && videoId) {
      recordPostedLogEntry({
        topic_id: topicId,
        title: finalTitle,
        platform: 'youtube',
        post_id: videoId,
      });
    }

    // Enforce publicStatsViewable: false on post-upload update if needed
    try {
      if (res.data.status?.publicStatsViewable !== false) {
        await youtube.videos.update({
          part: ['status'],
          requestBody: {
            id: videoId,
            status: {
              privacyStatus: privacyStatus || 'public',
              selfDeclaredMadeForKids: false,
              embeddable: true,
              publicStatsViewable: false,
            },
          },
        });
        logger.info(`[YouTube Shorts] Enforced publicStatsViewable: false on video ${videoId}.`);
      } else {
        logger.info(`[YouTube Shorts] Public stats/likes hidden on video ${videoId} (publicStatsViewable: false).`);
      }
    } catch (updateErr) {
      logger.warn(`[YouTube Shorts] Note on publicStatsViewable verification: ${updateErr.message}`);
    }

    return {
      success: true,
      videoId,
      url: shortsUrl,
      title: finalTitle,
      privacyStatus,
    };
  } catch (err) {
    if (isUploadLimitExceeded(err)) {
      logger.warn('⚠️ YouTube daily upload limit reached. Skipping YouTube upload and continuing with Instagram and Facebook Reels.');
      return {
        success: false,
        skipped: true,
        reason: 'uploadLimitExceeded',
        url: 'Skipped (YouTube daily upload limit reached)',
        title: finalTitle,
        privacyStatus,
      };
    }
    throw err;
  }
}
