/**
 * Asset Preloader & In-Memory Cache
 * Loads local PNG/WebP templates, attribute icons, level/spell/trap icons, card back, and Web Fonts.
 */

export let ASSET_BASE_URL = './assets';

export function setAssetBaseUrl(url) {
  ASSET_BASE_URL = url.replace(/\/+$/, '');
}

// Asset modes: Lo-Fi ('standard', the default) and Hi-Fi ('lossless'). In lossless mode the
// frames, attributes, icons and the Original YGO back come from the optional lossless masters
// ("assets/lossless frames/..." and so on); every other file is the same in both modes.
export const ASSET_MODE_STANDARD = 'standard';
export const ASSET_MODE_LOSSLESS = 'lossless';

/**
 * The asset mode to use: a missing mode (undefined or null) is 'standard'. Any value other than
 * the two modes is a TypeError.
 */
export function normalizeAssetMode(mode) {
  if (mode === undefined || mode === null) return ASSET_MODE_STANDARD;
  if (mode === ASSET_MODE_STANDARD || mode === ASSET_MODE_LOSSLESS) return mode;
  throw new TypeError(`Unknown asset mode: ${String(mode)}`);
}

const FRAME_FILES = {
  normal: 'frames/Card-normal.webp',
  effect: 'frames/Card-effect.webp',
  ritual: 'frames/Card-ritual.webp',
  fusion: 'frames/Card-fusion.webp',
  synchro: 'frames/Card-synchro.webp',
  xyz: 'frames/Card-xyz.webp',
  token: 'frames/Card-token.webp',
  'token-no-stats': 'frames/Card-token-no-stats.webp',
  'dark-synchro': 'frames/Card-dark-synchro.webp',
  legendary: 'frames/Card-legendary.webp',
  'legendary-stats': 'frames/Card-legendary-stats.webp',
  obelisk: 'frames/Card-obelisk.webp',
  slifer: 'frames/Card-slifer.webp',
  ra: 'frames/Card-ra.webp',
  'pendulum-normal': 'frames/Card-pendulum-normal.webp',
  'pendulum-effect': 'frames/Card-pendulum-effect.webp',
  'pendulum-ritual': 'frames/Card-pendulum-ritual.webp',
  'pendulum-fusion': 'frames/Card-pendulum-fusion.webp',
  'pendulum-synchro': 'frames/Card-pendulum-synchro.webp',
  'pendulum-xyz': 'frames/Card-pendulum-xyz.webp',
  spell: 'frames/Card-spell.webp',
  trap: 'frames/Card-trap.webp',
  'spell-icon': 'frames/Card-spell-icon.webp',
  'trap-icon': 'frames/Card-trap-icon.webp',
  skill: 'frames/Card-skill.webp',
};

// Frames worth warming up at startup; the rest load on first use.
const PRELOAD_FRAMES = ['normal', 'effect', 'ritual', 'fusion', 'synchro', 'xyz', 'spell', 'trap'];

// Link frames: one file per arrow combination, with the Link Rating printed on it.
// Codes are listed in this fixed order in the file name, e.g. link-3/Card-link-TL-T-BR.webp
export const LINK_ARROW_ORDER = ['TL', 'T', 'TR', 'L', 'R', 'BL', 'B', 'BR'];

/**
 * Returns the asset path of the Link frame for the given arrow codes, or null if none are lit.
 */
export function linkFramePath(arrows) {
  const lit = new Set(arrows || []);
  const codes = LINK_ARROW_ORDER.filter((c) => lit.has(c));
  if (codes.length === 0) return null;
  return `frames/link frames/link-${codes.length}/Card-link-${codes.join('-')}.webp`;
}

const ATTRIBUTE_FILES = {
  DARK: 'attributes/Dark_cn.webp',
  LIGHT: 'attributes/Light_cn.webp',
  EARTH: 'attributes/Earth_cn.webp',
  WATER: 'attributes/Water_cn.webp',
  FIRE: 'attributes/Fire_cn.webp',
  WIND: 'attributes/Wind_cn.webp',
  DIVINE: 'attributes/Divine_cn.webp',
  SPELL: 'attributes/Spell_cn.webp',
  TRAP: 'attributes/Trap_cn.webp',
};

const ICON_FILES = {
  level: 'icons/Level1_Star.png',
  rank: 'icons/Rank1_Star.png',
  'dark-synchro': 'icons/DarkSynchro1_Star.png',
  'quick-play': 'icons/Quick-Play.webp',
  continuous: 'icons/Continuous.webp',
  equip: 'icons/Equip.webp',
  field: 'icons/Field.webp',
  ritual: 'icons/Ritual.webp',
  counter: 'icons/Counter.webp',
};

export const BACK_FILES = {
  tcg: 'backs/Back_card_yugioh_TCG.webp',
  ocg: 'backs/Back_card_yugioh_OCG.webp',
  kr: 'backs/Back_card_yugioh_KR.webp',
  proxyforge: 'backs/Back_card_yugioh_hd_ProxyForge.webp',
  classic: 'backs/Back_card_yugioh_hd.webp',
  og: 'backs/Back_card_yugioh_OG.webp',
  masterduel: 'backs/Back_card_yugioh_MasterDuel.webp',
  hieroglyphs: 'backs/Back_card_yugioh_Hieroglyphs.webp',
  anime: 'backs/Back_card_yugioh_Anime.webp',
};

const LOSSLESS_DIRS = ['frames/', 'attributes/', 'icons/'];

/** Whether a relative asset path has a lossless master (see resolveAssetPath). */
function hasLosslessMaster(rel) {
  return LOSSLESS_DIRS.some((dir) => rel.startsWith(dir)) || rel === BACK_FILES.og;
}

/**
 * The relative path of an asset in the given mode. In lossless mode a path under frames/,
 * attributes/ or icons/, or the Original YGO back, gets "lossless " put before its first folder:
 * frames/link frames/link-2/Card-link-BL-BR.webp becomes
 * lossless frames/link frames/link-2/Card-link-BL-BR.webp. Every other path is returned unchanged.
 * Must match resolve_asset_path in server/config.py.
 */
export function resolveAssetPath(rel, mode) {
  const m = normalizeAssetMode(mode);
  if (m !== ASSET_MODE_LOSSLESS || typeof rel !== 'string' || !hasLosslessMaster(rel)) return rel;
  return `lossless ${rel}`;
}

/** The URL of a relative asset path in the given mode (encoded once). */
function assetUrl(rel, mode) {
  return `${ASSET_BASE_URL}/${encodeURI(resolveAssetPath(rel, mode))}`;
}

/**
 * Every lossless master the app can use, as relative paths ("lossless frames/Card-normal.webp", ...),
 * derived from the asset maps: 25 frames, the 255 Link frames (every nonempty set of arrows), 9
 * attributes, 9 icons and the Original YGO back, 299 in all. Must match lossless_asset_paths in
 * server/config.py and the tracked files under assets/lossless *.
 */
export function losslessAssetPaths() {
  const rels = [...Object.values(FRAME_FILES)];
  for (let mask = 1; mask < 1 << LINK_ARROW_ORDER.length; mask++) {
    rels.push(linkFramePath(LINK_ARROW_ORDER.filter((_, i) => mask & (1 << i))));
  }
  rels.push(...Object.values(ATTRIBUTE_FILES), ...Object.values(ICON_FILES), BACK_FILES.og);
  return rels.map((rel) => resolveAssetPath(rel, ASSET_MODE_LOSSLESS));
}

/** A lossless master that could not be loaded. Never a silent null: the card must not be drawn. */
export class LosslessAssetError extends Error {
  constructor(path, url) {
    super(`Lossless asset could not be loaded: ${path}`);
    this.name = 'LosslessAssetError';
    this.path = path;
    this.url = url;
  }
}

/**
 * Checks, without downloading any image, that every lossless master is served: a no-store HEAD
 * request for each, with a timeout on each. The first path is checked alone (a host without the
 * pack fails fast), then the rest by a small pool. A path passes only with an OK status, an
 * image/* content type and a content length above zero; a missing file, an HTML fallback, an
 * empty file, a host that refuses HEAD, a network error or a timeout fails the whole check, and
 * nothing more is asked after the first failure.
 * @param {{ fetch?: typeof fetch, timeoutMs?: number, concurrency?: number }} [options]
 * @returns {Promise<boolean>} never rejects
 */
export async function verifyLosslessAssetsStatic(options = {}) {
  try {
    const doFetch = options.fetch || globalThis.fetch?.bind(globalThis);
    if (typeof doFetch !== 'function') return false;
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 10000;
    const concurrency = Math.max(1, Math.floor(Number(options.concurrency) || 6));
    const urls = losslessAssetPaths().map((p) => `${ASSET_BASE_URL}/${encodeURI(p)}`);
    const inFlight = new Set();
    let failed = false;

    const check = async (url) => {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      inFlight.add(controller);
      let timer = null;
      try {
        const timeout = new Promise((resolve) => {
          timer = setTimeout(() => {
            controller?.abort();
            resolve(null);
          }, timeoutMs);
        });
        const res = await Promise.race([
          doFetch(url, { method: 'HEAD', cache: 'no-store', signal: controller?.signal }),
          timeout,
        ]);
        if (!res || !res.ok) return false;
        const type = String(res.headers?.get('content-type') || '').trim().toLowerCase();
        const length = String(res.headers?.get('content-length') ?? '').trim();
        return type.startsWith('image/') && /^\d+$/.test(length) && Number(length) > 0;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
        inFlight.delete(controller);
      }
    };
    const fail = () => {
      failed = true;
      for (const c of inFlight) c?.abort();
    };

    if (!(await check(urls[0]))) return false;
    let next = 1;
    const worker = async () => {
      while (!failed && next < urls.length) {
        const url = urls[next++];
        if (!(await check(url))) fail();
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, urls.length - 1) }, worker));
    return !failed;
  } catch {
    return false;
  }
}

const FONT_FILES = {
  YGOTitle: 'fonts/card-title.ttf',
  YGOSmallCapsBold: 'fonts/card-type-bold.ttf',
  YGOEffect: 'fonts/card-effect.ttf',
  YGOLoreItalic: 'fonts/card-lore-italic.ttf',
  // Passcode, set code and bottom watermark
  YGOSmallPrint: 'fonts/card-pack-and-serial-and-watermark_fontStoneSerifITCProMedium.OTF',
  // Edition texts; SPEED DUEL and DUEL TERMINAL in the second
  YGOEdition: 'fonts/1st-Edition-and-LIMITEDEDITION_font-StoneSerifITCProSemiBd.OTF',
  YGOEditionWide: 'fonts/speed-duel-and-DUEL-TERMINAL_FONT-Copperplate-Gothic-Std-31-BC.ttf',
  YGOPendulumScale: 'fonts/Pendulum-Scale-text_MatrixBoldSmallCaps.ttf',
  YGOAttribute: 'fonts/Attribute-text-StoneSerifITCProBold.OTF',
};

const imageCache = new Map();
const processedFrameCache = new Map();
const pendingLoads = new Map();
const loadedFontFamilies = new Set();
let fontsPromise = null;

/**
 * Punches out an opaque white artwork window from lossy WebP/JPEG card frames
 * using a fast flood-fill from the artwork center, with 1px edge anti-aliasing.
 * If the frame already has transparency in the center, returns it unchanged.
 */
function ensureFrameTransparency(img) {
  if (!img) return null;
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) return img;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);

  const cx = Math.floor(w * 0.5);
  const cy = Math.floor(h * 0.44);
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  const centerIdx = (cy * w + cx) * 4;
  // Already transparent in the artwork window
  if (data[centerIdx + 3] < 200) {
    return img;
  }

  // Only process if the center is near-white (opaque placeholder window)
  if (data[centerIdx] < 220 || data[centerIdx + 1] < 220 || data[centerIdx + 2] < 220) {
    return img;
  }

  // Restrict flood-fill strictly inside the artwork box bounds so outer frame/Synchro white is untouched
  // (wide enough for the Pendulum artwork window, which runs almost edge to edge)
  const minX = Math.floor(w * 0.05);
  const maxX = Math.ceil(w * 0.95);
  const minY = Math.floor(h * 0.16);
  const maxY = Math.ceil(h * 0.72);

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array((maxX - minX + 1) * (maxY - minY + 1));
  let head = 0;
  let tail = 0;

  const startPos = cy * w + cx;
  visited[startPos] = 1;
  queue[tail++] = startPos;

  const isNearWhite = (pixelIdx) => {
    const o = pixelIdx * 4;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    return minC >= 205 && (maxC - minC) <= 32;
  };

  while (head < tail) {
    const pos = queue[head++];
    const px = pos % w;
    const py = (pos - px) / w;
    const o = pos * 4;

    if (isNearWhite(pos)) {
      data[o + 3] = 0;

      if (px > minX) {
        const n = pos - 1;
        if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
      }
      if (px < maxX) {
        const n = pos + 1;
        if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
      }
      if (py > minY) {
        const n = pos - w;
        if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
      }
      if (py < maxY) {
        const n = pos + w;
        if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
      }
    } else {
      // Soft feather 1px anti-aliased light grey edge bordering the white cutout
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      const lum = (r + g + b) / 3;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > 180 && sat < 32) {
        data[o + 3] = Math.max(0, Math.min(255, Math.round((215 - lum) * 6)));
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/**
 * Loads a single image with optional CORS anonymous mode.
 * Returns null (and logs warning) on failure instead of throwing.
 */
function loadImageSafe(url, useCors = false) {
  if (!url) return Promise.resolve(null);
  const cacheKey = `${useCors ? 'cors:' : ''}${url}`;
  if (imageCache.has(cacheKey)) {
    return Promise.resolve(imageCache.get(cacheKey));
  }
  if (pendingLoads.has(cacheKey)) {
    return pendingLoads.get(cacheKey);
  }

  const promise = new Promise((resolve) => {
    const img = new Image();
    if (useCors && !url.startsWith('blob:') && !url.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    // Kept only while this load is still the one asked for: a photo let go of meanwhile (see
    // releaseObjectUrl) is not put back
    const current = () => pendingLoads.get(cacheKey) === promise;
    img.onload = () => {
      if (current()) {
        imageCache.set(cacheKey, img);
        pendingLoads.delete(cacheKey);
      }
      resolve(img);
    };
    img.onerror = () => {
      console.warn(`[Assets] Missing or failed to load asset: ${url}`);
      if (current()) pendingLoads.delete(cacheKey);
      resolve(null);
    };
    img.src = url;
  });

  pendingLoads.set(cacheKey, promise);
  return promise;
}

/**
 * Lets go of an object URL (blob:) nothing uses any more, such as a photo that was replaced or
 * removed: revokes it and forgets its image, so the image does not stay for the rest of the
 * session. A load of it still running ends for whoever waits for it, but is not kept.
 */
export function releaseObjectUrl(url) {
  if (!url) return;
  URL.revokeObjectURL(url);
  imageCache.delete(url);
  pendingLoads.delete(url);
}

/**
 * Loads an external artwork image with CORS-safe proxy primary URL and direct fallback.
 */
export async function loadArtworkImage(primaryUrl, fallbackUrl = '') {
  if (!primaryUrl && !fallbackUrl) return null;

  // Local blob/data URLs don't need CORS proxy
  if (primaryUrl && (primaryUrl.startsWith('blob:') || primaryUrl.startsWith('data:'))) {
    return loadImageSafe(primaryUrl, false);
  }

  if (primaryUrl) {
    const img = await loadImageSafe(primaryUrl, true);
    if (img) return img;
  }

  if (fallbackUrl && fallbackUrl !== primaryUrl) {
    const fallbackImg = await loadImageSafe(fallbackUrl, true);
    if (fallbackImg) return fallbackImg;
  }

  return null;
}

/**
 * Loads a mapped asset in the given mode. A file that fails to load gives null, as before,
 * except a lossless master, which rejects with LosslessAssetError.
 */
async function loadModeAsset(rel, mode) {
  const m = normalizeAssetMode(mode);
  const resolved = resolveAssetPath(rel, m);
  const url = `${ASSET_BASE_URL}/${encodeURI(resolved)}`;
  const img = await loadImageSafe(url);
  if (!img && resolved !== rel) throw new LosslessAssetError(resolved, url);
  return img;
}

/**
 * Returns the processed frame for a frame type. For 'link', pass the lit arrow codes;
 * an unknown type, or a Link card with no arrows, falls back to the Effect frame.
 * assetMode: 'standard' (default) or 'lossless'; a lossless master that fails rejects with
 * LosslessAssetError.
 */
export async function getFrameImage(frameType, linkArrows = null, assetMode) {
  const mode = normalizeAssetMode(assetMode);
  let rel = FRAME_FILES[FRAME_FILES[frameType] ? frameType : 'effect'];
  if (frameType === 'link') {
    const linkRel = linkFramePath(linkArrows);
    if (linkRel) rel = linkRel;
  }
  // Keyed by the URL, so the two modes keep their own frames and switching back reuses them
  const url = assetUrl(rel, mode);
  if (processedFrameCache.has(url)) {
    return processedFrameCache.get(url);
  }
  const img = await loadModeAsset(rel, mode);
  if (!img) return null;
  // Callers that were waiting for the same load all come back here: the first one processes the
  // frame, the rest take its result instead of running the transparency pass again
  if (processedFrameCache.has(url)) {
    return processedFrameCache.get(url);
  }
  const processed = ensureFrameTransparency(img);
  processedFrameCache.set(url, processed);
  return processed;
}

export async function getAttributeImage(attribute, assetMode) {
  const mode = normalizeAssetMode(assetMode);
  const key = (attribute || 'DARK').toUpperCase();
  const rel = ATTRIBUTE_FILES[key];
  if (!rel) return null;
  return loadModeAsset(rel, mode);
}

/** URL of an Attribute orb, for showing it in the page (null if unknown). */
export function getAttributeAssetUrl(attribute, assetMode) {
  const mode = normalizeAssetMode(assetMode);
  const rel = ATTRIBUTE_FILES[(attribute || '').toUpperCase()];
  return rel ? assetUrl(rel, mode) : null;
}

/** URL of a Level/Rank star or Spell/Trap icon, for showing it in the page (null if unknown). */
export function getIconAssetUrl(iconKey, assetMode) {
  const mode = normalizeAssetMode(assetMode);
  const rel = ICON_FILES[iconKey];
  return rel ? assetUrl(rel, mode) : null;
}

export async function getIconImage(iconKey, assetMode) {
  const mode = normalizeAssetMode(assetMode);
  const rel = ICON_FILES[iconKey];
  if (!rel) return null;
  return loadModeAsset(rel, mode);
}

/**
 * The full-size card back. In lossless mode only the Original YGO back ('og') has a master;
 * the other backs are the same files in both modes.
 */
export async function getBackImage(backMode = 'proxyforge', assetMode) {
  const mode = normalizeAssetMode(assetMode);
  const rel = BACK_FILES[backMode] || BACK_FILES.proxyforge;
  return loadModeAsset(rel, mode);
}

export async function getClassicBackImage() {
  return getBackImage('classic');
}

export async function getEffectLogoImage() {
  return loadImageSafe(`${ASSET_BASE_URL}/LogoDark.png`);
}

export function isFontLoaded(family) {
  return loadedFontFamilies.has(family);
}

/**
 * Eagerly loads all Yu-Gi-Oh! card TTF fonts via FontFace API so Canvas never falls back
 * due to lazy CSS @font-face evaluation or stale CSS caches.
 */
export function ensureFontsLoaded() {
  if (fontsPromise) return fontsPromise;
  if (typeof FontFace === 'undefined' || !document.fonts) {
    fontsPromise = Promise.resolve();
    return fontsPromise;
  }

  fontsPromise = (async () => {
    await Promise.all(
      Object.entries(FONT_FILES).map(async ([family, rel]) => {
        const url = `${ASSET_BASE_URL}/${rel}`;
        try {
          const face = new FontFace(family, `url('${url}')`, {
            weight: '400',
            style: 'normal',
          });
          const loaded = await face.load();
          document.fonts.add(loaded);
          loadedFontFamilies.add(family);
        } catch (err) {
          console.warn(`[Assets] Failed to load font ${family} from ${url}:`, err);
        }
      })
    );
    await document.fonts.ready;
  })();

  return fontsPromise;
}

/**
 * Preloads all core templates, attributes, icons, and Web Fonts. Card backs are left out:
 * getBackImage loads the chosen one when a printed sheet needs it, and the back picker shows
 * the small copies in assets/backs/thumbs. Always the standard files: lossless masters load
 * when a card first needs them.
 */
export async function preloadCoreAssets() {
  const urls = [
    ...Object.values(ATTRIBUTE_FILES),
    ...Object.values(ICON_FILES),
  ].map((rel) => `${ASSET_BASE_URL}/${rel}`);

  await Promise.all([
    ensureFontsLoaded(),
    getEffectLogoImage(),
    ...PRELOAD_FRAMES.map((frameKey) => getFrameImage(frameKey)),
    ...urls.map((url) => loadImageSafe(url)),
  ]);
}

/**
 * Sets the favicon adaptively based on the browser's color scheme
 * (LogoLight.png on dark UI, LogoDark.png on light UI).
 */
export function initAdaptiveFavicon() {
  const link = document.getElementById('favicon-link');
  if (!link || typeof window.matchMedia !== 'function') return;

  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    link.href = `${ASSET_BASE_URL}/${mq.matches ? 'LogoLight.png' : 'LogoDark.png'}`;
  };
  apply();
  mq.addEventListener('change', apply);
}

