/**
 * Normalized CardRenderModel & YGOPRODeck v7 Mapper
 * Decouples the Canvas renderer from raw API JSON.
 */

import {
  translateRace,
  translateSubtype,
  getSpellTrapHeader,
  translateAttribute,
} from './i18n.js';
import { buildCorsSafeImageUrls } from './api.js';
import { assignSetCode } from './catalog.js';
import { getEdisonErrataOverride } from './errata.js';

/**
 * Determines Edison frameType from YGOPRODeck `type` and `frameType` fields.
 */
function resolveFrameType(cardJson) {
  const rawFrame = (cardJson.frameType || '').toLowerCase();
  const rawType = (cardJson.type || '').toLowerCase();

  if (rawFrame === 'spell' || rawType.includes('spell')) return 'spell';
  if (rawFrame === 'trap' || rawType.includes('trap')) return 'trap';
  if (rawFrame === 'synchro' || rawType.includes('synchro')) return 'synchro';
  if (rawFrame === 'fusion' || rawType.includes('fusion')) return 'fusion';
  if (rawFrame === 'ritual' || rawType.includes('ritual')) return 'ritual';
  if (rawFrame === 'normal' || rawType.startsWith('normal')) return 'normal';
  if (rawFrame === 'token' || rawType.includes('token')) return 'normal';
  return 'effect';
}

/**
 * Maps Spell/Trap `race` to icon filename key.
 */
function resolveSpellTrapIcon(cardJson) {
  const race = (cardJson.race || '').toLowerCase();
  switch (race) {
    case 'quick-play':
      return 'quick-play';
    case 'continuous':
      return 'continuous';
    case 'equip':
      return 'equip';
    case 'field':
      return 'field';
    case 'ritual':
      return 'ritual';
    case 'counter':
      return 'counter';
    default:
      return null;
  }
}

/**
 * Builds the localized monster type line, e.g. "[Drago / Effetto]" or "[Guerriero / Synchro / Tuner / Effetto]".
 */
function buildMonsterTypeLine(cardJson, lang) {
  const parts = [];
  if (cardJson.race) {
    parts.push(translateRace(cardJson.race, lang));
  }

  const rawType = (cardJson.type || '').toLowerCase();
  const subtypeOrder = [
    'Fusion',
    'Ritual',
    'Synchro',
    'Toon',
    'Spirit',
    'Union',
    'Gemini',
    'Flip',
    'Tuner',
    'Effect',
    'Normal',
  ];

  for (const sub of subtypeOrder) {
    if (rawType.includes(sub.toLowerCase())) {
      parts.push(translateSubtype(sub, lang));
    }
  }

  // Fallback if neither Normal nor Effect matched (e.g. Token)
  if (parts.length === 1 && !rawType.includes('normal') && !rawType.includes('effect')) {
    parts.push(translateSubtype('Normal', lang));
  }

  return `[${parts.join(' / ')}]`;
}

/**
 * Formats ATK/DEF values (handles 0, null, and '?' represented as -1 or '?').
 */
function formatStat(val) {
  if (val === null || val === undefined) return null;
  if (val === -1 || val === '?') return '?';
  return String(val);
}

/**
 * Maps a raw YGOPRODeck card object into a normalized CardRenderModel.
 * @param {object} cardJson
 * @param {string} lang
 * @param {number} [artIndex=0]
 * @param {boolean} [useEdisonErrata=true]
 * @returns {object} CardRenderModel
 */
export function mapYgoProToRenderModel(cardJson, lang, artIndex = 0, useEdisonErrata = true) {
  const frameType = resolveFrameType(cardJson);
  const cardCategory =
    frameType === 'spell' ? 'spell' : frameType === 'trap' ? 'trap' : 'monster';

  const attribute =
    cardCategory === 'spell'
      ? 'SPELL'
      : cardCategory === 'trap'
        ? 'TRAP'
        : (cardJson.attribute || 'DARK').toUpperCase();

  const isNormalMonster =
    cardCategory === 'monster' &&
    frameType === 'normal' &&
    !(cardJson.type || '').toLowerCase().includes('effect');

  const typeLine =
    cardCategory === 'monster'
      ? buildMonsterTypeLine(cardJson, lang)
      : `[${getSpellTrapHeader(cardCategory, lang)}]`;

  const spellTrapIcon =
    cardCategory === 'monster' ? null : resolveSpellTrapIcon(cardJson);

  const images = Array.isArray(cardJson.card_images) ? cardJson.card_images : [];
  const safeArtIndex = images.length > 0 ? Math.max(0, Math.min(artIndex, images.length - 1)) : 0;
  const chosenImage = images[safeArtIndex] || {};
  const rawArtUrl = chosenImage.image_url_cropped || chosenImage.image_url || '';
  const { primary: artworkUrl, fallback: artworkFallbackUrl } = buildCorsSafeImageUrls(rawArtUrl);

  const displayId = chosenImage.id || cardJson.id || 0;
  const passcode = String(displayId).padStart(8, '0');
  const errataOverride = useEdisonErrata ? getEdisonErrataOverride(cardJson.id, lang) : null;

  return {
    id: cardJson.id,
    name: cardJson.name || '',
    cardCategory,
    frameType,
    attribute,
    attributeLabel: translateAttribute(attribute, lang),
    level: cardCategory === 'monster' ? (cardJson.level ?? null) : null,
    typeLine,
    spellTrapIcon,
    isNormalMonster,
    desc: errataOverride?.desc ?? (cardJson.desc || ''),
    atk: cardCategory === 'monster' ? formatStat(cardJson.atk) : null,
    def: cardCategory === 'monster' ? formatStat(cardJson.def) : null,
    artworkUrl,
    artworkFallbackUrl,
    artworkCount: Math.max(1, images.length),
    artIndex: safeArtIndex,
    passcode,
    setCode: assignSetCode(cardJson, lang),
  };
}

