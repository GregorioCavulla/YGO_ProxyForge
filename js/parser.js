/**
 * Multi-format decklist parser:
 * 1. ydke:// URLs (Base64 little-endian Uint32 passcodes)
 * 2. .ydk deck files
 * 3. Free-form text lines (e.g. "3 Blue-Eyes White Dragon", "2 74677422", "1 Cyber Dragon [1]")
 */

/**
 * Decodes a Base64 string into an array of uint32 passcodes (little-endian).
 */
function decodeYdkeSection(b64) {
  if (!b64) return [];
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const ids = [];
  for (let offset = 0; offset + 4 <= bytes.length; offset += 4) {
    ids.push(view.getUint32(offset, true));
  }
  return ids;
}

/**
 * Parses a ydke://<main>!<extra>!<side>! link.
 */
function parseYdke(raw) {
  const trimmed = raw.trim();
  const payload = trimmed.slice('ydke://'.length);
  const sections = payload.split('!');
  const counts = new Map();

  for (let i = 0; i < Math.min(sections.length, 3); i++) {
    const ids = decodeYdkeSection(sections[i]);
    for (const id of ids) {
      const key = String(id);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }

  return Array.from(counts.entries()).map(([query, qty]) => ({
    query,
    isId: true,
    qty,
    artIndex: 0,
  }));
}

/**
 * Parses .ydk content (ignores #comments, !side, empty lines, groups numeric passcodes).
 */
function parseYdk(raw) {
  const counts = new Map();
  const lines = raw.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) {
      continue;
    }
    if (/^\d+$/.test(trimmed)) {
      const normalized = String(parseInt(trimmed, 10));
      counts.set(normalized, (counts.get(normalized) || 0) + 1);
    }
  }

  return Array.from(counts.entries()).map(([query, qty]) => ({
    query,
    isId: true,
    qty,
    artIndex: 0,
  }));
}

const SECTION_HEADER_KEYWORDS = new Set([
  // Deck sections
  'main', 'main deck', 'maindeck',
  'extra', 'extra deck', 'extradeck',
  'side', 'side deck', 'sidedeck',
  'deck', 'total', 'cards', 'carte',
  // Monster headers (IT, EN, FR, DE, PT)
  'monster', 'monsters', 'monster card', 'monster cards',
  'mostro', 'mostri', 'carta mostro', 'carte mostro',
  'monstre', 'monstres', 'carte monstre', 'cartes monstre',
  'monstro', 'monstros', 'monsterkarte', 'monsterkarten',
  // Spell headers
  'spell', 'spells', 'spell card', 'spell cards',
  'magia', 'magie', 'magias', 'carta magia', 'carte magia',
  'carte magie', 'cartes magie', 'zauber', 'zauberkarte', 'zauberkarten',
  // Trap headers
  'trap', 'traps', 'trap card', 'trap cards',
  'trappola', 'trappole', 'carta trappola', 'carte trappola',
  'piège', 'pièges', 'piege', 'pieges', 'carte piège', 'cartes piège',
  'falle', 'fallenkarte', 'fallenkarten', 'armadilha', 'armadilhas',
  // Extra / subtype section headers
  'fusion', 'fusions', 'fusione', 'fusioni',
  'synchro', 'synchros', 'xyz', 'link', 'pendulum',
  'ritual', 'rituali', 'tuner',
]);

/**
 * Returns true if a free-text line is a decklist section header (e.g. "Main Deck (40)", "=== Extra ===", "Mostri:")
 * or decorative separator rather than a card name.
 */
function isSectionHeaderLine(line) {
  if (/^[-=*_~.:#\s]+$/.test(line)) return true;

  const normalized = line
    .replace(/^[-=*_~#\s]+|[-=*_~:\s]+$/g, '')
    .replace(/(?:\(\s*\d+\s*\)|\[\s*\d+\s*\]|:\s*\d+)\s*$/g, '')
    .replace(/^[-=*_~#\s]+|[-=*_~:\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  return SECTION_HEADER_KEYWORDS.has(normalized);
}

/**
 * Parses free-form text lines into card query descriptors.
 * Supports:
 * - "3 Drago Bianco Occhi Blu"
 * - "2x 74677422"
 * - "1 Cyber Drago [1]" (1-based or 0-based? Prompt example says "[1]" -> we treat [N] as 0-based artIndex if 0, or 1-based? Let's treat [N] as 1-based user-facing or clamp cleanly; wait: if someone writes [1] for 2nd art or 1st art: let's parse integer N >= 0, and if N >= 1 treat as 0-based? Wait: in UI preview it says "< 1/N >", so 1-based [1] = first art, [2] = second art -> artIndex = Math.max(0, N - 1) if N >= 1, or 0 if [0].)
 */
function parseFreeText(raw) {
  const entries = [];
  const lines = raw.split(/\r?\n/);

  for (const line of lines) {
    let trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith('!')) {
      continue;
    }

    if (isSectionHeaderLine(trimmed)) {
      continue;
    }

    let qty = 1;
    let artIndex = 0;

    // Optional trailing artwork selector [N]
    const artMatch = trimmed.match(/\[(\d+)\]\s*$/);
    if (artMatch) {
      const n = parseInt(artMatch[1], 10);
      artIndex = n > 0 ? n - 1 : 0;
      trimmed = trimmed.slice(0, artMatch.index).trim();
    }

    // Optional leading quantity: "3 ", "3x ", "x3 "
    const qtyMatch = trimmed.match(/^(\d+)\s*[xX×]?\s+(.+)$/);
    if (qtyMatch) {
      qty = Math.max(1, parseInt(qtyMatch[1], 10));
      trimmed = qtyMatch[2].trim();
    }

    if (!trimmed) continue;

    const isId = /^\d{4,10}$/.test(trimmed);
    const query = isId ? String(parseInt(trimmed, 10)) : trimmed;

    entries.push({ query, isId, qty, artIndex });
  }

  return entries;
}

/**
 * Auto-detects format (ydke://, .ydk, or free text) and returns normalized entries.
 * @param {string} rawText
 * @returns {{ query: string, isId: boolean, qty: number, artIndex: number }[]}
 */
export function parseDeckInput(rawText) {
  if (!rawText || !rawText.trim()) return [];
  const trimmed = rawText.trim();

  if (trimmed.startsWith('ydke://')) {
    return parseYdke(trimmed);
  }

  // Detect .ydk format: has #main / #extra / !side / #created by, or all non-comment lines are pure numeric passcodes
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hasYdkHeader = lines.some((l) => /^#(main|extra|created)/i.test(l) || /^!side/i.test(l));
  const nonCommentLines = lines.filter((l) => !l.startsWith('#') && !l.startsWith('!'));
  const allNumeric = nonCommentLines.length > 0 && nonCommentLines.every((l) => /^\d{4,10}$/.test(l));

  if (hasYdkHeader || (allNumeric && nonCommentLines.length >= 2)) {
    return parseYdk(trimmed);
  }

  return parseFreeText(trimmed);
}

