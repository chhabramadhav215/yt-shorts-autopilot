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

  // For Mythology / Sanatan slots (slot2 & slot4), render a bold high-contrast scroll-stopper headline
  // inside the Instagram Reels top-center safe zone (x=70..910, y=68..288), leaving right-side icons clear.
  const isMythologySlot = slotType === 'slot2' || slotType === 'slot4';
  let hookBannerSvg = '';
  if (isMythologySlot) {
    const cleanHeadline = (headline || title || '')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .replace(/\|.*$/, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (cleanHeadline) {
      const wrapped = wrapText(cleanHeadline.toUpperCase(), 21).slice(0, 2);
      if (wrapped.length > 0) {
        const boxHeight = wrapped.length === 2 ? 132 : 78;
        const line1 = escapeXml(wrapped[0]);
        const line2 = wrapped[1] ? escapeXml(wrapped[1]) : '';
        hookBannerSvg = `
          <rect x="75" y="138" width="830" height="${boxHeight}" rx="22" fill="#000000" fill-opacity="0.72" stroke="${borderColor}" stroke-opacity="0.65" stroke-width="2" />
          <text x="490" y="${wrapped.length === 2 ? 194 : 192}" class="hook-line-1" text-anchor="middle">${line1}</text>
          ${line2 ? `<text x="490" y="250" class="hook-line-2" fill="${textColor}" text-anchor="middle">${line2}</text>` : ''}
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
            font-size: 22px;
            letter-spacing: 0.8px;
          }
          .hook-line-1 {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
            font-weight: 900;
            font-size: 46px;
            fill: #ffffff;
            letter-spacing: 0.4px;
          }
          .hook-line-2 {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
            font-weight: 900;
            font-size: 46px;
            letter-spacing: 0.4px;
          }
        </style>
        <!-- Sleek Top Vignette Gradient for badge & headline readability -->
        <linearGradient id="topVignette" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#000000" stop-opacity="0.82" />
          <stop offset="65%" stop-color="#000000" stop-opacity="0.32" />
          <stop offset="100%" stop-color="#000000" stop-opacity="0.0" />
        </linearGradient>
      </defs>

      <!-- Top Subtle Gradient -->
      <rect x="0" y="0" width="1080" height="330" fill="url(#topVignette)" />

      <!-- Sleek Top Hook Pill (shifted slightly left-centered inside Instagram safe zone x=140..840) -->
      <rect x="140" y="72" width="700" height="48" rx="24" fill="#000000" fill-opacity="0.78" stroke="${borderColor}" stroke-width="2" />
      <circle cx="176" cy="96" r="7" fill="${dotColor}" />
      <text x="490" y="104" class="pill-text" fill="${textColor}" text-anchor="middle">${badgeText}</text>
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
  // SLOTS 1, 2, 3, 4: Dynamic Multi-Clip Moving Video Sequences
  // Slots 2 & 4 use fast ~2.5-3.5s scene pacing (8-12 cuts) for high retention.
  // =================================================================
  const isFastMythologyPacing = slotType === 'slot2' || slotType === 'slot4';
  const targetSceneCount = isFastMythologyPacing
    ? Math.max(8, Math.min(12, Math.round(roundDur / 3.0)))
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
