import fs from 'fs';
import path from 'path';
import { config, isDryRun, isYouTubeUploadEnabled } from './config.js';
import { logger } from './utils/logger.js';
import { ensureAudioBeds } from './utils/audio_beds.js';
import { generateSlot2Content } from './content/slot2_devotional.js';
import { generateSlot4Content } from './content/slot4_scriptures.js';
import { generateVoiceover, generateDialogueVoiceover } from './generator/tts.js';
import { generateAssSubtitles } from './generator/subtitles.js';
import { generateVisualBackground } from './generator/visual_synth.js';
import { buildShortVideo, getMediaDuration } from './generator/video_builder.js';
import { uploadShort, isUploadLimitExceeded } from './youtube/uploader.js';
import { publishToMetaReels } from './social/meta_publisher.js';
import { recordPublishedTopic, recordUsedClip } from './utils/publish_history.js';
import { recordVisualsLogEntries } from './utils/visuals_log.js';
import { getISTDateString, hasPostedTodayIST } from './utils/posted_log.js';
import { recordCfNeuronUsage } from './utils/cf_usage_log.js';

/**
 * Resolves slot locked strictly to Hindu Mythology (Ramayana, Mahabharata, Puranas, Bhakti tales).
 * Non-mythology slots (cricket, news, comedy, baby, construction) are permanently disabled.
 * @param {string} [slot='slot4']
 * @returns {'slot2'|'slot4'}
 */
export function resolvePipelineSlot(slot = 'slot4') {
  const normalized = String(slot || 'slot4').trim().toLowerCase();
  if (!normalized || normalized === 'auto' || normalized === 'slot4' || normalized.includes('scrip') || normalized.includes('myth') || normalized.includes('epic')) {
    return 'slot4';
  }
  if (normalized === 'slot2' || normalized.includes('devo') || normalized.includes('sanatan') || normalized.includes('bhakti')) {
    return 'slot2';
  }
  throw new Error(
    `Slot "${slot}" is disabled. Only Hindu mythology slots ('slot4' / 'slot2') are enabled.`
  );
}

/**
 * Generates the complete 1080x1920 Hindu Mythology Reel video without uploading.
 * @param {string} slot - 'slot4' | 'slot2' | 'auto'
 * @param {string} [customTopic] - Optional topic filter
 * @returns {Promise<Object>} Generated video details and metadata
 */
export async function generateShortVideo(slot = 'slot4', customTopic = null) {
  slot = resolvePipelineSlot(slot);
  // Ensure background audio beds exist
  await ensureAudioBeds();

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const slotDir = path.join(config.outputDir, `${timestamp}_${slot}`);
  fs.mkdirSync(slotDir, { recursive: true });

  logger.info(`=== Starting Media Pipeline for [${slot.toUpperCase()}] ===`);

  // 1. Generate Slot Content (Hindu Mythology only)
  const content = slot === 'slot2'
    ? await generateSlot2Content(customTopic)
    : await generateSlot4Content(customTopic);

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

  // 4. Generate 1080x1920 Visual Background (5-6 script-matched scenes + varied Ken Burns)
  const totalVisualDuration = introDuration + audioDuration + 0.8;
  const visualBgPath = path.join(slotDir, 'visual_bg.mp4');
  const bgResult = await generateVisualBackground({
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
    scenePrompts: content.scenePrompts || [],
    topicId: content.topic_id || null,
    characters: content.characters || [],
    sourceScripture: content.source_scripture || '',
    searchTerms: content.searchTerms || [],
    primaryPlayer: content.primaryPlayer,
    team: content.team,
    statBadge: content.statBadge,
    customTopic,
    comparisonData: content.comparisonData,
    deity: content.deity,
    epic: content.epic,
    beats: content.beats,
  });
  const visualsUsed = Array.isArray(bgResult?.visuals) ? bgResult.visuals : [];
  const usedAiVisuals = visualsUsed.some((v) => v.source === 'cloudflare_ai');
  const cfNeuronsUsed = Number(
    visualsUsed
      .filter((v) => v.source === 'cloudflare_ai')
      .reduce((sum, v) => sum + Number(v.neurons_used || 0), 0)
      .toFixed(2)
  );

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

  // Record published topic and primary video clip into publish_history.json (skipped when DRY_RUN=true)
  if (!isDryRun()) {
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
  }

  return {
    slot,
    slotName: content.slotName,
    topic_id: content.topic_id || null,
    title: content.title,
    hook: content.hook || content.headline || content.title,
    headline: content.headline || content.title,
    moral: content.moral || '',
    source_scripture: content.source_scripture || '',
    cta_word: content.cta_word || '',
    characters: content.characters || [],
    searchTerms: content.searchTerms || [],
    description: content.description,
    metaCaption: content.metaCaption || content.description,
    youtubeTitle: content.youtubeTitle || content.hook || content.title,
    youtubeDescription: content.youtubeDescription || content.description,
    captionHook: content.captionHook || content.hook || '',
    hashtags: content.hashtags || [],
    tags: content.tags,
    voiceScript: content.voiceScript || '',
    categoryId: content.categoryId,
    videoPath: finalVideoPath,
    coverPath: buildResult.coverPath,
    visuals: visualsUsed,
    usedAiVisuals,
    cfNeuronsUsed,
    duration: buildResult.duration || audioDuration,
    fileSize: buildResult.fileSize || (fs.existsSync(finalVideoPath) ? fs.statSync(finalVideoPath).size : 0),
    slotDir,
  };
}

/**
 * Generates and publishes a Reel across configured platforms.
 * Respects DRY_RUN=true and ENABLE_YOUTUBE_UPLOAD (default: false).
 * Cleanly skips post if fewer than 5 unique script-matched visuals succeed.
 */
export async function publishShort(slot = 'slot4', customTopic = null, privacyStatus = null) {
  if (!isDryRun() && hasPostedTodayIST()) {
    const todayIst = getISTDateString();
    logger.info(`Already posted a reel today (IST: ${todayIst}). Exiting cleanly without posting.`);
    return {
      skipped: true,
      reason: 'alreadyPostedTodayIST',
      upload: { success: false, skipped: true, reason: 'alreadyPostedTodayIST' },
      meta: { published: false, skipped: true, reason: 'alreadyPostedTodayIST' },
    };
  }

  let generated;
  try {
    generated = await generateShortVideo(slot, customTopic);
  } catch (err) {
    if (err.name === 'InsufficientSceneVisualsError') {
      if (isDryRun()) {
        logger.warn(`⚠️ [DRY_RUN=true] Skipping post cleanly: ${err.message}`);
        return {
          skipped: true,
          reason: err.message,
          upload: { success: false, skipped: true, reason: 'insufficientVisuals' },
          meta: { published: false, skipped: true, reason: 'insufficientVisuals' },
        };
      }
      logger.error(`❌ Skipping post due to insufficient unique/matched visuals (no fallback clips used): ${err.message}`);
      throw err;
    }
    throw err;
  }

  if (isDryRun()) {
    logger.info('[Pipeline] DRY_RUN=true -> skipping all uploads, posted_log.json, and visuals_log.json updates.');
    return {
      ...generated,
      dryRun: true,
      upload: { success: false, skipped: true, reason: 'DRY_RUN=true' },
      meta: { published: false, skipped: true, reason: 'DRY_RUN=true' },
    };
  }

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
        topicId: generated.topic_id,
        youtubeTitle: generated.youtubeTitle,
        youtubeDescription: generated.youtubeDescription,
        usedAiVisuals: Boolean(generated.usedAiVisuals),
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
      topicId: generated.topic_id,
      captionHook: generated.captionHook || '',
      moral: generated.moral || '',
      sourceScripture: generated.source_scripture || '',
      ctaWord: generated.cta_word || '',
      hashtags: generated.hashtags || [],
      usedAiVisuals: Boolean(generated.usedAiVisuals),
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
      recordVisualsLogEntries(generated.visuals || []);
      const cfCount = (generated.visuals || []).filter((v) => v.source === 'cloudflare_ai').length;
      if (cfCount > 0 || generated.cfNeuronsUsed > 0) {
        recordCfNeuronUsage({
          neurons: generated.cfNeuronsUsed || 0,
          images: cfCount,
          topicId: generated.topic_id || '',
        });
      }
      recordPublishedTopic({
        slot: generated.slot || slot,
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
