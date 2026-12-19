import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { generateShortVideo } from './pipeline.js';
import { uploadShort, isUploadLimitExceeded } from './youtube/uploader.js';
import { config, isDryRun, isYouTubeUploadEnabled } from './config.js';
import { logger } from './utils/logger.js';
import { checkYouTubeAuth } from './youtube/client.js';
import { publishToMetaReels } from './social/meta_publisher.js';
import { recordPublishedTopic } from './utils/publish_history.js';
import { recordVisualsLogEntries } from './utils/visuals_log.js';
import { getISTDateString, hasPostedTodayIST } from './utils/posted_log.js';
import { getTodayCfUsage, recordCfNeuronUsage } from './utils/cf_usage_log.js';

function escapeXml(str = '') {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapLabelLines(text = '', maxChars = 42, maxLines = 4) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length > maxChars) {
      if (cur) lines.push(cur);
      cur = w;
      if (lines.length === maxLines - 1) break;
    } else {
      cur = next;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  // If truncated, add ellipsis cleanly
  const joinedLen = lines.join(' ').length;
  const fullLen = words.join(' ').length;
  if (lines.length === maxLines && joinedLen < fullLen) {
    lines[maxLines - 1] = lines[maxLines - 1].slice(0, Math.max(1, maxChars - 3)) + '...';
  }
  return lines;
}

/**
 * Generates a 3x2 contact sheet JPG showing all scene thumbnails with readable source labels:
 * - Wikimedia scenes: "Scene N | Wikimedia: File:..."
 * - Cloudflare AI scenes: "Scene N | AI: Hindu devotional art in the style of Raja Ravi Varma, ..."
 */
async function generateDryRunContactSheet(visuals = [], outputPath) {
  const cols = 3;
  const rows = Math.max(1, Math.ceil(visuals.length / cols));
  const cellW = 460;
  const cellH = 660;
  const labelH = 104;
  const pad = 16;
  const headerH = 56;
  const canvasW = pad + cols * (cellW + pad);
  const canvasH = headerH + pad + rows * (cellH + pad);

  const composites = [];

  const headerSvg = Buffer.from(
    `<svg width="${canvasW}" height="${headerH}">
      <rect width="100%" height="100%" fill="#16110d"/>
      <text x="20" y="37" fill="#f7c948" font-family="Arial, sans-serif" font-size="24" font-weight="bold">DRY-RUN SCENE CONTACT SHEET (${visuals.length} SCENES)</text>
    </svg>`
  );
  composites.push({ input: headerSvg, top: 0, left: 0 });

  for (let i = 0; i < visuals.length; i++) {
    const v = visuals[i];
    if (!v?.filePath || !fs.existsSync(v.filePath)) continue;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const left = pad + col * (cellW + pad);
    const top = headerH + pad + row * (cellH + pad);
    const sceneNum = v.scene || i + 1;

    const thumbBuf = await sharp(v.filePath)
      .resize(cellW, cellH - labelH, { fit: 'cover', position: 'centre' })
      .jpeg({ quality: 86 })
      .toBuffer();

    const isWikimedia = String(v.source || '').startsWith('wikimedia');
    const isCfAi = v.source === 'cloudflare_ai';
    const shortSource = isWikimedia ? 'WIKIMEDIA' : isCfAi ? 'AI (CLOUDFLARE)' : String(v.source || 'SOURCE').toUpperCase();
    const rawDetail = isWikimedia
      ? `Scene ${sceneNum} | Wikimedia: ${v.wikimedia_title || 'Unknown'}`
      : isCfAi
      ? `Scene ${sceneNum} | AI: ${v.prompt_used || ''}`
      : `Scene ${sceneNum} | ${v.source || 'Unknown'}`;

    const labelLines = wrapLabelLines(rawDetail, 49, 4);
    const lineEls = labelLines
      .map(
        (ln, idx) =>
          `<text x="10" y="${22 + idx * 21}" fill="#f5f5f5" font-family="Arial, sans-serif" font-size="14">${escapeXml(ln)}</text>`
      )
      .join('');

    const badgeSvg = Buffer.from(
      `<svg width="${cellW}" height="42">
        <rect x="0" y="0" width="${cellW}" height="42" fill="rgba(0,0,0,0.75)"/>
        <text x="12" y="28" fill="#ffffff" font-family="Arial, sans-serif" font-size="20" font-weight="bold">SCENE ${sceneNum}</text>
        <text x="${cellW - 12}" y="27" text-anchor="end" fill="#f7c948" font-family="Arial, sans-serif" font-size="14" font-weight="bold">${escapeXml(shortSource)}</text>
      </svg>`
    );

    const footerSvg = Buffer.from(
      `<svg width="${cellW}" height="${labelH}">
        <rect x="0" y="0" width="${cellW}" height="${labelH}" fill="#221912"/>
        ${lineEls}
      </svg>`
    );

    composites.push({ input: thumbBuf, top, left });
    composites.push({ input: badgeSvg, top, left });
    composites.push({ input: footerSvg, top: top + (cellH - labelH), left });
  }

  await sharp({
    create: {
      width: canvasW,
      height: canvasH,
      channels: 3,
      background: { r: 22, g: 17, b: 13 },
    },
  })
    .composite(composites)
    .jpeg({ quality: 88 })
    .toFile(outputPath);

  return outputPath;
}

/**
 * Writes a plain-text audit file documenting exact source, URL/prompt, school, categories, license, Neuron usage, and SHA-256 per scene.
 */
function writeDryRunSourcesFile(generated, istDate, outputPath) {
  const cfUsage = getTodayCfUsage();
  const lines = [
    'DRY-RUN VISUAL SOURCES AUDIT',
    '============================',
    `Date (IST):        ${istDate}`,
    `Topic ID:          ${generated.topic_id || ''}`,
    `Title:             ${generated.title || ''}`,
    `Scripture:         ${generated.source_scripture || ''}`,
    `Characters:        ${(generated.characters || []).join(', ')}`,
    `Scenes Count:      ${(generated.visuals || []).length}`,
    `Used AI Visuals:   ${generated.usedAiVisuals ? 'TRUE (is_ai_generated will be sent)' : 'FALSE (100% public-domain Wikimedia)'}`,
    `CF Neurons (Run):  ${Number(generated.cfNeuronsUsed || 0).toFixed(2)}`,
    `CF Quota (UTC):    ${cfUsage.neurons_used}/${cfUsage.limit} used before this dry run (date: ${cfUsage.date})`,
    '',
  ];

  for (const v of generated.visuals || []) {
    lines.push(`--- SCENE ${v.scene} ---`);
    lines.push(`Source Provider: ${v.source || ''}`);
    if (v.source === 'wikimedia') {
      lines.push(`Wikimedia File:    ${v.wikimedia_title || 'N/A'}`);
      lines.push(`Wikimedia URL:     ${v.page_url || v.source_url || 'N/A'}`);
      lines.push(`Positive Evidence: ${v.positive_evidence || 'N/A'}`);
      lines.push(`Artist / School:   ${v.artist_school || 'N/A'}`);
      lines.push(`Matched Terms:     ${(v.matched_terms || []).join(', ') || 'N/A'}`);
      lines.push(`Categories:        ${(v.matched_categories || []).join(' | ') || 'N/A'}`);
    } else {
      lines.push(`AI Prompt Used:    ${v.prompt_used || 'N/A'}`);
      lines.push(`Artist / School:   ${v.artist_school || 'AI-generated (Raja Ravi Varma style)'}`);
      lines.push(`CF Neurons Used:   ${Number(v.neurons_used || 0).toFixed(2)}`);
    }
    if (v.quality_stats) {
      const q = v.quality_stats;
      lines.push(
        `Quality Check:     PASS (${q.width}x${q.height}, ${q.pixels} px, avgSat=${q.avgSat}, colorful=${q.colorfulRatio ?? 'n/a'}, textRowRatio=${q.textRowRatio ?? 'n/a'}, mostlyText=PASS)`
      );
    }
    lines.push(`License:           ${v.license || 'N/A'}`);
    lines.push(`Ken Burns:         ${v.motion || 'N/A'}`);
    lines.push(`SHA-256 Hash:      ${v.image_hash || 'N/A'}`);
    lines.push('');
  }

  fs.writeFileSync(outputPath, lines.join('\n'), 'utf8');
  return outputPath;
}

/**
 * Resolves target slot strictly to Hindu Mythology (slot4 default at 7:30 PM IST, or slot2 if explicitly chosen).
 * Non-mythology slots (cricket, news, comedy, baby, construction) are permanently disabled.
 */
function resolveTargetSlot() {
  const explicitSlot = (process.env.TARGET_SLOT || process.argv[2] || '').trim().toLowerCase();
  if (explicitSlot && explicitSlot !== 'auto') {
    if (explicitSlot === 'slot2' || explicitSlot.includes('devo') || explicitSlot.includes('sanatan') || explicitSlot.includes('bhakti')) {
      return 'slot2';
    }
    if (explicitSlot === 'slot4' || explicitSlot.includes('scrip') || explicitSlot.includes('myth') || explicitSlot.includes('epic')) {
      return 'slot4';
    }
    throw new Error(
      `Requested slot "${explicitSlot}" is disabled. Only Hindu mythology ('slot4' / 'slot2') is active.`
    );
  }

  // Daily 7:30 PM IST (0 14 * * * UTC) -> slot4 Hindu Mythology
  return 'slot4';
}

async function run() {
  const slot = resolveTargetSlot();
  const customTopic = process.env.CUSTOM_TOPIC || process.argv[3] || null;
  const privacyStatus = process.env.PRIVACY_STATUS || process.env.UPLOAD_PRIVACY || 'public';
  const youtubeEnabled = isYouTubeUploadEnabled();
  const dryRun = isDryRun();

  console.log('\n=============================================================');
  console.log(` 🕉️ SANATAN & HINDU MYTHOLOGY REELS PUBLISHER `);
  console.log(` Target Slot:    [${slot.toUpperCase()}]`);
  console.log(` Dry Run:        [${dryRun ? 'TRUE (No Upload / No Log Writes)' : 'FALSE'}]`);
  console.log(` Privacy Status: [${privacyStatus.toUpperCase()}]`);
  console.log(` YouTube Upload: [${youtubeEnabled ? 'ENABLED' : 'DISABLED (Meta Reels Only)'}]`);
  if (customTopic) console.log(` Topic Filter:   "${customTopic}"`);
  console.log('=============================================================\n');

  // One-post-per-day IST guard (applies ONLY to real runs, never blocks DRY_RUN=true)
  if (!dryRun && hasPostedTodayIST()) {
    const todayIst = getISTDateString();
    logger.info(`Already posted a reel today (IST: ${todayIst}). Exiting cleanly without posting.`);
    return;
  }

  // Verify YouTube Authentication headlessly ONLY when YouTube upload is enabled AND not in DRY_RUN
  if (youtubeEnabled && !dryRun) {
    logger.info('Verifying YouTube OAuth authentication credentials...');
    const authStatus = await checkYouTubeAuth();
    if (!authStatus.authenticated) {
      throw new Error(`YouTube authentication check failed: ${authStatus.error}`);
    }
    logger.success(`Authenticated Channel: "${authStatus.channelTitle}" (ID: ${authStatus.channelId})`);
  } else {
    logger.info(
      dryRun
        ? 'DRY_RUN=true -> skipping YouTube OAuth verification.'
        : 'YouTube upload disabled (ENABLE_YOUTUBE_UPLOAD !== "true"). Skipping YouTube OAuth verification.'
    );
  }

  // 1. Generate script, TTS, safe-zone overlay/subtitles, and 20-30s video
  const startTime = Date.now();
  let generated;
  try {
    generated = await generateShortVideo(slot, customTopic);
  } catch (err) {
    if (err.name === 'InsufficientSceneVisualsError') {
      if (dryRun) {
        logger.warn(`⚠️ [DRY_RUN=true] Post skipped (no fallback clips used): ${err.message}`);
        return;
      }
      logger.error(`❌ Post skipped due to insufficient unique/matched visuals (no fallback clips used): ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

  if (dryRun) {
    const istDate = getISTDateString();
    const safeTopicId = String(generated.topic_id || slot)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'mythology_reel';
    const dryRunDir = path.join(config.rootDir, 'dry_run_output');
    fs.mkdirSync(dryRunDir, { recursive: true });
    const dryRunSavedPath = path.join(dryRunDir, `${istDate}_${safeTopicId}.mp4`);
    const contactSheetPath = path.join(dryRunDir, `${istDate}_${safeTopicId}_contact_sheet.jpg`);
    const sourcesFilePath = path.join(dryRunDir, `${istDate}_${safeTopicId}_sources.txt`);
    fs.copyFileSync(generated.videoPath, dryRunSavedPath);
    await generateDryRunContactSheet(generated.visuals || [], contactSheetPath);
    writeDryRunSourcesFile(generated, istDate, sourcesFilePath);

    console.log('\n==================== DRY RUN SUMMARY ====================');
    console.log(`• Topic ID:        ${generated.topic_id}`);
    console.log(`• Scripture:       ${generated.source_scripture}`);
    console.log(`• Characters:      ${(generated.characters || []).join(', ')}`);
    console.log(`• Video Path:      ${generated.videoPath}`);
    console.log(`• Dry-Run Saved:   ${dryRunSavedPath}`);
    console.log(`• Contact Sheet:   ${contactSheetPath}`);
    console.log(`• Sources Audit:   ${sourcesFilePath}`);
    console.log(`• Duration:        ${generated.duration.toFixed(2)}s`);
    console.log(`• File Size:       ${(generated.fileSize / (1024 * 1024)).toFixed(2)} MB`);
    console.log(`• Used AI Visuals: ${generated.usedAiVisuals ? 'TRUE' : 'FALSE (100% Wikimedia PD)'}`);
    console.log(`• CF Neurons Used: ${Number(generated.cfNeuronsUsed || 0).toFixed(2)}`);
    console.log(`• On-Screen Hook:  ${generated.headline}`);
    console.log(`• Voice Script:    ${generated.voiceScript}`);
    console.log(`\n--- Scene-by-Scene Visuals (${(generated.visuals || []).length} scenes) ---`);
    for (const v of generated.visuals || []) {
      console.log(
        `  Scene ${v.scene}: [${v.source}] | ${v.wikimedia_title || 'AI devotional prompt'} | Motion: ${v.motion} | License: ${v.license} | Hash: ${v.image_hash.slice(0, 12)}...`
      );
    }
    console.log('\n--- Instagram & Facebook Caption ---');
    console.log(generated.metaCaption || generated.description);
    console.log('\n--- YouTube Metadata (when ENABLE_YOUTUBE_UPLOAD=true) ---');
    console.log(`Title (${(generated.youtubeTitle || '').length} chars): ${generated.youtubeTitle}`);
    console.log(`Description:\n${generated.youtubeDescription}`);
    console.log('\n[DRY_RUN=true] Skipped YouTube, Instagram, Facebook, Telegram, data/posted_log.json, and data/visuals_log.json writes.');
    console.log('===========================================================\n');
    return;
  }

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

  console.log('\n-------------------------------------------------------------');
  if (result.upload?.success) {
    logger.success(`🎉 Video Published Successfully to YouTube in ${elapsed}s!`);
    console.log(`• Topic ID:     ${result.topic_id}`);
    console.log(`• Title:        ${result.youtubeTitle || result.title}`);
    console.log(`• YouTube URL:  ${result.upload.url}`);
  } else if (result.upload?.reason === 'disabled') {
    logger.info(`🎬 Video Generated in ${elapsed}s! YouTube upload disabled; publishing directly to Instagram & Facebook Reels.`);
    console.log(`• Topic ID:     ${result.topic_id}`);
    console.log(`• Hook:         ${result.hook}`);
    console.log(`• YouTube:      Skipped (disabled via ENABLE_YOUTUBE_UPLOAD)`);
  } else {
    logger.warn(`⚠️ YouTube skipped (${result.upload?.reason || 'unknown'}). Continuing with Instagram and Facebook Reels.`);
    console.log(`• Topic ID:     ${result.topic_id}`);
    console.log(`• YouTube:      ${result.upload?.url}`);
  }
  console.log('-------------------------------------------------------------\n');

  // 3. Publish to Instagram Reels & Facebook Reels (meta_publisher records each platform into data/posted_log.json immediately)
  let metaResult = null;
  let metaThrownError = null;
  try {
    metaResult = await publishToMetaReels({
      videoPath: result.videoPath,
      title: result.title,
      description: result.description,
      tags: result.tags,
      slot: result.slot || slot,
      topicId: result.topic_id,
      captionHook: result.captionHook || result.hook || '',
      moral: result.moral || '',
      sourceScripture: result.source_scripture || '',
      ctaWord: result.cta_word || '',
      hashtags: result.hashtags || [],
      usedAiVisuals: Boolean(result.usedAiVisuals),
    });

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
    metaThrownError = err;
    logger.error(`Meta publishing encountered an error: ${err.message}`);
    console.log(`• Instagram:    FAILED -> ${err.message}`);
    console.log(`• Facebook:     FAILED -> ${err.message}`);
  }

  // Record visuals_log.json and publish_history.json ONLY after at least one real upload succeeded
  const youtubeUrl = result.upload?.success ? result.upload.url : '';
  const instagramUrl = metaResult?.instagram?.permalink || '';
  const facebookUrl = metaResult?.facebook?.permalink || '';
  if (youtubeUrl || instagramUrl || facebookUrl) {
    try {
      recordVisualsLogEntries(result.visuals || []);
      const cfCount = (result.visuals || []).filter((v) => v.source === 'cloudflare_ai').length;
      if (cfCount > 0 || result.cfNeuronsUsed > 0) {
        recordCfNeuronUsage({
          neurons: result.cfNeuronsUsed || 0,
          images: cfCount,
          topicId: result.topic_id || '',
        });
      }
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
      let text = `🕉️ *Mythology Reel Published*\n\n` +
        `*Topic:* ${result.hook || result.title}\n` +
        `*Source:* ${result.source_scripture || 'Sanatan Dharma'}\n`;
      if (result.upload?.success) {
        text += `*YouTube:* ${result.upload.url}\n`;
      } else {
        text += `*YouTube:* Disabled (Meta Reels only)\n`;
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

  // Fail workflow with non-zero exit if any enabled platform failed (triggers GitHub Actions failure email)
  const failedPlatforms = [];
  if (youtubeEnabled && !result.upload?.success && result.upload?.reason !== 'uploadLimitExceeded') {
    failedPlatforms.push(`YouTube (${result.upload?.reason || 'upload failed'})`);
  }
  if (metaThrownError) {
    failedPlatforms.push(`Meta (${metaThrownError.message})`);
  } else {
    if (metaResult?.instagramError) {
      failedPlatforms.push(`Instagram (${metaResult.instagramError})`);
    }
    if (metaResult?.facebookError) {
      failedPlatforms.push(`Facebook (${metaResult.facebookError})`);
    }
    const alreadyPostedSkip =
      metaResult?.instagramSkipReason === 'Already recorded in posted_log.json' ||
      metaResult?.facebookSkipReason === 'Already recorded in posted_log.json';
    if (!youtubeUrl && !instagramUrl && !facebookUrl && !alreadyPostedSkip) {
      failedPlatforms.push(
        `No platform published (${metaResult?.reason || metaResult?.instagramSkipReason || metaResult?.facebookSkipReason || 'missing credentials'})`
      );
    }
  }

  if (failedPlatforms.length > 0) {
    logger.error(`❌ Publishing failed on enabled platform(s): ${failedPlatforms.join(' | ')}`);
    process.exit(1);
  }
}

run().catch((err) => {
  logger.error('Cloud publishing job failed:', err);
  process.exit(1);
});
