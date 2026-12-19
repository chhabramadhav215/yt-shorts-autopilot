import { createRequire } from 'module';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { config } from '../config.js';
import { logger } from '../utils/logger.js';
import {
  fetchSlotBackgroundMedia,
  fetchMultiClipSequence,
  fetchScriptureClip,
  getCategoryVideoPool,
} from '../utils/media_fetcher.js';
import { summarizeNewsHeadline, toTitleCase, wrapText } from '../utils/text_utils.js';
import { generateCricketVisualBackground } from './cricket_synth.js';
import { generateExplainerVisualBackground } from './explainer_synth.js';
import { acquireMythologySceneVisuals } from './scene_visuals.js';

const require = createRequire(import.meta.url);

const ffmpegPath = process.env.FFMPEG_PATH || (function() {
  try {
    const { execSync } = require('child_process');
    const cmd = process.platform === 'win32' ? 'where ffmpeg' : 'which ffmpeg';
    return execSync(cmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim().split(/\r?\n/)[0];
  } catch(e) {
    return require('ffmpeg-static');
  }
})();

function escapeXml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Renders a clean modern Reel/Shorts overlay for Slots 1-4:
 * ONLY a subtle top gradient vignette and a sleek top hook pill at y=110.
 * ZERO bulky colored boxes, ZERO middle cards, ZERO bottom tickers.
 */
export async function generateVisualOverlayImage({
  slotType,
  outputPath,
  title = '',
  headline = '',
  epicBadge = '',
  topicQuery = '',
  hasAvatar = false,
}) {
  let badgeText = '';
  let borderColor = '#ff007f';
  let dotColor = '#ff007f';
  let textColor = '#ffffff';

  if (slotType === 'slot1') {
    const raw = (epicBadge || title || 'DAILY FUN & BABY VIBES')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .replace(/['":]/g, '')
      .trim()
      .slice(0, 36);
    badgeText = escapeXml(raw.toUpperCase() || 'LITTLE BOSS COMEDY 👶');
    borderColor = '#ff007f';
    dotColor = '#ff007f';
    textColor = '#ffffff';
  } else if (slotType === 'slot2') {
    const raw = (epicBadge || 'SANATAN DHARMA • KATHA')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .replace(/['":]/g, '')
      .trim()
      .slice(0, 36);
    badgeText = escapeXml(raw.toUpperCase() || 'SANATAN DHARMA');
    borderColor = '#ffaa00';
    dotColor = '#ffd700';
    textColor = '#ffd700';
  } else if (slotType === 'slot3') {
    const raw = (topicQuery || headline || 'BREAKING UPDATE')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .replace(/['":]/g, '')
      .trim()
      .slice(0, 34);
    badgeText = escapeXml(`🚨 ${raw.toUpperCase() || 'BREAKING NEWS'}`);
    borderColor = '#ff3333';
    dotColor = '#ff3333';
    textColor = '#ffffff';
  } else if (slotType === 'slot4') {
    const raw = (epicBadge || 'EPIC SCRIPTURES • UNTOLD')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .replace(/['":]/g, '')
      .trim()
      .slice(0, 36);
    badgeText = escapeXml(raw.toUpperCase() || 'SACRED SCRIPTURES');
    borderColor = '#ff9900';
    dotColor = '#ffaa00';
    textColor = '#ffd700';
  }

  // For Mythology / Sanatan slots (slot2 & slot4), render the surprising Hinglish hook question
  // in big, bold high-contrast text inside the Instagram Reels top-center safe zone (x=70..895, y=72..315),
  // leaving right-side icons (x>910) and center visuals completely clear.
  const isMythologySlot = slotType === 'slot2' || slotType === 'slot4';
  let hookBannerSvg = '';
  let hookFontSize = 44;
  if (isMythologySlot) {
    const cleanHeadline = (headline || title || '')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .replace(/\|.*$/, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (cleanHeadline) {
      const wrapped = wrapText(cleanHeadline, 25).slice(0, 3);
      if (wrapped.length > 0) {
        hookFontSize = wrapped.length === 3 ? 38 : 44;
        const lineHeight = wrapped.length === 3 ? 48 : 54;
        const boxHeight = wrapped.length * lineHeight + 30;
        const firstBaselineY = 136 + 48;
        const linesSvg = wrapped
          .map((line, idx) => {
            const fill = idx === wrapped.length - 1 && wrapped.length > 1 ? textColor : '#ffffff';
            return `<text x="482" y="${firstBaselineY + idx * lineHeight}" class="hook-line" fill="${fill}" text-anchor="middle">${escapeXml(line)}</text>`;
          })
          .join('\n          ');
        hookBannerSvg = `
          <rect x="70" y="136" width="825" height="${boxHeight}" rx="22" fill="#000000" fill-opacity="0.76" stroke="${borderColor}" stroke-opacity="0.75" stroke-width="2.5" />
          ${linesSvg}
        `;
      }
    }
  }

  const svg = `
    <svg width="1080" height="1920" viewBox="0 0 1080 1920" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <style>
          .pill-text {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
            font-weight: 900;
            font-size: 21px;
            letter-spacing: 0.8px;
          }
          .hook-line {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
            font-weight: 900;
            font-size: ${hookFontSize}px;
            letter-spacing: 0.3px;
          }
        </style>
        <!-- Sleek Top Vignette Gradient for badge & headline readability -->
        <linearGradient id="topVignette" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#000000" stop-opacity="0.84" />
          <stop offset="68%" stop-color="#000000" stop-opacity="0.34" />
          <stop offset="100%" stop-color="#000000" stop-opacity="0.0" />
        </linearGradient>
      </defs>

      <!-- Top Subtle Gradient -->
      <rect x="0" y="0" width="1080" height="360" fill="url(#topVignette)" />

      <!-- Sleek Top Scripture Pill inside Instagram safe zone (x=132..832) -->
      <rect x="132" y="72" width="700" height="46" rx="23" fill="#000000" fill-opacity="0.80" stroke="${borderColor}" stroke-width="2" />
      <circle cx="166" cy="95" r="7" fill="${dotColor}" />
      <text x="482" y="102" class="pill-text" fill="${textColor}" text-anchor="middle">${badgeText}</text>
      ${hookBannerSvg}
    </svg>
  `;

  await sharp(Buffer.from(svg)).png().toFile(outputPath);
  return outputPath;
}

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath, args, { maxBuffer: 50 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        logger.error('FFmpeg visual synth error:', stderr || err.message);
        reject(err);
      } else {
        resolve(stdout);
      }
    });
  });
}

/**
 * Generates true full-screen 9:16 (1080x1920) moving video for Slots 1-5.
 * ZERO static photos, ZERO black bars, 100% full-bleed stitched moving video.
 */
const KEN_BURNS_MOTIONS = [
  'zoom_in_center',
  'pan_left_to_right',
  'zoom_out_center',
  'pan_bottom_to_top',
  'pan_right_to_left',
  'pan_top_to_bottom',
];

/**
 * Prepares any portrait or landscape scene painting into a crisp 1350x2400 RGB JPEG
 * ready for jitter-free Ken Burns zoom/pan in FFmpeg.
 */
async function prepareKenBurnsFrame(srcPath, destPath, trimBottomLogo = false) {
  let base = sharp(srcPath).rotate();
  const meta = await base.metadata();
  const targetW = 1350;
  const targetH = 2400;

  // Trim bottom 6% if source stamped a corner watermark (e.g. Pollinations footer)
  let workInput = srcPath;
  if (trimBottomLogo && (meta.width || 0) >= 400 && (meta.height || 0) >= 400) {
    workInput = await sharp(srcPath)
      .rotate()
      .extract({
        left: 0,
        top: 0,
        width: meta.width,
        height: Math.floor(meta.height * 0.94),
      })
      .toBuffer();
  }

  const workMeta = await sharp(workInput).metadata();
  if ((workMeta.width || 0) > (workMeta.height || 0) * 1.1) {
    // Wide classical painting: preserve full painting over a warm blurred backdrop
    const bgBuf = await sharp(workInput)
      .resize(targetW, targetH, { fit: 'cover', position: 'center' })
      .blur(32)
      .modulate({ brightness: 0.65, saturation: 1.1 })
      .toBuffer();

    const fgBuf = await sharp(workInput)
      .resize(targetW, targetH, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .toBuffer();

    await sharp(bgBuf)
      .composite([{ input: fgBuf, gravity: 'center' }])
      .jpeg({ quality: 92 })
      .toFile(destPath);
  } else {
    await sharp(workInput)
      .resize(targetW, targetH, { fit: 'cover', position: 'center' })
      .jpeg({ quality: 92 })
      .toFile(destPath);
  }
  return destPath;
}

/**
 * Builds an FFmpeg zoompan filter string for a specific Ken Burns motion direction.
 */
function buildKenBurnsFilter(motion, frames, isWikimedia = false) {
  const f = Math.max(30, Math.round(frames));
  const denom = Math.max(1, f - 1);
  let zp = '';

  if (motion === 'zoom_in_center') {
    zp = `zoompan=z='1.00+0.14*(on/${denom})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${f}:s=1080x1920:fps=30`;
  } else if (motion === 'zoom_out_center') {
    zp = `zoompan=z='1.14-0.14*(on/${denom})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${f}:s=1080x1920:fps=30`;
  } else if (motion === 'pan_left_to_right') {
    zp = `zoompan=z='1.16':x='(iw-iw/zoom)*(on/${denom})':y='ih/2-(ih/zoom/2)':d=${f}:s=1080x1920:fps=30`;
  } else if (motion === 'pan_right_to_left') {
    zp = `zoompan=z='1.16':x='(iw-iw/zoom)*(1-on/${denom})':y='ih/2-(ih/zoom/2)':d=${f}:s=1080x1920:fps=30`;
  } else if (motion === 'pan_bottom_to_top') {
    zp = `zoompan=z='1.16':x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*(1-on/${denom})':d=${f}:s=1080x1920:fps=30`;
  } else {
    // pan_top_to_bottom
    zp = `zoompan=z='1.16':x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*(on/${denom})':d=${f}:s=1080x1920:fps=30`;
  }

  const warmCohesion = isWikimedia ? ',eq=saturation=1.08:contrast=1.04:gamma=1.02' : '';
  return `${zp},setsar=1,format=yuv420p${warmCohesion}`;
}

export async function generateVisualBackground({
  slotType,
  duration = 15,
  outputPath,
  title = '',
  headline = '',
  clipPath = null,
  epicBadge = '',
  themeType = null,
  visualQuery = null,
  secondaryQuery = null,
  altQueries = [],
  visualSceneQueries = [],
  scenePrompts = [],
  topicId = null,
  characters = [],
  sourceScripture = '',
  searchTerms = [],
  primaryPlayer = null,
  team = null,
  statBadge = null,
  customTopic = null,
  comparisonData = null,
  deity = null,
  epic = null,
  beats = [],
}) {
  const roundDur = Math.ceil(duration) + 1;

  // =================================================================
  // SLOT 6 (Cricket Tactical & Auction Explainer): Beat-Driven Visual Synth
  // =================================================================
  if (slotType === 'slot6') {
    return generateExplainerVisualBackground({
      duration,
      outputPath,
      headline: headline || title,
      team,
      beats,
      visualSceneQueries,
      customTopic,
    });
  }

  // =================================================================
  // SLOT 5 (IPL & Cricket Buzz): Dedicated Sports Visual Synth
  // =================================================================
  if (slotType === 'slot5') {
    return generateCricketVisualBackground({
      duration,
      outputPath,
      headline: headline || title,
      primaryPlayer,
      playerTitle: primaryPlayer,
      topic: customTopic || title,
      team,
      statBadge,
      visualQuery,
      secondaryQuery,
      visualSceneQueries,
      comparisonData,
    });
  }

  // =================================================================
  // SLOTS 2 & 4 (HINDU MYTHOLOGY): Free Scene-by-Scene Visuals + Varied Ken Burns
  // STRICT NO-FALLBACK RULE: Never falls back to assets/clips/, assets/defaults/, or Pexels.
  // =================================================================
  if (slotType === 'slot2' || slotType === 'slot4') {
    const outDir = path.dirname(outputPath);
    const acquiredScenes = await acquireMythologySceneVisuals({
      topicId: topicId || title,
      scenes: scenePrompts,
      outputDir: outDir,
      characters,
      sourceScripture: sourceScripture || epic || '',
      searchTerms,
    });

    const numScenes = acquiredScenes.length;
    const totalFrames = Math.max(numScenes * 30, Math.round(roundDur * 30));
    const baseFramesPerScene = Math.floor(totalFrames / numScenes);
    const extraFrames = totalFrames - baseFramesPerScene * numScenes;

    const preparedPaths = [];
    const filterParts = [];
    const ffmpegArgs = ['-y', '-loglevel', 'error'];

    logger.info(
      `Animating ${numScenes} unique script-matched scenes (~${(roundDur / numScenes).toFixed(1)}s each) with varied Ken Burns motions...`
    );

    for (let i = 0; i < numScenes; i++) {
      const sc = acquiredScenes[i];
      const prepPath = path.join(outDir, 'scenes', `prep_${sc.scene}_${Date.now()}.jpg`);
      await prepareKenBurnsFrame(sc.filePath, prepPath, sc.source.startsWith('pollinations'));
      preparedPaths.push(prepPath);

      const motion = KEN_BURNS_MOTIONS[i % KEN_BURNS_MOTIONS.length];
      sc.motion = motion;
      const framesForThis = baseFramesPerScene + (i === numScenes - 1 ? extraFrames : 0);

      ffmpegArgs.push('-i', prepPath);
      const isWm = sc.source === 'wikimedia';
      filterParts.push(`[${i}:v]${buildKenBurnsFilter(motion, framesForThis, isWm)}[v_sc_${i}]`);
    }

    const concatInputs = acquiredScenes.map((_, i) => `[v_sc_${i}]`).join('');
    filterParts.push(`${concatInputs}concat=n=${numScenes}:v=1:a=0[v_moving]`);

    const overlayPngPath = path.join(outDir, `${slotType}_overlay_${Date.now()}.png`);
    await generateVisualOverlayImage({
      slotType,
      outputPath: overlayPngPath,
      title,
      headline,
      epicBadge,
      topicQuery: visualQuery,
      hasAvatar: false,
    });

    ffmpegArgs.push('-loop', '1', '-i', overlayPngPath);
    filterParts.push(`[v_moving][${numScenes}:v]overlay=0:0:shortest=1,scale=out_range=tv,format=yuv420p[vout]`);

    ffmpegArgs.push(
      '-filter_complex', filterParts.join(';'),
      '-map', '[vout]',
      '-t', String(roundDur),
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outputPath
    );

    logger.info(`Rendering animated 1080x1920 Ken Burns background for [${slotType.toUpperCase()}] (${roundDur}s)...`);
    try {
      await runFFmpeg(ffmpegArgs);
      logger.success(`Scene-by-scene Ken Burns background rendered: ${outputPath}`);
      return {
        outputPath,
        visuals: acquiredScenes,
      };
    } finally {
      try {
        if (fs.existsSync(overlayPngPath)) fs.unlinkSync(overlayPngPath);
      } catch (_) {}
      for (const p of preparedPaths) {
        try {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch (_) {}
      }
    }
  }

  // =================================================================
  // OTHER SLOTS (Disabled for automatic runs; kept unreachable for legacy safety)
  // =================================================================
  const isFastMythologyPacing = slotType === 'slot2' || slotType === 'slot4';
  const targetSceneCount = isFastMythologyPacing
    ? Math.max(7, Math.min(10, Math.round(roundDur / 2.8)))
    : 4;

  logger.info(`Fetching multi-clip moving video sequence for [${slotType.toUpperCase()}] (${roundDur}s, ${targetSceneCount} scenes)...`);

  const rawClips = await fetchMultiClipSequence({
    slotType,
    title: headline || title,
    visualSceneQueries,
    count: isFastMythologyPacing ? Math.min(8, targetSceneCount) : 4,
    clipPath,
    deity,
    epic,
  });

  // Expand rawClips cleanly to targetSceneCount without consecutive duplicates
  const timelineClips = [];
  if (rawClips.length > 0) {
    let idx = 0;
    while (timelineClips.length < targetSceneCount) {
      const candidate = rawClips[idx % rawClips.length];
      const occurrence = Math.floor(idx / rawClips.length);
      timelineClips.push({
        file: candidate,
        occurrence,
      });
      idx++;
    }
  }

  const numClips = timelineClips.length;
  const segDur = roundDur / numClips;
  logger.info(`Stitching ${numClips} moving video scenes (~${segDur.toFixed(1)}s per cut) into true 9:16 vertical`);

  const ffmpegArgs = ['-y', '-loglevel', 'error'];
  const filterParts = [];

  // True full-bleed center-crop scaling for each clip cut:
  // If a clip is revisited later in the timeline, offset start (-ss 2.5) and apply subtle tighter crop for a fresh angle.
  timelineClips.forEach((seg, idx) => {
    const startOffset = seg.occurrence > 0 ? String(((seg.occurrence * 1.5) % 3).toFixed(1)) : '0';
    ffmpegArgs.push('-stream_loop', '-1', '-ss', startOffset, '-i', seg.file);
    const cropFilter = seg.occurrence % 2 === 1
      ? 'scale=1220:2160:force_original_aspect_ratio=increase,crop=1080:1920'
      : 'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920';
    filterParts.push(`[${idx}:v]trim=0:${segDur.toFixed(3)},setpts=PTS-STARTPTS,${cropFilter},setsar=1,fps=30[v_seg_${idx}]`);
  });

  const segConcatInputs = timelineClips.map((_, idx) => `[v_seg_${idx}]`).join('');
  filterParts.push(`${segConcatInputs}concat=n=${numClips}:v=1:a=0[v_moving]`);

  // Render sleek modern overlay PNG (Only top hook pill + subtle top vignette)
  const overlayPngPath = path.join(path.dirname(outputPath), `${slotType}_overlay_${Date.now()}.png`);
  let currentTopNode = 'v_moving';

  const avatarRest = path.join(config.assetsDir, 'defaults', 'baby_avatar.png');
  const avatarTalk = path.join(config.assetsDir, 'defaults', 'baby_avatar_talk.png');
  const hasAvatar = slotType === 'slot1' && fs.existsSync(avatarRest) && fs.existsSync(avatarTalk);

  await generateVisualOverlayImage({
    slotType,
    outputPath: overlayPngPath,
    title,
    headline,
    epicBadge,
    topicQuery: visualQuery,
    hasAvatar,
  });

  let nextInputIdx = numClips;
  if (hasAvatar) {
    ffmpegArgs.push('-loop', '1', '-i', avatarRest);
    ffmpegArgs.push('-loop', '1', '-i', avatarTalk);
    // Position animated baby avatar at bottom-left (y=1260), safely clear of center captions
    filterParts.push(`[${nextInputIdx}:v]scale=240:240[a1]`);
    filterParts.push(`[${nextInputIdx + 1}:v]scale=240:240[a2]`);
    filterParts.push(`[${currentTopNode}][a1]overlay=x=60:y='1280 - 12*abs(sin(t*7.5))':enable='eq(mod(floor(t*4),2),0)'[t1]`);
    filterParts.push(`[t1][a2]overlay=x=60:y='1280 - 12*abs(sin(t*7.5))':enable='eq(mod(floor(t*4),2),1)'[t2]`);
    currentTopNode = 't2';
    nextInputIdx += 2;
  }

  // Overlay sleek top hook pill directly onto full-bleed moving video
  ffmpegArgs.push('-loop', '1', '-i', overlayPngPath);
  filterParts.push(`[${currentTopNode}][${nextInputIdx}:v]overlay=0:0:shortest=1[vout]`);

  ffmpegArgs.push(
    '-filter_complex', filterParts.join(';'),
    '-map', '[vout]',
    '-t', String(roundDur),
    '-c:v', 'libx264',
    '-preset', 'fast',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    outputPath
  );

  logger.info(`Rendering 100% full-screen moving video for [${slotType.toUpperCase()}] (${roundDur}s)...`);
  try {
    await runFFmpeg(ffmpegArgs);
    logger.success(`Dynamic multi-clip moving video rendered for [${slotType.toUpperCase()}]: ${outputPath}`);
    return outputPath;
  } finally {
    try {
      if (fs.existsSync(overlayPngPath)) fs.unlinkSync(overlayPngPath);
    } catch (_) {}
  }
}
