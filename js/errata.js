/**
 * Edison Pre-Errata Text Registry
 * Loads ./edison_errata.json and provides localized pre-errata text overrides by card ID.
 */

const ERRATA_URL = './edison_errata.json';

let errataMap = {};
let loadPromise = null;

export function initEdisonErrata() {
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    try {
      const res = await fetch(ERRATA_URL, { cache: 'no-store' });
      if (!res.ok) return errataMap;
      const data = await res.json();
      if (data && typeof data === 'object') {
        errataMap = data;
      }
    } catch (err) {
      console.warn('[Errata] Unable to load edison_errata.json:', err);
    }
    return errataMap;
  })();

  return loadPromise;
}

/**
 * Returns pre-errata override fields (e.g. { desc }) if present for the card ID, or null.
 */
export function getEdisonErrataOverride(cardId, lang = 'it') {
  const entry = errataMap[String(cardId)];
  if (!entry || !entry.desc) return null;
  const desc = entry.desc[lang] ?? null;
  if (!desc) return null;
  return { desc };
}

