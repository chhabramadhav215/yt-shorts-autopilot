import fs from 'fs';
import path from 'path';
import { config, isYouTubeUploadEnabled } from './config.js';
import { logger } from './utils/logger.js';
import { ensureAudioBeds } from './utils/audio_beds.js';
import { generateSlot1Content } from './content/slot1_entertainment.js';
import { generateSlot2Content } from './content/slot2_devotional.js';
import { generateSlot3Content } from './content/slot3_news.js';
import { generateSlot4Content } from './content/slot4_scriptures.js';
import { generateSlot5Content } from './content/slot5_cricket.js';
import { generateSlot6Content } from './content/slot6_explainer.js';
import { generateVoiceover, generateDialogueVoiceover } from './generator/tts.js';
import { generateAssSubtitles } from './generator/subtitles.js';
import { generateVisualBackground } from './generator/visual_synth.js';
import { buildShortVideo, getMediaDuration } from './generator/video_builder.js';
import { uploadShort, isUploadLimitExceeded } from './youtube/uploader.js';
import { publishToMetaReels } from './social/meta_publisher.js';
import { recordPublishedTopic, recordUsedClip } from './utils/publish_history.js';

/**
 * Resolves automatic Mythology/Sanatan slot based on IST time (morning/pre-noon -> slot2, afternoon/evening -> slot4).
 * Keeps explicit manual slot overrides intact when specified.
 * @param {string} [slot='auto']
 * @param {Date} [now=new Date()]
 * @returns {string}
 */
export function resolvePipelineSlot(slot = 'auto', now = new Date()) {
  const normalized = String(slot || 'auto').trim().toLowerCase();
  if (normalized && normalized !== 'auto') {
    return normalized;
  }
  const istMinutesTotal = now.getUTCHours() * 60 + now.getUTCMinutes() + 330;
  const istHour = Math.floor((istMinutesTotal % 1440) / 60);
  return istHour < 12 ? 'slot2' : 'slot4';
}

/**
 * Generates the complete 1080x1920 Short video without uploading
 * @param {string} slot - 'slot1' | 'slot2' | 'slot3' | 'slot4' | 'slot5' | 'slot6' | 'auto'
 * @param {string} [customTopic] - Optional user override
 * @returns {Promise<Object>} Generated video details and metadata
 */
export async function generateShortVideo(slot, customTopic = null) {
  slot = resolvePipelineSlot(slot);
  // Ensure background audio beds exist
  await ensureAudioBeds();

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const slotDir = path.join(config.outputDir, `${timestamp}_${slot}`);
  fs.mkdirSync(slotDir, { recursive: true });

  logger.info(`=== Starting Media Pipeline for [${slot.toUpperCase()}] ===`);

  // 1. Generate Slot Content
  let content;
  if (slot === 'slot1') {
    content = await generateSlot1Content(customTopic);
  } else if (slot === 'slot2') {
    content = await generateSlot2Content(customTopic);
  } else if (slot === 'slot3') {
    content = await generateSlot3Content(customTopic);
  } else if (slot === 'slot4') {
    content = await generateSlot4Content(customTopic);
  } else if (slot === 'slot5') {
    content = await generateSlot5Content(customTopic);
  } else if (slot === 'slot6') {
    content = await generateSlot6Content(customTopic);
  } else {
    throw new Error(`Unknown slot identifier: ${slot}. Use 'slot1', 'slot2', 'slot3', 'slot4', 'slot5', or 'slot6'.`);
  }

  logger.slot(slot, `Title: "${content.title}"`);

  // 2. Synthesize Voiceover (TTS) - Supports Multi-Voice 2-Character Dialogues
  let voiceoverResult;
  if (content.dialogueLines && Array.isArray(content.dialogueLines) && content.dialogueLines.length > 0) {
    voiceoverResult = await generateDialogueVoiceover({
      dialogueLines: content.dialogueLines,
      outputDir: slotDir,
      defaultAdultVoice: content.adultVoice || 'hi-IN-MadhurNeural',
      defaultBabyVoice: content.voice || 'hi-IN-SwaraNeural',
      adultPitch: content.adultPitch || '+0Hz',
      adultRate: content.adultRate || '+4%',
      babyPitch: content.pitch || '+38%',
      babyRate: content.rate || '+6%',
    });
  } else {
    voiceoverResult = await generateVoiceover({
      text: content.voiceScript,
      voice: content.voice,
      outputDir: slotDir,
      pitch: content.pitch,
      rate: content.rate,
    });
  }

  const audioDuration = await getMediaDuration(voiceoverResult.audioPath);
  logger.info(`Voiceover duration: ${audioDuration.toFixed(1)} seconds`);

  // Handle Slot 4 Audio Timing (Narration starts at 0.0s)
  const isDualAudio = Boolean(content.isDualAudio);
  const introDuration = isDualAudio ? (content.introDuration || 0) : 0;

  // 3. Generate Styled Bold English Subtitles (Burned-in for global reach)
  const subtitlesPath = path.join(slotDir, 'subtitles.ass');
  generateAssSubtitles({
    metadataPath: voiceoverResult.metadataPath,
    outputPath: subtitlesPath,
    slotType: slot,
    englishText: content.subtitleText || content.englishSubtitles,
    segments: content.segments,
    fallbackText: content.subtitleText || content.englishSubtitles || content.voiceScript,
    audioDuration,
    timeOffsetMs: Math.round(introDuration * 1000),
    shlokIntroText: content.shlokEnglish || content.shlokSanskrit || '',
  });

  // 4. Generate 1080x1920 Visual Background (with blur margins for clips)
  const totalVisualDuration = introDuration + audioDuration + 0.8;
  const visualBgPath = path.join(slotDir, 'visual_bg.mp4');
  await generateVisualBackground({
    slotType: slot,
    duration: totalVisualDuration,
    outputPath: visualBgPath,
    title: content.title,
    headline: content.headline || content.title,
    clipPath: content.clipPath,
    epicBadge: content.epicBadge,
    themeType: content.themeType,
    visualQuery: content.visualQuery,
    secondaryQuery: content.secondaryQuery,
    altQueries: content.altQueries,
    visualSceneQueries: content.visualSceneQueries,
    primaryPlayer: content.primaryPlayer,
    team: content.team,
    statBadge: content.statBadge,
    customTopic,
    comparisonData: content.comparisonData,
    deity: content.deity,
    epic: content.epic,
    beats: content.beats,
  });

  // 5. Final Video Compilation (Clean Dual-Audio mix + subtitles burn)
  const finalVideoPath = path.join(slotDir, 'short_final.mp4');
  const buildResult = await buildShortVideo({
    visualVideoPath: visualBgPath,
    voiceoverPath: voiceoverResult.audioPath,
    backgroundMusicPath: content.bgMusicPath,
    clipAudioPath: content.clipPath,
    sfxAudioPath: content.sfxAudioPath,
    subtitlesPath,
    outputPath: finalVideoPath,
    isDualAudio,
    introDuration,
  });

  // Record published topic and primary video clip into publish_history.json
  try {
    recordPublishedTopic({
      slot,
      title: content.title,
      headline: content.headline || content.title,
    });
    if (content.clipPath) {
      recordUsedClip(path.basename(content.clipPath), slot);
    }
  } catch (err) {
    logger.warn(`Failed to record publish history: ${err.message}`);
  }

  return {
    slot,
    slotName: content.slotName,
    title: content.title,
    headline: content.headline || content.title,
    description: content.description,
    captionHook: content.captionHook || '',
    commentQuestion: content.commentQuestion || '',
    hashtags: content.hashtags || [],
    tags: content.tags,
    categoryId: content.categoryId,
    videoPath: finalVideoPath,
    coverPath: buildResult.coverPath,
    duration: audioDuration,
    slotDir,
  };
}

/**
 * Generates and publishes a Short across configured platforms.
 * YouTube upload is controlled by ENABLE_YOUTUBE_UPLOAD (default: false).
 * Proceeds directly to Meta Reels (Instagram & Facebook) when YouTube upload is disabled.
 * @param {string} slot - 'slot1' | 'slot2' | 'slot3' | 'slot4' | 'slot5' | 'slot6'
 * @param {string} [customTopic] - Optional topic
 * @param {string} [privacyStatus] - Optional privacy override
 */
export async function publishShort(slot, customTopic = null, privacyStatus = null) {
  const generated = await generateShortVideo(slot, customTopic);
  const youtubeEnabled = isYouTubeUploadEnabled();

  let uploadResult = null;
  if (youtubeEnabled) {
    logger.info(`Uploading Short to YouTube...`);
    try {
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
    logger.info('YouTube upload disabled (ENABLE_YOUTUBE_UPLOAD !== "true"). Skipping YouTube upload and proceeding to Meta Reels...');
    uploadResult = {
      success: false,
      skipped: true,
      reason: 'disabled',
      url: 'Skipped (disabled via ENABLE_YOUTUBE_UPLOAD)',
      title: generated.title,
      privacyStatus: privacyStatus || config.youtube.privacyStatus,
    };
  }

  let metaResult = null;
  try {
    metaResult = await publishToMetaReels({
      videoPath: generated.videoPath,
      title: generated.title,
      description: generated.description,
      tags: generated.tags,
      slot: generated.slot || slot,
      captionHook: generated.captionHook || '',
      commentQuestion: generated.commentQuestion || '',
      hashtags: generated.hashtags || [],
    });
  } catch (metaErr) {
    logger.warn(`Meta publishing encountered an error: ${metaErr.message}`);
    metaResult = { published: false, error: metaErr.message };
  }

  const youtubeUrl = uploadResult?.success ? uploadResult.url : '';
  const instagramUrl = metaResult?.instagram?.permalink || '';
  const facebookUrl = metaResult?.facebook?.permalink || '';

  if (youtubeUrl || instagramUrl || facebookUrl) {
    try {
      recordPublishedTopic({
        slot,
        title: generated.title,
        headline: generated.headline || generated.title,
        url: youtubeUrl || instagramUrl || facebookUrl,
        youtubeUrl,
        instagramUrl,
        facebookUrl,
      });
    } catch (err) {
      logger.warn(`Failed to update publish history with URLs: ${err.message}`);
    }
  }

  return {
    ...generated,
    upload: uploadResult,
    meta: metaResult,
  };
}
