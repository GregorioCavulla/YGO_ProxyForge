/**
 * Print preview: shows the sheets of the PDF in place of the card list, each front sheet followed by
 * its mirrored back sheet. Cards are drawn from their tiles at their trim size, without the bleed.
 */

import { BACK_FILES, LosslessAssetError, getBackImage } from './assets.js';
import { t } from './i18n.js';
import { CUT_BORDER_COLOR, computeLayout, registrationMarkRects } from './pdf.js';

// Backing width of a sheet canvas; CSS scales the sheet to fit the window
const SHEET_WIDTH_PX = 1000;

const dom = {};
let state = null;
// { tileShowsMode(item, assetMode), onLosslessError(err, assetMode) } (see initPrintPreview)
let host = null;
let showing = false;
// Counts the times the view changes: sheets asked for before leaving the print preview are left
// behind, even once it shows again
let views = 0;
let frame = 0;
let drawId = 0;
// The card images (Lo-Fi or Hi-Fi) the sheets in the page were drawn in, null before the first
let sheetsMode = null;

/**
 * The same corner marks as drawCropMarks in pdf.js, on a canvas scaled to millimetres.
 */
function drawCropMarks(ctx, x, y, w, h, markLen) {
  ctx.beginPath();
  for (const [cx, cy, dx, dy] of [
    [x, y, -1, -1],
    [x + w, y, 1, -1],
    [x, y + h, -1, 1],
    [x + w, y + h, 1, 1],
  ]) {
    ctx.moveTo(cx + dx * markLen, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + dy * markLen);
  }
  ctx.stroke();
}

function createSheet() {
  const figure = document.createElement('figure');
  figure.className = 'print-sheet';
  figure.append(document.createElement('canvas'), document.createElement('figcaption'));
  return figure;
}

/**
 * Draws one sheet: each source at the trim rectangle of its slot, in the PDF's slot order. A back
 * sheet mirrors the columns and has no registration marks.
 */
function drawSheet(figure, caption, layout, sources, isBack) {
  const { paper, gapMm, cols, cardW, cardH, startX, startY } = layout;
  const { cutBorder, cropMarks, bleed, registrationMarks } = state.pdf;
  const pxPerMm = SHEET_WIDTH_PX / paper.width;
  const [canvas, figcaption] = figure.children;
  canvas.width = SHEET_WIDTH_PX;
  canvas.height = Math.round(paper.height * pxPerMm);
  figcaption.textContent = caption;

  const ctx = canvas.getContext('2d');
  ctx.scale(pxPerMm, pxPerMm);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, paper.width, paper.height);

  if (registrationMarks && !isBack) {
    ctx.fillStyle = '#000000';
    for (const [x, y, w, h] of registrationMarkRects(paper.width, paper.height)) {
      ctx.fillRect(x, y, w, h);
    }
  }

  sources.forEach((source, slotIdx) => {
    const col = isBack ? cols - 1 - (slotIdx % cols) : slotIdx % cols;
    const x = startX + col * (cardW + gapMm);
    const y = startY + Math.floor(slotIdx / cols) * (cardH + gapMm);

    if (isBack) {
      // The PDF puts backs on black, which shows through transparent corners
      ctx.fillStyle = '#000000';
      ctx.fillRect(x, y, cardW, cardH);
    }
    ctx.drawImage(source, x, y, cardW, cardH);
    if (cutBorder > 0) {
      ctx.strokeStyle = CUT_BORDER_COLOR;
      ctx.lineWidth = cutBorder;
      ctx.strokeRect(x + cutBorder / 2, y + cutBorder / 2, cardW - cutBorder, cardH - cutBorder);
    }
    if (cropMarks) {
      ctx.strokeStyle = 'rgb(120, 120, 120)';
      // At least one backing pixel, so the marks stay visible on the large papers
      ctx.lineWidth = Math.max(0.15, 1 / pxPerMm);
      drawCropMarks(ctx, x, y, cardW, cardH, bleed ? 3 : 2.5);
    }
  });
}

/**
 * Draws the sheets in the card images (Lo-Fi or Hi-Fi) chosen when it starts. Until every tile and
 * the back show them, the sheets drawn last stay: each tile drawn asks for a redraw (see
 * refreshPrintPreview), and the one after the last tile draws them all.
 */
async function drawSheets() {
  const id = ++drawId;
  const view = views;
  const assetMode = state.assetMode;
  // A later redraw has started, or the images have been switched since: newer work draws them
  const isStale = () => id !== drawId || assetMode !== state.assetMode;
  const { mode, customImage } = state.back;
  // Whether these sheets are still asked for once the back is there: not left behind by leaving
  // the print preview, picking another back or a later drawing, even before the drawing that
  // replaces them has started
  const asked = () => showing && view === views && !isStale() && state.back.mode === mode;
  let back = mode === 'custom' ? customImage : null;
  if (Object.hasOwn(BACK_FILES, mode)) {
    try {
      back = await getBackImage(mode, assetMode);
    } catch (err) {
      if (!(err instanceof LosslessAssetError)) throw err;
      // The sheets stay as they are. Only sheets still asked for switch to Lo-Fi, which draws
      // them again
      if (asked()) host?.onLosslessError?.(err, assetMode);
      return;
    }
    // The sheets stay as they are until the drawing that replaces them
    if (!asked()) return;
  }
  // While the sheets change to other card images, a tile not drawn yet is waited for too: they
  // change in one go, once every card and the back are there in those images
  const changing = sheetsMode !== null && sheetsMode !== assetMode;
  if (host && !state.deck.every((item) => host.tileShowsMode(item, assetMode, changing))) return;
  sheetsMode = assetMode;

  const layout = computeLayout(state.pdf);
  const perSheet = layout.cols * layout.rows;
  const tiles = state.deck.flatMap((item) => Array(item.qty).fill(item.canvas));
  const fronts = Math.ceil(tiles.length / perSheet);
  const total = back ? 2 * fronts : fronts;

  // Keep the sheets already in the page, so a redraw does not rebuild the list
  while (dom.sheets.children.length > total) dom.sheets.lastChild.remove();
  while (dom.sheets.children.length < total) dom.sheets.append(createSheet());

  for (let i = 0; i < fronts; i++) {
    const slice = tiles.slice(i * perSheet, (i + 1) * perSheet);
    const page = back ? 2 * i + 1 : i + 1;
    drawSheet(
      dom.sheets.children[page - 1],
      t(state.lang, 'printPreviewFront', { page, total }),
      layout,
      slice,
      false
    );
    if (back) {
      drawSheet(
        dom.sheets.children[page],
        t(state.lang, 'printPreviewBack', { page: page + 1, total }),
        layout,
        slice.map(() => back),
        true
      );
    }
  }
}

/**
 * Redraws the sheets on the next animation frame, while the preview is showing.
 */
export function refreshPrintPreview() {
  if (!showing || frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    drawSheets();
  });
}

/**
 * @param {object} appState The app's state: reads deck, pdf, back, lang and assetMode when drawing
 * @param {{ tileShowsMode: (item: object, assetMode: string, changing: boolean) => boolean,
 *   onLosslessError: (err: Error, assetMode: string) => void }} [options] tileShowsMode: whether a
 *   tile can be drawn on a sheet in that mode yet, `changing` while the sheets shown are in the
 *   other mode; onLosslessError: the back's lossless file failed for sheets still asked for
 */
export function initPrintPreview(appState, options = null) {
  state = appState;
  host = options;
  dom.grid = document.getElementById('preview-grid');
  dom.sheets = document.getElementById('print-preview');

  document.getElementById('view-switch').addEventListener('change', (e) => {
    const next = e.target.value === 'print';
    if (next !== showing) views++;
    showing = next;
    dom.grid.hidden = showing;
    dom.sheets.hidden = !showing;
    refreshPrintPreview();
  });
  // Every print setting and the back picker are in the sidebar
  document.querySelector('.sidebar').addEventListener('input', refreshPrintPreview);
}
