import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import sharp from 'sharp';
import { logger } from '../utils/logger.js';
import {
  computeImageSha256,
  isVisualAlreadyUsed,
  normalizeVisualSourceUrl,
} from '../utils/visuals_log.js';

const WIKIMEDIA_USER_AGENT =
  'YtShortsAutopilot/1.0 (https://github.com/dailypulseshortss; contact@dailypulse.com) NodeFetch/20';

export class InsufficientSceneVisualsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InsufficientSceneVisualsError';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Validates that a downloaded/generated buffer is a real, high-resolution, non-blank image (> 20 KB).
 */
async function validateImageBuffer(buf, contentType = '') {
  if (!Buffer.isBuffer(buf) || buf.length <= 20 * 1024) {
    return { valid: false, reason: `Payload too small (${buf?.length || 0} bytes)` };
  }
  const ct = String(contentType || '').toLowerCase();
  if (ct && !ct.startsWith('image/')) {
    return { valid: false, reason: `Invalid content-type "${ct}"` };
  }
  if (ct.includes('svg')) {
    return { valid: false, reason: 'SVG vector files are excluded' };
  }

  // Reject accidental HTML / JSON error pages masquerading as binary
  const headAscii = buf.subarray(0, 64).toString('utf8').trim().toLowerCase();
  if (headAscii.startsWith('<!doctype') || headAscii.startsWith('<html') || headAscii.startsWith('{')) {
    return { valid: false, reason: 'Response body is HTML/JSON text, not an image' };
  }

  try {
    const img = sharp(buf);
    const meta = await img.metadata();
    if (!meta || !meta.width || !meta.height || meta.format === 'svg') {
      return { valid: false, reason: 'Unrecognized image metadata' };
    }
    if (meta.width < 400 || meta.height < 400) {
      return { valid: false, reason: `Low resolution (${meta.width}x${meta.height})` };
    }
    const stats = await img.stats();
    const maxStdev = Math.max(...(stats.channels || []).map((c) => c.stdev || 0));
    if (maxStdev < 6) {
      return { valid: false, reason: `Blank/uniform image placeholder (stdev=${maxStdev.toFixed(2)})` };
    }
    return { valid: true, width: meta.width, height: meta.height, format: meta.format };
  } catch (err) {
    return { valid: false, reason: `Sharp image probe failed: ${err.message}` };
  }
}

/**
 * Priority 1: Hugging Face Inference API (free tier via HF_TOKEN env var).
 * Never logs or exposes HF_TOKEN.
 */
async function tryGenerateWithHuggingFace({ prompt, seed, destPath, usedHashesInReel }) {
  const token = (process.env.HF_TOKEN || '').trim();
  if (!token) return null;

  const models = [
    'black-forest-labs/FLUX.1-schnell',
    'stabilityai/stable-diffusion-xl-base-1.0',
  ];

  for (const model of models) {
    const endpoint = `https://router.huggingface.co/hf-inference/models/${model}`;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const attemptSeed = seed + attempt * 131;
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'image/jpeg',
          },
          body: JSON.stringify({
            inputs: prompt,
            parameters: {
              width: 768,
              height: 1344,
              num_inference_steps: model.includes('FLUX') ? 4 : 25,
              seed: attemptSeed,
            },
          }),
          signal: AbortSignal.timeout(40000),
        });

        if (res.status === 429 || res.status === 503) {
          logger.warn(`[HF Visual] ${model} returned HTTP ${res.status} (attempt ${attempt}/2). Waiting...`);
          await sleep(2500 * attempt);
          continue;
        }
        if (!res.ok) {
          logger.warn(`[HF Visual] ${model} failed with HTTP ${res.status}.`);
          break;
        }

        const ct = res.headers.get('content-type') || '';
        const buf = Buffer.from(await res.arrayBuffer());
        const check = await validateImageBuffer(buf, ct);
        if (!check.valid) {
          logger.warn(`[HF Visual] Rejected ${model} image: ${check.reason}`);
          continue;
        }

        const imageHash = computeImageSha256(buf);
        if (usedHashesInReel.has(imageHash) || isVisualAlreadyUsed(imageHash)) {
          logger.warn(`[HF Visual] Duplicate image hash detected (${imageHash.slice(0, 10)}); retrying with fresh seed...`);
          continue;
        }

        fs.writeFileSync(destPath, buf);
        return {
          filePath: destPath,
          source: `huggingface (${model.split('/')[1]})`,
          image_hash: imageHash,
          license: 'AI-generated (Hugging Face Free Tier)',
        };
      } catch (err) {
        logger.warn(`[HF Visual] ${model} attempt ${attempt} error: ${err.message}`);
      }
    }
  }
  return null;
}

/**
 * Priority 2: Pollinations.ai (free, zero API key).
 */
async function tryGenerateWithPollinations({ prompt, seed, destPath, usedHashesInReel }) {
  const models = ['flux', 'turbo'];

  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const attemptSeed = seed + attempt * 211 + (model === 'turbo' ? 5000 : 0);
      const url =
        `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}` +
        `?width=768&height=1344&model=${model}&nologo=true&seed=${attemptSeed}`;

      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(35000) });
        if (res.status === 401 || res.status === 402 || res.status === 403) {
          logger.warn(`[Pollinations] HTTP ${res.status} (free quota/payment required); falling back immediately.`);
          return null;
        }
        if (res.status === 429 || res.status === 503 || res.status >= 500) {
          logger.warn(`[Pollinations] HTTP ${res.status} on ${model} (attempt ${attempt}/2). Retrying...`);
          await sleep(2500 * attempt);
          continue;
        }
        if (!res.ok) {
          logger.warn(`[Pollinations] HTTP ${res.status} on ${model}.`);
          continue;
        }

        const ct = res.headers.get('content-type') || '';
        const buf = Buffer.from(await res.arrayBuffer());
        const check = await validateImageBuffer(buf, ct);
        if (!check.valid) {
          logger.warn(`[Pollinations] Rejected image: ${check.reason}`);
          continue;
        }

        const imageHash = computeImageSha256(buf);
        if (usedHashesInReel.has(imageHash) || isVisualAlreadyUsed(imageHash)) {
          logger.warn(`[Pollinations] Duplicate image hash (${imageHash.slice(0, 10)}); retrying new seed...`);
          continue;
        }

        fs.writeFileSync(destPath, buf);
        return {
          filePath: destPath,
          source: `pollinations (${model})`,
          image_hash: imageHash,
          license: 'AI-generated (Pollinations.ai)',
        };
      } catch (err) {
        logger.warn(`[Pollinations] ${model} attempt ${attempt} error: ${err.message}`);
        await sleep(1500);
      }
    }
  }
  return null;
}

/**
 * Checks Wikimedia Commons extmetadata strictly for verified Public Domain / PD-* / CC0 licenses.
 */
function verifyWikimediaPublicDomainLicense(imageInfo = {}, pageTitle = '') {
  const titleLower = String(pageTitle || '').toLowerCase();
  // Reject non-paintings / modern camera snapshots by title heuristic
  if (/(dsc_|img_|pxl_|screenshot|selfie|logo|map|diagram|flag)/i.test(titleLower)) {
    return { ok: false, reason: 'Non-painting filename' };
  }

  const meta = imageInfo.extmetadata || {};
  const licenseShort = String(meta.LicenseShortName?.value || '').replace(/<[^>]+>/g, '').trim();
  const usageTerms = String(meta.UsageTerms?.value || '').replace(/<[^>]+>/g, '').trim();
  const copyrighted = String(meta.Copyrighted?.value || '').replace(/<[^>]+>/g, '').trim();

  if (/^true$/i.test(copyrighted)) {
    return { ok: false, reason: 'Copyrighted=True' };
  }

  const combined = `${licenseShort} ${usageTerms}`.toLowerCase();
  // Reject CC-BY / ShareAlike / NonCommercial / unknown licenses; accept only PD or CC0
  if (/\bcc[\s-]*by\b|\bfair\s*use\b|\ball\s*rights\b|\bnoncommercial\b|\bsharealike\b/i.test(combined)) {
    return { ok: false, reason: `Non-PD license: ${licenseShort || usageTerms}` };
  }

  const isPd =
    /^(public\s*domain|pd[-\s]|cc0)/i.test(licenseShort) ||
    /^(public\s*domain|pd[-\s]|cc0)/i.test(usageTerms) ||
    /^false$/i.test(copyrighted);

  if (!isPd) {
    return { ok: false, reason: `Unverified license: "${licenseShort || usageTerms || 'none'}"` };
  }

  return { ok: true, license: licenseShort || 'Public domain' };
}

/**
 * Priority 3: Wikimedia Commons Public-Domain classical Indian paintings.
 */
async function tryFetchWikimediaPainting({ queries = [], destPath, usedHashesInReel, usedUrlsInReel }) {
  for (const query of queries) {
    if (!query) continue;
    const apiUrl =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
      `&gsrsearch=${encodeURIComponent(query)}&gsrnamespace=6&gsrlimit=10` +
      `&prop=imageinfo&iiprop=url|mime|size|extmetadata&iiurlwidth=1440&format=json&origin=*`;

    try {
      const res = await fetch(apiUrl, {
        headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const pages = Object.values(data?.query?.pages || {});

      for (const page of pages) {
        const ii = page.imageinfo?.[0];
        if (!ii || !ii.url) continue;

        const mime = String(ii.mime || '').toLowerCase();
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) continue;
        if ((ii.width || 0) < 500 || (ii.height || 0) < 500) continue;

        const licenseCheck = verifyWikimediaPublicDomainLicense(ii, page.title);
        if (!licenseCheck.ok) continue;

        const normUrl = normalizeVisualSourceUrl(ii.url);
        if (usedUrlsInReel.has(normUrl) || isVisualAlreadyUsed('', normUrl)) {
          continue;
        }

        // Download 1440px thumbnail if available (avoids 30MB+ scan timeouts) while tracking canonical source URL
        const downloadUrl = ii.thumburl || ii.url;
        try {
          const imgRes = await fetch(downloadUrl, {
            headers: { 'User-Agent': WIKIMEDIA_USER_AGENT, Accept: 'image/*' },
            signal: AbortSignal.timeout(25000),
          });
          if (!imgRes.ok) continue;
          const ct = imgRes.headers.get('content-type') || mime;
          const buf = Buffer.from(await imgRes.arrayBuffer());
          const check = await validateImageBuffer(buf, ct);
          if (!check.valid) continue;

          const imageHash = computeImageSha256(buf);
          if (usedHashesInReel.has(imageHash) || isVisualAlreadyUsed(imageHash, normUrl)) {
            continue;
          }

          fs.writeFileSync(destPath, buf);
          return {
            filePath: destPath,
            source: 'wikimedia',
            source_url: normUrl,
            image_hash: imageHash,
            license: licenseCheck.license,
          };
        } catch (dlErr) {
          logger.warn(`[Wikimedia] Download error for ${page.title}: ${dlErr.message}`);
        }
      }
    } catch (err) {
      logger.warn(`[Wikimedia] Search error ("${query}"): ${err.message}`);
    }
  }
  return null;
}

/**
 * Acquires 5-6 unique, script-matched, license-verified visual images for a mythology story.
 * Priority: 1. Hugging Face (HF_TOKEN) -> 2. Pollinations.ai -> 3. Wikimedia Commons (PD only).
 * STRICT RULE: Never falls back to assets/clips/, assets/defaults/, or Pexels.
 * Throws InsufficientSceneVisualsError if fewer than 5 valid scenes succeed.
 *
 * @param {Object} params
 * @param {string} params.topicId
 * @param {Array<{ scene: number, prompt: string, fullPrompt: string, wikimediaQuery?: string }>} params.scenes
 * @param {string} params.outputDir
 * @param {string} [params.storyFallbackKeyword='Indian miniature painting']
 * @returns {Promise<Array<Object>>}
 */
export async function acquireMythologySceneVisuals({
  topicId,
  scenes = [],
  outputDir,
  storyFallbackKeyword = 'Ramayana miniature painting',
}) {
  if (!Array.isArray(scenes) || scenes.length < 5) {
    throw new InsufficientSceneVisualsError(
      `Story "${topicId}" requires at least 5 script-matched scene prompts (got ${scenes?.length || 0}).`
    );
  }

  const scenesDir = path.join(outputDir, 'scenes');
  fs.mkdirSync(scenesDir, { recursive: true });

  const hasHfToken = Boolean((process.env.HF_TOKEN || '').trim());
  logger.info(
    `[Scene Visuals] Acquiring ${scenes.length} unique script-matched visuals for "${topicId}" ` +
      `(Priority: ${hasHfToken ? '1.HF -> ' : ''}2.Pollinations -> 3.Wikimedia PD)...`
  );

  const usedHashesInReel = new Set();
  const usedUrlsInReel = new Set();
  const acquired = [];

  const topicSeedBase = parseInt(
    crypto.createHash('md5').update(`${topicId}_${Date.now()}`).digest('hex').slice(0, 7),
    16
  );

  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    const sceneNum = s.scene || i + 1;
    const destPath = path.join(scenesDir, `scene_${sceneNum}.jpg`);
    const sceneSeed = topicSeedBase + sceneNum * 977;

    let result = null;

    // Priority 1: Hugging Face Inference API (when HF_TOKEN is set)
    if (hasHfToken) {
      result = await tryGenerateWithHuggingFace({
        prompt: s.fullPrompt || s.prompt,
        seed: sceneSeed,
        destPath,
        usedHashesInReel,
      });
    }

    // Priority 2: Pollinations.ai (zero API key)
    if (!result) {
      result = await tryGenerateWithPollinations({
        prompt: s.fullPrompt || s.prompt,
        seed: sceneSeed,
        destPath,
        usedHashesInReel,
      });
    }

    // Priority 3: Wikimedia Commons Verified Public-Domain Paintings
    if (!result) {
      const wmQueries = [
        s.wikimediaQuery,
        storyFallbackKeyword,
        'Pahari miniature painting India',
        'Raja Ravi Varma painting',
      ].filter(Boolean);
      result = await tryFetchWikimediaPainting({
        queries: wmQueries,
        destPath,
        usedHashesInReel,
        usedUrlsInReel,
      });
    }

    if (result && fs.existsSync(result.filePath)) {
      usedHashesInReel.add(result.image_hash);
      if (result.source_url) usedUrlsInReel.add(result.source_url);

      acquired.push({
        topic_id: topicId,
        scene: sceneNum,
        filePath: result.filePath,
        source: result.source,
        source_url: result.source_url || '',
        image_hash: result.image_hash,
        license: result.license,
        date: new Date().toISOString(),
      });
      logger.success(
        `[Scene ${sceneNum}/${scenes.length}] Acquired from [${result.source}] | Hash: ${result.image_hash.slice(0, 12)}...`
      );
      if (result.source.startsWith('pollinations') && i < scenes.length - 1) {
        await sleep(600);
      }
    } else {
      logger.warn(`[Scene ${sceneNum}/${scenes.length}] Could not acquire unique valid visual from any free source.`);
    }
  }

  if (acquired.length < 5) {
    throw new InsufficientSceneVisualsError(
      `Only ${acquired.length}/${scenes.length} unique script-matched visuals succeeded for "${topicId}" (minimum 5 required). Skipping post without fallback clips.`
    );
  }

  return acquired;
}
