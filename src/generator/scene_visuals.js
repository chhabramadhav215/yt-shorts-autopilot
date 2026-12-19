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
import {
  CF_DEFAULT_STEPS,
  calculateFluxSchnellNeurons,
  canSpendCfNeurons,
} from '../utils/cf_usage_log.js';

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

export const WIKIMEDIA_NON_PAINTING_BLOCKLIST = [
  'photograph',
  'photo',
  'black and white',
  'gelatin',
  'postcard',
  'stereograph',
  'temple view',
  'book page scan',
  'map',
  'stamp',
  'coin',
];

const NON_PAINTING_PATTERNS = [
  { term: 'photograph', regex: /\bphotograph(?:s|ed|er|y|ic)?\b/i },
  { term: 'photo', regex: /\bphoto(?:s|graph\w*)?\b/i },
  { term: 'black and white', regex: /\bblack\s*(?:and|&)\s*white\b/i },
  { term: 'gelatin', regex: /\bgelatin\b/i },
  { term: 'postcard', regex: /\bpostcards?\b/i },
  { term: 'stereograph', regex: /\bstereographs?\b/i },
  { term: 'temple view', regex: /\btemple\s+views?\b/i },
  { term: 'book page scan', regex: /\bbook\s+page\s+scans?\b/i },
  { term: 'map', regex: /\bmaps?\b/i },
  { term: 'stamp', regex: /\bstamps?\b/i },
  { term: 'coin', regex: /\bcoins?\b/i },
];

export const MIN_IMAGE_WIDTH = 600;
export const MIN_IMAGE_HEIGHT = 600;
export const MIN_IMAGE_PIXELS = 400000;
export const MIN_AVG_SATURATION = 0.12;
export const MIN_AVG_RGB_SPREAD = 0.06;

/**
 * Validates that a downloaded/generated buffer is a real, high-resolution, colorful,
 * non-blank, non-text-scan image (> 20 KB, >= 600x600 & >= 400k px, avg HSV sat >= 0.12).
 * Exported for unit testing.
 */
export async function validateImageBuffer(buf, contentType = '') {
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
    const pixelArea = meta.width * meta.height;
    if (meta.width < MIN_IMAGE_WIDTH || meta.height < MIN_IMAGE_HEIGHT || pixelArea < MIN_IMAGE_PIXELS) {
      return {
        valid: false,
        reason: `low-resolution (${meta.width}x${meta.height}, ${pixelArea} px; min ${MIN_IMAGE_WIDTH}x${MIN_IMAGE_HEIGHT} & ${MIN_IMAGE_PIXELS} px)`,
      };
    }

    const stats = await img.stats();
    const maxStdev = Math.max(...(stats.channels || []).map((c) => c.stdev || 0));
    if (maxStdev < 6) {
      return { valid: false, reason: `blank-placeholder (stdev=${maxStdev.toFixed(2)})` };
    }

    // Downsample to raw RGB (320px max preserves crisp text-line strokes) for saturation & mostly-text checks
    const { data, info } = await sharp(buf)
      .rotate()
      .removeAlpha()
      .resize(320, 320, { fit: 'inside', withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });

    const w = info.width;
    const h = info.height;
    const ch = info.channels;
    const totalPixels = w * h;
    if (totalPixels === 0 || ch < 3) {
      return { valid: false, reason: 'Invalid raw pixel buffer' };
    }

    let sumSat = 0;
    let sumSpread = 0;
    let lightBgCount = 0;
    let darkInkCount = 0;
    let colorfulCount = 0;
    let edgeHits = 0;
    let edgeTotal = 0;
    let textLikeRows = 0;

    for (let y = 0; y < h; y++) {
      let prevLum = 0;
      let rowTransitions = 0;
      let rowLight = 0;
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * ch;
        const r = data[idx] / 255;
        const g = data[idx + 1] / 255;
        const b = data[idx + 2] / 255;

        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const delta = maxC - minC;
        const sat = maxC === 0 ? 0 : delta / maxC;
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;

        sumSat += sat;
        sumSpread += delta;
        if (lum > 0.72 && sat < 0.20) {
          lightBgCount++;
          rowLight++;
        }
        if (lum < 0.50 && sat < 0.24) darkInkCount++;
        if (sat >= 0.22) colorfulCount++;

        if (x > 0) {
          edgeTotal++;
          if (Math.abs(lum - prevLum) > 0.16) {
            edgeHits++;
            rowTransitions++;
          }
        }
        prevLum = lum;
      }
      if (rowLight / w > 0.45 && rowTransitions >= 10) {
        textLikeRows++;
      }
    }

    const avgSat = sumSat / totalPixels;
    const avgSpread = sumSpread / totalPixels;
    const lightBgRatio = lightBgCount / totalPixels;
    const darkInkRatio = darkInkCount / totalPixels;
    const colorfulRatio = colorfulCount / totalPixels;
    const horizEdgeDensity = edgeTotal > 0 ? edgeHits / edgeTotal : 0;
    const textRowRatio = h > 0 ? textLikeRows / h : 0;

    const metrics = {
      width: meta.width,
      height: meta.height,
      pixels: pixelArea,
      format: meta.format,
      avgSat: Number(avgSat.toFixed(3)),
      avgSpread: Number(avgSpread.toFixed(3)),
      lightBgRatio: Number(lightBgRatio.toFixed(3)),
      darkInkRatio: Number(darkInkRatio.toFixed(3)),
      colorfulRatio: Number(colorfulRatio.toFixed(3)),
      horizEdgeDensity: Number(horizEdgeDensity.toFixed(3)),
      textRowRatio: Number(textRowRatio.toFixed(3)),
    };

    // Reject near-grayscale / monochrome / B&W photographs & scans
    if (avgSat < MIN_AVG_SATURATION || avgSpread < MIN_AVG_RGB_SPREAD) {
      return {
        valid: false,
        reason: `near-grayscale (avgSat=${metrics.avgSat}, avgSpread=${metrics.avgSpread})`,
        metrics,
      };
    }

    // Reject mostly-text scanned pages (high light/parchment background + ink strokes/edges + low colorful painted area)
    const isMostlyText =
      (lightBgRatio > 0.55 && darkInkRatio > 0.025 && colorfulRatio < 0.22 && textRowRatio > 0.15) ||
      (lightBgRatio > 0.68 && horizEdgeDensity > 0.05 && colorfulRatio < 0.15) ||
      (lightBgRatio > 0.65 && horizEdgeDensity > 0.035 && colorfulRatio < 0.12);

    if (isMostlyText) {
      return {
        valid: false,
        reason: `mostly-text (lightBg=${metrics.lightBgRatio}, darkInk=${metrics.darkInkRatio}, colorful=${metrics.colorfulRatio}, textRows=${metrics.textRowRatio}, edge=${metrics.horizEdgeDensity})`,
        metrics,
      };
    }

    return { valid: true, ...metrics };
  } catch (err) {
    return { valid: false, reason: `Sharp image probe failed: ${err.message}` };
  }
}

/**
 * Priority 2: Cloudflare Workers AI (@cf/black-forest-labs/flux-1-schnell).
 * Called ONLY when strict Wikimedia Commons devotional matching does not find a qualifying painting.
 * Never logs or exposes CF_ACCOUNT_ID or CF_API_TOKEN.
 * Checks daily 10,000 Neurons/day UTC limit before calling and stops immediately on HTTP 429 / quota errors.
 */
export async function tryGenerateWithCloudflareAI({
  prompt,
  seed,
  destPath,
  usedHashesInReel,
  steps = CF_DEFAULT_STEPS,
  runNeuronsUsed = 0,
  now = new Date(),
  usageLogOverride = null,
}) {
  const accountId = (process.env.CF_ACCOUNT_ID || '').trim();
  const apiToken = (process.env.CF_API_TOKEN || '').trim();
  if (!accountId || !apiToken) {
    return { result: null, quotaExhausted: false, unavailable: true, neuronsSpent: 0 };
  }

  const safeSteps = Math.max(1, Math.min(8, Number(steps) || CF_DEFAULT_STEPS));
  const estimatedNeurons = calculateFluxSchnellNeurons(safeSteps);
  const budget = canSpendCfNeurons(estimatedNeurons, runNeuronsUsed, now, usageLogOverride);
  if (!budget.allowed) {
    logger.warn(
      `[Cloudflare AI] Daily Neuron quota reached (${budget.projected}/${budget.usage.limit} projected for UTC ${budget.usage.date}). Skipping Cloudflare AI and using strict Wikimedia Commons only.`
    );
    return { result: null, quotaExhausted: true, unavailable: false, neuronsSpent: 0 };
  }

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/black-forest-labs/flux-1-schnell`;
  const payload = {
    prompt: String(prompt || '').slice(0, 2048),
    steps: safeSteps,
    seed: Math.abs(Math.floor(Number(seed) || 1)) % 2147483647,
  };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(45000),
    });

    if (res.status === 429 || res.status === 402) {
      logger.warn(
        `[Cloudflare AI] HTTP ${res.status} (daily free quota/rate limit reached). Stopping Cloudflare AI calls for remaining scenes.`
      );
      return { result: null, quotaExhausted: true, unavailable: false, neuronsSpent: 0 };
    }

    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok) {
      let errMsg = `HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        const combinedErr = JSON.stringify(errJson?.errors || errJson || '').toLowerCase();
        errMsg = `HTTP ${res.status} (${combinedErr.slice(0, 160)})`;
        if (combinedErr.includes('quota') || combinedErr.includes('limit') || combinedErr.includes('neuron') || combinedErr.includes('4006')) {
          logger.warn(`[Cloudflare AI] Quota limit hit: ${errMsg}. Falling back to strict Wikimedia Commons only.`);
          return { result: null, quotaExhausted: true, unavailable: false, neuronsSpent: 0 };
        }
      } catch {}
      logger.warn(`[Cloudflare AI] Generation failed: ${errMsg}`);
      return { result: null, quotaExhausted: false, unavailable: false, neuronsSpent: 0 };
    }

    let buf;
    if (contentType.includes('application/json')) {
      const json = await res.json();
      if (json?.success === false) {
        const combinedErr = JSON.stringify(json?.errors || '').toLowerCase();
        if (combinedErr.includes('quota') || combinedErr.includes('limit') || combinedErr.includes('neuron') || combinedErr.includes('4006')) {
          logger.warn(`[Cloudflare AI] Quota exceeded in JSON response. Falling back to strict Wikimedia Commons only.`);
          return { result: null, quotaExhausted: true, unavailable: false, neuronsSpent: 0 };
        }
        logger.warn(`[Cloudflare AI] API reported failure: ${combinedErr.slice(0, 160)}`);
        return { result: null, quotaExhausted: false, unavailable: false, neuronsSpent: 0 };
      }
      const b64 = json?.result?.image;
      if (!b64 || typeof b64 !== 'string') {
        logger.warn('[Cloudflare AI] Missing result.image base64 payload in JSON response.');
        return { result: null, quotaExhausted: false, unavailable: false, neuronsSpent: 0 };
      }
      buf = Buffer.from(b64, 'base64');
    } else {
      buf = Buffer.from(await res.arrayBuffer());
    }

    const check = await validateImageBuffer(buf, contentType.includes('image/') ? contentType : '');
    if (!check.valid) {
      logger.warn(`[Cloudflare AI] Rejected generated image: ${check.reason}`);
      return { result: null, quotaExhausted: false, unavailable: false, neuronsSpent: estimatedNeurons };
    }

    const imageHash = computeImageSha256(buf);
    if (usedHashesInReel.has(imageHash) || isVisualAlreadyUsed(imageHash)) {
      logger.warn(`[Cloudflare AI] Duplicate image hash detected (${imageHash.slice(0, 12)}); rejecting reused image.`);
      return { result: null, quotaExhausted: false, unavailable: false, neuronsSpent: estimatedNeurons };
    }

    fs.writeFileSync(destPath, buf);
    logger.info(
      `[Cloudflare AI] Image check passed: ${check.width}x${check.height} | avgSat=${check.avgSat} | colorful=${check.colorfulRatio} | textCheck=PASS`
    );
    return {
      result: {
        filePath: destPath,
        source: 'cloudflare_ai',
        image_hash: imageHash,
        license: 'AI-generated (Cloudflare Workers AI)',
        neurons_used: estimatedNeurons,
        prompt_used: payload.prompt,
        artist_school: 'AI-generated (Raja Ravi Varma style)',
        quality_stats: {
          width: check.width,
          height: check.height,
          pixels: check.pixels,
          avgSat: check.avgSat,
          colorfulRatio: check.colorfulRatio,
          textRowRatio: check.textRowRatio,
          mostlyTextPassed: true,
        },
      },
      quotaExhausted: false,
      unavailable: false,
      neuronsSpent: estimatedNeurons,
    };
  } catch (err) {
    logger.warn(`[Cloudflare AI] Request error: ${err.message}`);
    return { result: null, quotaExhausted: false, unavailable: false, neuronsSpent: 0 };
  }
}

export const WIKIMEDIA_BLOCKLIST = [
  'mughal',
  'persian',
  'razmnama',
  'akbar',
  'akbarnama',
  'timurid',
  'safavid',
  'ottoman',
  'islamic',
];

export const DEVOTIONAL_SCHOOL_ALLOWLIST = [
  'raja ravi varma',
  'mewar',
  'rajput',
  'pahari',
  'kangra',
  'basohli',
  'tanjore',
  'thanjavur',
];

function stripHtmlText(value = '') {
  return String(value || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(str = '') {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractScriptureTerms(sourceScripture = '') {
  const raw = String(sourceScripture || '').trim();
  if (!raw) return [];
  const terms = new Set();
  const baseParts = raw
    .replace(/\([^)]*\)/g, ' / ')
    .split(/[\/&,]+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 4);

  for (const part of baseParts) {
    terms.add(part);
    const cleaned = part
      .replace(/\b(valmiki|tradition|episode|puranic|vaishnava|shaiva|warkari|gujarati|ashtachhap|mahipati)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 4) terms.add(cleaned);
  }
  return [...terms].filter((t) => !/^(canto|chapter|adi|vana|drona|shanti|udyoga|bhishma)$/i.test(t));
}

/**
 * Strictly evaluates a Wikimedia Commons candidate against:
 * 1. Mandatory Blocklist (Mughal, Persian, Razmnama, Akbar, Akbarnama, Timurid, Safavid, Ottoman, Islamic)
 * 2. Mandatory Indian Devotional Allowlist (Raja Ravi Varma, Mewar, Rajput, Pahari, Kangra, Basohli, Tanjore, Thanjavur)
 * 3. Mandatory Character OR Scripture metadata match (word-boundary match against title, description, Artist, categories)
 * 4. Verified Public Domain / CC0 license check
 *
 * Exported for unit testing.
 */
export function evaluateWikimediaCandidate({
  pageTitle = '',
  imageInfo = {},
  categories = [],
  characters = [],
  sourceScripture = '',
}) {
  const licenseCheck = verifyWikimediaPublicDomainLicense(imageInfo, pageTitle);
  if (!licenseCheck.ok) {
    return { ok: false, reason: licenseCheck.reason };
  }

  const meta = imageInfo.extmetadata || {};
  const artist = stripHtmlText(meta.Artist?.value);
  const credit = stripHtmlText(meta.Credit?.value);
  const description = stripHtmlText(meta.ImageDescription?.value);
  const objectName = stripHtmlText(meta.ObjectName?.value);
  const artMedium = stripHtmlText(meta.ArtMedium?.value);
  const cleanCategories = (Array.isArray(categories) ? categories : [])
    .map((c) => stripHtmlText(String(c || '').replace(/^Category:/i, '')))
    .filter(Boolean);

  // 1a. Expanded Non-Painting Blocklist (title, description, categories; word-boundary safe)
  const nonPaintingCheckText = [
    pageTitle,
    description,
    cleanCategories.join(' | '),
  ].join(' | ');

  for (const { term, regex } of NON_PAINTING_PATTERNS) {
    if (regex.test(nonPaintingCheckText)) {
      return {
        ok: false,
        reason: `Non-painting blocklist term "${term}" found in Wikimedia title/description/categories`,
      };
    }
  }

  // 1b. Positive Evidence Requirement: categories or extmetadata must contain painting(s) or artwork(s)
  const positiveEvidenceText = [
    cleanCategories.join(' | '),
    objectName,
    description,
    artMedium,
  ].join(' | ');

  const positiveMatches = [];
  if (/\bpaintings?\b/i.test(positiveEvidenceText)) positiveMatches.push('painting');
  if (/\bartworks?\b/i.test(positiveEvidenceText)) positiveMatches.push('artwork');
  if (positiveMatches.length === 0) {
    return {
      ok: false,
      reason: 'Missing positive "painting" or "artwork" evidence in categories or extmetadata (ObjectName, ImageDescription, ArtMedium)',
    };
  }

  const fullTextForBlocklist = [
    pageTitle,
    description,
    artist,
    credit,
    cleanCategories.join(' | '),
  ]
    .join(' | ')
    .toLowerCase();

  // 2. Mandatory Mughal/Persian Blocklist (case-insensitive across title, description, Artist, Credit, AND Categories)
  for (const blocked of WIKIMEDIA_BLOCKLIST) {
    if (fullTextForBlocklist.includes(blocked)) {
      return {
        ok: false,
        reason: `Blocked term "${blocked}" found in Wikimedia metadata`,
      };
    }
  }

  // 3. Mandatory Indian Devotional Allowlist
  const allowlistText = [
    pageTitle,
    description,
    artist,
    credit,
    cleanCategories.join(' | '),
  ]
    .join(' | ')
    .toLowerCase();

  const matchedSchools = DEVOTIONAL_SCHOOL_ALLOWLIST.filter((school) =>
    allowlistText.includes(school)
  );
  if (matchedSchools.length === 0) {
    return {
      ok: false,
      reason: 'Does not match any allowed Indian devotional school/artist (Raja Ravi Varma, Mewar, Rajput, Pahari, Kangra, Basohli, Tanjore/Thanjavur)',
    };
  }

  // 4. Mandatory Character OR Scripture match (word-boundary match in title, description, Artist, or Categories)
  const subjectText = [
    pageTitle,
    description,
    artist,
    cleanCategories.join(' | '),
  ].join(' | ');

  const matchedCharacters = (Array.isArray(characters) ? characters : []).filter((ch) => {
    const clean = String(ch || '').trim();
    if (clean.length < 3) return false;
    return new RegExp(`\\b${escapeRegExp(clean)}\\b`, 'i').test(subjectText);
  });

  const scriptureTerms = extractScriptureTerms(sourceScripture);
  const matchedScriptures = scriptureTerms.filter((st) =>
    new RegExp(`\\b${escapeRegExp(st)}\\b`, 'i').test(subjectText)
  );

  if (matchedCharacters.length === 0 && matchedScriptures.length === 0) {
    return {
      ok: false,
      reason: `Metadata does not explicitly match topic characters [${(characters || []).join(', ')}] or scripture "${sourceScripture}"`,
    };
  }

  return {
    ok: true,
    license: licenseCheck.license,
    artist: artist || 'Unknown / Traditional School',
    matchedSchool: matchedSchools.map((s) => s.replace(/\b\w/g, (c) => c.toUpperCase())).join(', '),
    positiveEvidence: positiveMatches.join(', '),
    categories: cleanCategories,
    matchedCharacters,
    matchedScriptures,
    matchedTerms: [...new Set([...matchedCharacters, ...matchedScriptures])],
  };
}

/**
 * Checks Wikimedia Commons extmetadata strictly for verified Public Domain / PD-* / CC0 licenses.
 */
function verifyWikimediaPublicDomainLicense(imageInfo = {}, pageTitle = '') {
  const titleLower = String(pageTitle || '').toLowerCase();
  // Reject non-paintings / modern camera snapshots by title heuristic (word-boundary for map/flag/logo)
  if (/(dsc_|img_|pxl_|screenshot|selfie|\blogo\b|\bmap\b|\bdiagram\b|\bflag\b)/i.test(titleLower)) {
    return { ok: false, reason: 'Non-painting filename' };
  }

  const meta = imageInfo.extmetadata || {};
  const licenseShort = stripHtmlText(meta.LicenseShortName?.value);
  const usageTerms = stripHtmlText(meta.UsageTerms?.value);
  const copyrighted = stripHtmlText(meta.Copyrighted?.value);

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
 * Fetches categories for a single Wikimedia page title if omitted due to API continuation limits.
 */
async function fetchWikimediaPageCategories(pageTitle) {
  const url =
    `https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent(pageTitle)}` +
    `&prop=categories&cllimit=100&format=json&origin=*`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {});
    const cats = pages[0]?.categories || [];
    return cats.map((c) => c.title || '').filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Priority 3: Wikimedia Commons strictly-filtered Indian devotional paintings (PD / CC0 only).
 */
async function tryFetchWikimediaPainting({
  queries = [],
  characters = [],
  sourceScripture = '',
  destPath,
  usedHashesInReel,
  usedUrlsInReel,
}) {
  const uniqueQueries = [...new Set(queries.map((q) => String(q || '').trim()).filter(Boolean))];

  for (let qi = 0; qi < uniqueQueries.length; qi++) {
    const query = uniqueQueries[qi];
    if (qi > 0) await sleep(300);
    const apiUrl =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
      `&gsrsearch=${encodeURIComponent(query)}&gsrnamespace=6&gsrlimit=10` +
      `&prop=imageinfo|categories&cllimit=max&iiprop=url|mime|size|extmetadata&iiurlwidth=1440&format=json&origin=*`;

    try {
      const res = await fetch(apiUrl, {
        headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) {
        logger.warn(`[Wikimedia] Search HTTP ${res.status} for "${query}".`);
        continue;
      }
      const data = await res.json();
      const pages = Object.values(data?.query?.pages || {});

      for (const page of pages) {
        const ii = page.imageinfo?.[0];
        if (!ii || !ii.url) continue;

        const mime = String(ii.mime || '').toLowerCase();
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) continue;
        const rawW = Number(ii.width || 0);
        const rawH = Number(ii.height || 0);
        if (rawW < MIN_IMAGE_WIDTH || rawH < MIN_IMAGE_HEIGHT || rawW * rawH < MIN_IMAGE_PIXELS) {
          logger.info(`[Wikimedia Filter] Rejected "${page.title}": low-resolution (${rawW}x${rawH}, ${rawW * rawH} px)`);
          continue;
        }

        const normUrl = normalizeVisualSourceUrl(ii.url);
        if (usedUrlsInReel.has(normUrl) || isVisualAlreadyUsed('', normUrl)) {
          continue;
        }

        let categories = (page.categories || []).map((c) => c.title || '').filter(Boolean);
        if (categories.length === 0) {
          categories = await fetchWikimediaPageCategories(page.title);
        }

        const evaluation = evaluateWikimediaCandidate({
          pageTitle: page.title,
          imageInfo: ii,
          categories,
          characters,
          sourceScripture,
        });
        if (!evaluation.ok) {
          logger.info(`[Wikimedia Filter] Rejected "${page.title}": ${evaluation.reason}`);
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
          if (!check.valid) {
            logger.info(`[Image Quality] Rejected "${page.title}": ${check.reason}`);
            continue;
          }

          const imageHash = computeImageSha256(buf);
          if (usedHashesInReel.has(imageHash) || isVisualAlreadyUsed(imageHash, normUrl)) {
            continue;
          }

          fs.writeFileSync(destPath, buf);
          logger.info(
            `[Image Quality] Accepted "${page.title}": ${check.width}x${check.height} | avgSat=${check.avgSat} | colorful=${check.colorfulRatio} | textCheck=PASS`
          );
          const pageUrl = `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`;
          return {
            filePath: destPath,
            source: 'wikimedia',
            source_url: normUrl,
            page_url: pageUrl,
            wikimedia_title: page.title,
            artist_school: `${evaluation.artist} (${evaluation.matchedSchool})`,
            matched_school: evaluation.matchedSchool,
            positive_evidence: evaluation.positiveEvidence,
            matched_categories: evaluation.categories.slice(0, 15),
            matched_terms: evaluation.matchedTerms,
            quality_stats: {
              width: check.width,
              height: check.height,
              pixels: check.pixels,
              avgSat: check.avgSat,
              avgSpread: check.avgSpread,
              lightBgRatio: check.lightBgRatio,
              darkInkRatio: check.darkInkRatio,
              colorfulRatio: check.colorfulRatio,
              textRowRatio: check.textRowRatio,
              mostlyTextPassed: true,
            },
            image_hash: imageHash,
            license: evaluation.license,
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
 * Acquires 5-6 unique, script-matched, Indian devotional, license-verified visual images for a mythology story.
 * Exact Priority Order:
 *   1. Strict Wikimedia Commons Devotional Match (blocklist, allowlist, characters/scripture match, PD/CC0, dedup)
 *   2. Cloudflare Workers AI (@cf/black-forest-labs/flux-1-schnell) ONLY when (1) misses & daily Neuron quota allows
 *   3. Strict Skip & Fail (InsufficientSceneVisualsError if < 5 unique valid scenes succeed)
 * NEVER falls back to assets/clips/, assets/defaults/, Pexels, or Mughal/Persian paintings.
 */
export async function acquireMythologySceneVisuals({
  topicId,
  scenes = [],
  outputDir,
  characters = [],
  sourceScripture = '',
  searchTerms = [],
}) {
  if (!Array.isArray(scenes) || scenes.length < 5) {
    throw new InsufficientSceneVisualsError(
      `Story "${topicId}" requires at least 5 script-matched scene prompts (got ${scenes?.length || 0}).`
    );
  }

  const scenesDir = path.join(outputDir, 'scenes');
  fs.mkdirSync(scenesDir, { recursive: true });

  const hasCfCreds = Boolean(
    (process.env.CF_ACCOUNT_ID || '').trim() && (process.env.CF_API_TOKEN || '').trim()
  );
  logger.info(
    `[Scene Visuals] Acquiring ${scenes.length} unique Hindu devotional visuals for "${topicId}" ` +
      `(Characters: [${characters.join(', ')}] | Priority: 1.Wikimedia Devotional PD -> ${hasCfCreds ? '2.Cloudflare AI (flux-1-schnell)' : '2.Cloudflare AI (not configured)'} -> 3.Strict Skip)...`
  );

  const usedHashesInReel = new Set();
  const usedUrlsInReel = new Set();
  const acquired = [];
  let cfQuotaExhausted = false;
  let runNeuronsUsed = 0;

  const topicSeedBase = parseInt(
    crypto.createHash('md5').update(`${topicId}_${Date.now()}`).digest('hex').slice(0, 7),
    16
  );

  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    const sceneNum = s.scene || i + 1;
    const destPath = path.join(scenesDir, `scene_${sceneNum}.jpg`);
    const sceneSeed = topicSeedBase + sceneNum * 977;
    const promptUsed = s.fullPrompt || s.prompt;

    let result = null;

    // Priority 1: Wikimedia Commons STRICT Indian Devotional PD/CC0 Paintings
    const primaryChar = characters[0] || '';
    const charDevotionalQueries = primaryChar
      ? [
          `Raja Ravi Varma ${primaryChar}`,
          `Kangra ${primaryChar}`,
          `Mewar ${primaryChar}`,
          `Tanjore ${primaryChar}`,
        ]
      : [];
    const wmQueries = [
      s.wikimediaQuery,
      ...(Array.isArray(searchTerms) ? searchTerms : []),
      ...charDevotionalQueries,
    ].filter(Boolean);

    result = await tryFetchWikimediaPainting({
      queries: wmQueries,
      characters,
      sourceScripture,
      destPath,
      usedHashesInReel,
      usedUrlsInReel,
    });

    // Priority 2: Cloudflare Workers AI (@cf/black-forest-labs/flux-1-schnell)
    // Used ONLY when strict Wikimedia Commons (Priority 1) did not find a qualifying unused painting.
    if (!result && hasCfCreds && !cfQuotaExhausted) {
      const cfAttempt = await tryGenerateWithCloudflareAI({
        prompt: promptUsed,
        seed: sceneSeed,
        destPath,
        usedHashesInReel,
        steps: CF_DEFAULT_STEPS,
        runNeuronsUsed,
      });
      if (cfAttempt.neuronsSpent > 0) {
        runNeuronsUsed = Number((runNeuronsUsed + cfAttempt.neuronsSpent).toFixed(2));
      }
      if (cfAttempt.quotaExhausted) {
        cfQuotaExhausted = true;
      }
      if (cfAttempt.result) {
        result = cfAttempt.result;
      }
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
        page_url: result.page_url || '',
        wikimedia_title: result.wikimedia_title || '',
        artist_school: result.artist_school || (result.source === 'wikimedia' ? 'Unknown' : 'AI-generated (Raja Ravi Varma style)'),
        matched_school: result.matched_school || '',
        positive_evidence: result.positive_evidence || '',
        matched_categories: result.matched_categories || [],
        matched_terms: result.matched_terms || [],
        quality_stats: result.quality_stats || null,
        prompt_used: result.source === 'wikimedia' ? '' : (result.prompt_used || promptUsed),
        neurons_used: Number(result.neurons_used || 0),
        image_hash: result.image_hash,
        license: result.license,
        date: new Date().toISOString(),
      });
      logger.success(
        `[Scene ${sceneNum}/${scenes.length}] Acquired from [${result.source}] | ` +
          `${result.wikimedia_title || `AI devotional (${result.neurons_used || 0} Neurons)`} | Hash: ${result.image_hash.slice(0, 12)}...`
      );
    } else {
      logger.warn(`[Scene ${sceneNum}/${scenes.length}] No valid unique Indian devotional visual passed strict filters.`);
    }
  }

  if (acquired.length < 5) {
    throw new InsufficientSceneVisualsError(
      `Only ${acquired.length}/${scenes.length} unique Indian devotional visuals passed strict filters for "${topicId}" (minimum 5 required). Skipping post without Mughal/Persian or fallback clips.`
    );
  }

  return acquired;
}
