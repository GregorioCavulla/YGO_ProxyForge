// The Lo-Fi / Hi-Fi switch in the running app, served from a static subpath (no local server):
// detection, switching the deck, the edit dialog and the print preview, the browser PDF's images,
// and what happens when a lossless file fails. Headless Chrome over CDP; files are never changed:
// the test server hides, fails or delays them. Needs Chrome (set CHROME if it is not found):
//   node --test tests/lossless/js_app_lossless.test.mjs
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';

import { losslessAssetPaths } from '../../js/assets.js';
import { fakeListen, findChrome, startApp, startStatic, settle, assetRequests, sleep } from './_app_harness.mjs';

const SKIP = findChrome() ? false : 'Chrome or Chromium not found (set CHROME)';
const MASTERS = losslessAssetPaths().map((p) => `assets/${p}`);
const L = (p) => `assets/lossless ${p}`;

let app;
let srv;
let page;

// The server, then Chrome. A failed start fails every test here with its own error, at once, and
// leaves nothing running (see startApp); with no Chrome the browser tests are skipped as such
before(async () => {
  if (SKIP) return;
  app = await startApp();
  ({ srv, page } = app);
}, { timeout: 60000 });

after(async () => {
  await app?.close();
});

/** p's outcome within ms: { value }, { error } or { pending: true }. */
const within = (p, ms) =>
  Promise.race([p.then((value) => ({ value }), (error) => ({ error })), sleep(ms).then(() => ({ pending: true }))]);

// The setup itself (LL1-F-009), with stand-in servers that never open a socket: no Chrome needed

for (const code of ['EADDRINUSE', 'EPERM']) {
  test(`setup: a server start that fails with ${code} rejects at once with that error, and no browser starts`, async () => {
    const fake = fakeListen(code);
    let launches = 0;
    let r;
    try {
      r = await within(startApp({ launch: async () => { launches++; return { close: async () => {} }; } }), 2000);
    } finally {
      fake.restore();
    }
    const [s] = fake.made;
    assert.ok(!r.pending, `still waiting after 2 s (error listeners at the bind: ${s.errorListeners})`);
    assert.equal(r.error?.code, code, `the original error: ${r.error}`);
    assert.equal(r.error.syscall, 'listen');
    assert.equal(launches, 0, 'no browser after a failed start');
    assert.equal(s.listenerCount('error'), 0, 'no setup handler left behind');
    assert.equal(s.listenerCount('listening'), 0);
    assert.equal(s.closes, 0, 'nothing listening, nothing to close');
  });
}

test('setup: a server start that succeeds drops its error handler and closes once', async () => {
  const fake = fakeListen('ok');
  let r;
  try {
    r = await within(startStatic(), 2000);
  } finally {
    fake.restore();
  }
  const [s] = fake.made;
  assert.ok(r.value, `started (${r.pending ? 'still waiting' : r.error})`);
  assert.equal(s.errorListeners, 1, 'a start error would have been caught');
  assert.equal(s.listenerCount('error'), 0, 'and the handler is gone once listening');
  assert.equal(r.value.base, 'http://127.0.0.1:9/sub/app/');
  await Promise.all([r.value.close(), r.value.close()]);
  await r.value.close();
  assert.equal(s.closes, 1);
});

test('server: a held GET is answered only on release; a transform serves a changed copy', async () => {
  const s = await startStatic();
  try {
    const rel = 'index.html';
    s.rules.set(rel, { holdGet: true });
    s.rules.set('css/style.css', { transform: (text) => text.replace(/^/, '/* changed */\n') });
    const css = await fetch(s.base + 'css/style.css').then((res) => res.text());
    assert.ok(css.startsWith('/* changed */\n'));
    let answered = false;
    const got = fetch(s.base).then((res) => { answered = true; return res.status; });
    for (let i = 0; i < 50 && s.held(rel) === 0; i++) await sleep(20);
    assert.equal(s.held(rel), 1, 'the GET waits at the gate');
    await sleep(300);
    assert.equal(answered, false, 'and is not answered meanwhile');
    s.release(rel);
    assert.equal(await got, 200);
    assert.equal(s.held(rel), 0);
    assert.equal(await fetch(s.base).then((res) => res.status), 200, 'the gate stays open for that rule');
    s.rules.set(rel, { holdGet: true });
    const late = fetch(s.base).then((res) => res.status);
    for (let i = 0; i < 50 && s.held(rel) === 0; i++) await sleep(20);
    assert.equal(s.held(rel), 1, 'a new rule brings a closed gate');
    await s.close();
    assert.ok(!(await within(late.catch(() => 'closed'), 2000)).pending, 'close does not leave it waiting');
  } finally {
    await s.close();
  }
});

test('setup: a browser that fails to start closes the server once and fails with its own error', async () => {
  let closes = 0;
  const boom = new Error('Chrome did not start (injected)');
  const r = await within(startApp({
    start: async () => ({ close: async () => { closes++; } }),
    launch: async () => { throw boom; },
  }), 2000);
  assert.equal(r.error, boom);
  assert.equal(closes, 1, 'the server that had started is closed');
});

test('setup: a whole start stops the browser and the server once each', async () => {
  const closes = { srv: 0, page: 0 };
  const r = await within(startApp({
    start: async () => ({ close: async () => { closes.srv++; } }),
    launch: async () => ({ close: async () => { closes.page++; } }),
  }), 2000);
  assert.ok(r.value);
  await Promise.all([r.value.close(), r.value.close()]);
  await r.value.close();
  assert.deepEqual(closes, { srv: 1, page: 1 });
});

/**
 * Loads the app with the given server rules and waits for the switch to show (or not). The saved
 * settings are deleted first (a saved Hi-Fi would turn the switch on), unless keepSettings.
 */
async function open(rules = {}, { expectShown = true, keepSettings = false } = {}) {
  srv.rules.clear();
  for (const [rel, rule] of Object.entries(rules)) srv.rules.set(rel, rule);
  if (!keepSettings) {
    await page.eval(`location.origin === ${JSON.stringify(new URL(srv.base).origin)} && localStorage.removeItem('gprx_settings')`);
  }
  srv.log.length = 0;
  await page.goto(srv.base);
  if (expectShown) await page.waitFor('!__h.group().hidden', 20000, 'the switch to show');
}

// Waits until the page's check of the lossless files has ended (no HEAD for a while)
async function checkEnded(quietMs = 1200) {
  let count = -1;
  let since = Date.now();
  for (;;) {
    const now = srv.log.filter((e) => e.method === 'HEAD').length;
    if (now !== count) {
      count = now;
      since = Date.now();
    } else if (Date.now() - since > quietMs) return count;
    await sleep(100);
  }
}

const toggle = () => page.eval('__h.switchEl().click(), __h.switchEl().checked');
const savedCopy = () => page.eval(`JSON.parse(localStorage.getItem('gprx_settings'))`);
const click = (id) => page.eval(`document.getElementById(${JSON.stringify(id)}).click()`);
// Which reset buttons show
const resets = () => page.eval(`({
  saved: !document.getElementById('reset-saved-settings-btn').hidden,
  defaults: !document.getElementById('reset-default-settings-btn').hidden,
})`);
// Nothing said: no status line and no toast (a page with no deck has no status message)
const silent = () => page.eval(`!document.getElementById('status-message').textContent.trim() &&
  !document.getElementById('toast').classList.contains('is-shown')`);

test('PACK-1: a complete pack on a static subpath shows the switch, off, after one HEAD per file', { skip: SKIP }, async () => {
  await open();
  const heads = srv.log.filter((e) => e.method === 'HEAD').map((e) => e.rel);
  assert.equal(heads.length, 299, 'one HEAD request per master');
  assert.deepEqual([...heads].sort(), [...MASTERS].sort(), 'exactly the inventory');
  const masterBodies = srv.log.filter((e) => e.method === 'GET' && e.rel?.startsWith('assets/lossless '));
  assert.equal(masterBodies.length, 0, 'no master is downloaded to check it');
  const sw = await page.eval(`({ checked: __h.switchEl().checked, role: __h.switchEl().getAttribute('role'),
    name: __h.switchEl().getAttribute('aria-label'), type: __h.switchEl().type })`);
  assert.deepEqual(sw, { checked: false, role: 'switch', name: 'Hi-Fi card images', type: 'checkbox' });
  // Right before the theme picker, in the toolbar's end
  const placed = await page.eval(`__h.group().nextElementSibling.getAttribute('for') === 'theme-select' &&
    __h.group().parentElement.classList.contains('toolbar-end')`);
  assert.ok(placed);
  assert.deepEqual(page.errors, []);
});

test('PACK-2: an incomplete or doubtful pack keeps the switch hidden, with no gap or tab stop, and Lo-Fi works', { skip: SKIP }, async () => {
  const attrs = MASTERS.filter((p) => p.startsWith(L('attributes/')));
  const cases = {
    'no pack': Object.fromEntries(MASTERS.map((p) => [p, { hide: true }])),
    'a missing directory': Object.fromEntries(attrs.map((p) => [p, { hide: true }])),
    'a missing nested Link file': { [L('frames/link frames/link-5/Card-link-TL-T-TR-L-R.webp')]: { hide: true } },
    'a missing star PNG': { [L('icons/Level1_Star.png')]: { hide: true } },
    'the missing Original YGO back': { [L('backs/Back_card_yugioh_OG.webp')]: { hide: true } },
    'a wrong file name (the expected one is not there)': { [L('frames/link frames/link-6/Card-link-TL-T-TR-L-R-BL.webp')]: { hide: true } },
    'an HTML fallback page': { [L('frames/Card-spell.webp')]: { html: true } },
    'an empty file': { [L('icons/Quick-Play.webp')]: { empty: true } },
    'a check that times out': { [L('frames/Card-trap.webp')]: { delayHead: 12000 } },
  };
  for (const [name, rules] of Object.entries(cases)) {
    await open(rules, { expectShown: false });
    if (name === 'a check that times out') await sleep(11000);
    const heads = await checkEnded();
    const hidden = await page.eval(`(() => {
      const g = __h.group(), sw = __h.switchEl();
      return { hidden: g.hidden, display: getComputedStyle(g).display, width: g.getBoundingClientRect().width,
        visible: sw.checkVisibility(), shownEver: window.__groupShown.length };
    })()`);
    assert.deepEqual(hidden, { hidden: true, display: 'none', width: 0, visible: false, shownEver: 0 }, name);
    assert.ok(heads <= 299, name);
    if (name === 'no pack') assert.equal(heads, 1, 'a host without the pack is turned away after one request');
  }
  // No gap: the theme picker sits where it does with the group taken out of the page altogether
  const gap = await page.eval(`(() => {
    const sel = document.getElementById('theme-select');
    const before = sel.getBoundingClientRect().left;
    const g = __h.group(), parent = g.parentElement, next = g.nextSibling;
    g.remove();
    const without = sel.getBoundingClientRect().left;
    parent.insertBefore(g, next);
    return before - without;
  })()`);
  assert.equal(gap, 0);
  // Not in the accessibility tree
  const ax = await page.send('Accessibility.getFullAXTree');
  assert.ok(!ax.nodes.some((n) => !n.ignored && n.name?.value === 'Hi-Fi card images'), 'no switch for screen readers');
  // Lo-Fi still works: a card is added and drawn, from the standard files loaded at startup
  page.requests.length = 0;
  await page.eval('__h.addCustom("spell")');
  await settle(page);
  assert.deepEqual(await page.eval('__h.paints()'), [1]);
  assert.ok(assetRequests(page, 'GET').concat(assetRequests(page, 'HEAD')).every((p) => !p.startsWith('assets/lossless ')));
  // The pack complete again: a reload shows the switch
  await open();
});

test('DRAW-1: Lo-Fi → Hi-Fi → Lo-Fi → Hi-Fi on a loaded deck', { skip: SKIP }, async () => {
  await open();
  assert.equal(await page.eval('__h.buildDeck()'), 4);
  await settle(page);
  await page.eval('__h.snap("lofi")');
  const paints0 = await page.eval('__h.paints()');

  page.requests.length = 0;
  assert.equal(await toggle(), true);
  await settle(page);
  await page.eval('__h.snap("hifi")');
  const loaded = assetRequests(page);
  for (const want of [
    L('frames/Card-pendulum-effect.webp'),
    L('frames/Card-spell.webp'),
    L('frames/link frames/link-2/Card-link-BL-BR.webp'),
    // The Link Rating 3 comes from a donor frame, in the same images
    L('frames/link frames/link-3/Card-link-TL-T-TR.webp'),
    L('frames/Card-normal.webp'),
    L('attributes/Dark_cn.webp'),
    L('attributes/Spell_cn.webp'),
    L('icons/Level1_Star.png'),
    L('icons/Quick-Play.webp'),
  ]) {
    assert.ok(loaded.includes(want), `${want} loaded (got ${loaded.join(', ')})`);
  }
  assert.ok(!loaded.some((p) => /^assets\/(frames|attributes|icons)\//.test(p)), 'no standard frame, attribute or icon');
  assert.deepEqual(await page.eval('__h.paints()'), paints0.map((n) => n + 1), 'each tile painted once');
  const changed = await page.eval('__h.cmp("lofi", "hifi")');
  assert.ok(changed.every((d) => d > 1), `every tile changes: ${changed}`);
  // The artwork window is clear in the masters: the photo shows through as in Lo-Fi
  const art = await page.eval('__h.cmp("lofi", "hifi", [250, 330, 560, 640])[3]');
  assert.ok(art < 3, `artwork window of the photo card differs by ${art}`);

  assert.equal(await toggle(), false);
  await settle(page);
  await page.eval('__h.snap("lofi2")');
  assert.deepEqual(await page.eval('__h.cmp("lofi", "lofi2")'), [0, 0, 0, 0], 'Lo-Fi again is pixel for pixel the same');
  assert.equal(await toggle(), true);
  await settle(page);
  await page.eval('__h.snap("hifi2")');
  assert.deepEqual(await page.eval('__h.cmp("hifi", "hifi2")'), [0, 0, 0, 0], 'Hi-Fi again is pixel for pixel the same');

  // The theme leaves the choice alone; Save and a cut file download save it as it is (see the
  // Save Settings tests for the resets)
  await page.eval(`(() => {
    const theme = document.getElementById('theme-select');
    theme.value = theme.options[1].value;
    theme.dispatchEvent(new Event('change', { bubbles: true }));
    for (const id of ['save-settings-btn', 'export-cut-file-btn']) document.getElementById(id).click();
  })()`);
  await settle(page);
  await page.eval('__h.snap("hifi3")');
  assert.equal(await page.eval('__h.switchEl().checked'), true);
  assert.deepEqual(await page.eval('__h.cmp("hifi", "hifi3")'), [0, 0, 0, 0]);
  assert.equal((await savedCopy())['asset-mode-switch'], true, 'saved as a setting, on');
  assert.ok(!(await page.eval(`localStorage.getItem('gprx_settings')`)).includes('lossless'), 'as the switch, not the mode value');

  // A card added in Hi-Fi is drawn from the masters
  page.requests.length = 0;
  await page.eval('__h.addCustom("trap")');
  await settle(page);
  assert.ok(assetRequests(page).includes(L('frames/Card-trap.webp')));
  // The deck is the deck: same tiles, quantities and order
  assert.equal(await page.eval('__h.tiles().length'), 5);
  assert.deepEqual(page.errors, []);
});

test('DRAW-1: quick switches with a slow master: the last choice wins', { skip: SKIP }, async () => {
  await open({ [L('frames/Card-pendulum-effect.webp')]: { delayGet: 2500 } });
  await page.eval('__h.buildDeck()');
  await settle(page);
  await page.eval('__h.snap("lofi")');
  // Hi-Fi, then Lo-Fi again before the slow master arrives
  await page.eval('__h.switchEl().click(); new Promise((r) => setTimeout(r, 150)).then(() => __h.switchEl().click())');
  await sleep(3500);
  await settle(page);
  await page.eval('__h.snap("after")');
  assert.deepEqual(await page.eval('__h.cmp("lofi", "after")'), [0, 0, 0, 0], 'the late Hi-Fi drawing did not paint');
  assert.equal(await page.eval('__h.switchEl().checked'), false);
  // On, off, on: Hi-Fi
  await page.eval('__h.switchEl().click(); __h.switchEl().click(); __h.switchEl().click()');
  await settle(page);
  await page.eval('__h.snap("hifi")');
  await toggle();
  await settle(page);
  await toggle();
  await settle(page);
  await page.eval('__h.snap("hifi2")');
  assert.deepEqual(await page.eval('__h.cmp("hifi", "hifi2")'), [0, 0, 0, 0]);
  assert.ok((await page.eval('__h.cmp("lofi", "hifi")')).every((d) => d > 1));
  assert.deepEqual(page.errors, []);
});

// The print preview while masters arrive (LL1-F-010). The masters wait at manual gates, so each
// step is seen to happen, never assumed from time; the final sheets are checked slot by slot
// against the tiles and the back (H.sheetCheck), so the sheets drawn last, or a changed sheet with
// one blank, stale or wrong slot, cannot pass as ready.
const LINK = L('frames/link frames/link-2/Card-link-BL-BR.webp');
// The Original YGO back by its path under assets/ (standard and master), and the master as served
const OG = 'backs/Back_card_yugioh_OG.webp';
const OG_MASTER = 'lossless backs/Back_card_yugioh_OG.webp';
const BACK = L('backs/Back_card_yugioh_OG.webp');

/** Waits for fn() (in Node) with a deadline. */
async function until(fn, what, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/**
 * Waits, with a deadline, until every tile has painted since `since` (paints per tile) and shows
 * the given images: Hi-Fi differs from the Lo-Fi snapshot "lofi", Lo-Fi is it pixel for pixel
 * (tiles added after the snapshot only need to have painted).
 */
async function tilesShow(mode, since, ms = 20000) {
  await page.waitFor(`(() => {
    const p = __h.paints(), since = ${JSON.stringify(since)};
    return __h.tiles().every((c, i) => p[i] > (since[i] ?? 0) && c.width === 813 &&
      (!__h.snaps.lofi[i] || __h.diff(__h.pixels(c), __h.snaps.lofi[i]) ${mode === 'hifi' ? '> 1' : '=== 0'}));
  })()`, ms, `every tile drawn in ${mode}`);
}

/**
 * Waits, with a deadline, until every slot of the sheets shows its tile (as it is now) and every
 * back slot, mirrored, the back image at `back` (a path under assets/). Returns the check.
 */
async function sheetsShow(back, what, ms = 20000) {
  const expr = `__h.sheetCheck(__h.tiles(), await __h.cachedAsset(${JSON.stringify(back)}))`;
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await page.eval(`(async () => ${expr})()`);
    if (last.ok) return last;
    await sleep(150);
  }
  const bad = last.slots.filter((x) => x.diff > 0.5).map((x) => `${x.sheet}/${x.slot} ${x.kind} ${x.diff}`);
  assert.fail(`${what}: no match slot for slot in ${ms} ms (${last.count} of ${last.expectedCount} sheets, size ok ${last.size}; off: ${bad.join(', ')})`);
}

/**
 * The deck in print view with the Original YGO back, the Link's master and the back's master held
 * at their gates, then Hi-Fi: the last whole sheets stay while either is held, in either release
 * order, and the final sheets are the Hi-Fi tiles and the master back, slot by slot.
 */
async function delayedSheets(order, extra = {}) {
  await open({ [LINK]: { holdGet: true }, [BACK]: { holdGet: true }, ...extra });
  await page.eval('__h.buildDeck()');
  await settle(page);
  await page.eval('__h.snap("lofi")');
  await page.eval('__h.setBack("og"); __h.setView("print")');
  await tilesShow('lofi', []);
  await sheetsShow(OG, 'Lo-Fi sheets');
  const sheets0 = await page.eval('__h.snap("s0", "sheets")');
  assert.equal(sheets0.length, 2, 'one front sheet and its back');
  const paints0 = await page.eval('__h.paints()');
  page.requests.length = 0;
  await toggle();
  // Seen, not assumed: both masters wait at their gates, and the other three fronts are drawn
  await until(() => srv.held(LINK) === 1 && srv.held(BACK) === 1, 'the Link and back masters at their gates');
  await page.waitFor(`[0, 1, 3].every((i) => __h.paints()[i] > ${JSON.stringify(paints0)}[i])`, 20000, 'the other fronts drawn in Hi-Fi');
  await settle(page, { which: 'sheets' });
  assert.deepEqual(await page.eval('__h.hashes("sheets")'), sheets0, 'the last whole sheets stay');

  const [first, second] = order === 'front first' ? [LINK, BACK] : [BACK, LINK];
  srv.release(first);
  if (first === LINK) await page.waitFor(`__h.paints()[2] > ${paints0[2]}`, 20000, 'the Link drawn in Hi-Fi');
  else await until(() => srv.log.some((e) => e.method === 'GET' && e.rel === BACK && e.status === 200), 'the back master sent');
  await settle(page, { which: 'sheets' });
  assert.deepEqual(await page.eval('__h.hashes("sheets")'), sheets0,
    `the last whole sheets stay while ${second === LINK ? 'the Link' : 'the back'} is held`);
  // The app asked for both masters itself (the checks below load the back again)
  const asked = assetRequests(page);
  assert.ok(asked.includes(BACK) && asked.includes(LINK), asked.join(', '));

  srv.release(second);
  await tilesShow('hifi', paints0);
  const final = await sheetsShow(OG_MASTER, 'Hi-Fi sheets');
  assert.deepEqual(final.slots.filter((x) => x.kind !== 'empty').map((x) => [x.sheet, x.kind]),
    [[0, 'front'], [0, 'front'], [0, 'front'], [0, 'front'], [1, 'back'], [1, 'back'], [1, 'back'], [1, 'back']]);
  const sheets1 = await page.eval('__h.hashes("sheets")');
  assert.notEqual(sheets1[0], sheets0[0], 'the fronts are drawn again');
  assert.notEqual(sheets1[1], sheets0[1], 'the Original YGO back is drawn from its master');
  return { sheets0, sheets1 };
}

// Lo-Fi again: the tiles are the Lo-Fi snapshot and the sheets the standard back, slot by slot
async function backToLofi(sheets0) {
  const paints = await page.eval('__h.paints()');
  await toggle();
  await tilesShow('lofi', paints);
  await sheetsShow(OG, 'Lo-Fi sheets again');
  if (sheets0) assert.deepEqual(await page.eval('__h.hashes("sheets")'), sheets0, 'Lo-Fi sheets as before');
}

test('Print preview keeps its last sheets until every card and the back are ready (front first)', { skip: SKIP }, async () => {
  const TRAP = L('frames/Card-trap.webp');
  const { sheets0 } = await delayedSheets('front first', { [TRAP]: { holdGet: true } });

  // The check itself: the sheets drawn last, and a changed sheet with one wrong slot, fail it
  const doctored = await page.eval(`(async () => {
    const fronts = __h.tiles(), back = await __h.cachedAsset(${JSON.stringify(OG_MASTER)});
    const lofiBack = await __h.cachedAsset(${JSON.stringify(OG)});
    const blank = document.createElement('canvas');
    const swap = (k, src) => fronts.map((f, i) => (i === k ? src : f));
    const sheets = {
      'a faithful copy': await __h.expectedSheets(fronts, back),
      'the sheets drawn last': __h.snaps.s0,
      'a blank front': await __h.expectedSheets(swap(1, blank), back),
      'a stale front (another card)': await __h.expectedSheets(swap(1, fronts[0]), back),
      'a Lo-Fi front': await __h.expectedSheets(swap(2, __h.canvasOf(__h.snaps.lofi[2])), back),
      'a Lo-Fi back': await __h.expectedSheets(fronts, fronts.map((_, i) => (i === 0 ? lofiBack : back))),
      'backs not mirrored': await __h.expectedSheets(fronts, back, { mirror: false }),
      'no back sheet': (await __h.expectedSheets(fronts, back)).slice(0, 1),
    };
    const out = {};
    for (const [name, actual] of Object.entries(sheets)) {
      const r = await __h.sheetCheck(fronts, back, { actual });
      out[name] = { ok: r.ok, off: r.slots.filter((x) => x.diff > 0.5).map((x) => [x.sheet, x.slot, x.kind]) };
    }
    return out;
  })()`);
  assert.deepEqual(doctored['a faithful copy'], { ok: true, off: [] });
  for (const [name, r] of Object.entries(doctored)) if (name !== 'a faithful copy') assert.equal(r.ok, false, `${name} passes the check`);
  assert.deepEqual(doctored['a blank front'].off, [[0, 1, 'front']]);
  assert.deepEqual(doctored['a stale front (another card)'].off, [[0, 1, 'front']]);
  assert.deepEqual(doctored['a Lo-Fi front'].off, [[0, 2, 'front']]);
  assert.deepEqual(doctored['a Lo-Fi back'].off, [[1, 0, 'back']]);
  assert.deepEqual(doctored['backs not mirrored'].off, [[1, 3, 'back'], [1, 5, 'empty']]);
  assert.ok(doctored['the sheets drawn last'].off.length >= 8, JSON.stringify(doctored['the sheets drawn last']));

  // A card added in Hi-Fi whose master is held: once it arrives, five fronts and five backs
  await page.eval('__h.addCustom("trap")');
  await until(() => srv.held(TRAP) === 1, 'the new card\'s master at its gate');
  srv.release(TRAP);
  // Every tile painted (the four already in Hi-Fi), the new one from its master
  await tilesShow('hifi', []);
  assert.ok(srv.log.some((e) => e.method === 'GET' && e.rel === TRAP && e.status === 200));
  const five = await sheetsShow(OG_MASTER, 'Hi-Fi sheets with the added card');
  assert.equal(five.slots.filter((x) => x.kind === 'front').length, 5);
  assert.equal(five.slots.filter((x) => x.kind === 'back').length, 5);

  await backToLofi(null);
  assert.notDeepEqual(await page.eval('__h.hashes("sheets")'), sheets0, 'the added card is on the sheets');

  // A back with no master: the fronts are still drawn again when the back does not change
  await page.eval('__h.setBack("tcg")');
  await sheetsShow('backs/Back_card_yugioh_TCG.webp', 'Lo-Fi sheets, TCG back');
  const t0 = await page.eval('__h.hashes("sheets")');
  const before = await page.eval('__h.paints()');
  await toggle();
  await tilesShow('hifi', before);
  await sheetsShow('backs/Back_card_yugioh_TCG.webp', 'Hi-Fi sheets, TCG back');
  const t1 = await page.eval('__h.hashes("sheets")');
  assert.notEqual(t1[0], t0[0], 'fronts drawn in Hi-Fi');
  assert.equal(t1[1], t0[1], 'the shared back is the same file in both');
  assert.deepEqual(page.errors, []);
});

test('Print preview keeps its last sheets until every card and the back are ready (back first)', { skip: SKIP }, async () => {
  const { sheets0 } = await delayedSheets('back first');
  await backToLofi(sheets0);
  assert.deepEqual(page.errors, []);
});

test('Edit dialog: pickers and preview use the chosen images; a switch keeps the form, the picks and the focus', { skip: SKIP }, async () => {
  await open();
  await page.eval('__h.buildDeck()');
  await settle(page);
  await toggle();
  await settle(page);
  // The Spell's dialog: its icons come from the masters
  await page.eval(`document.querySelectorAll('#preview-grid .btn-edit-text')[1].click()`);
  await page.waitFor(`document.getElementById('card-edit-modal').open`);
  await sleep(500);
  const icons = await page.eval(`[...document.querySelectorAll('#card-edit-icon img')].map((i) => decodeURI(i.getAttribute('src')))`);
  assert.ok(icons.length > 0 && icons.every((s) => s.includes('/lossless icons/')), icons.join(', '));
  // Unsaved changes, a picked icon and the focus in the name box
  await page.eval(`(() => {
    __h.pickChip('card-edit-icon', 'continuous');
    const name = document.getElementById('card-edit-name');
    __h.setValue(name, 'Not saved yet', ['input']);
    name.focus();
    name.setSelectionRange(2, 5);
  })()`);
  await sleep(800);
  const previewBefore = await page.eval(`__h.hash(__h.pixels(document.getElementById('card-edit-preview-canvas')))`);
  // The switch changes under the open dialog (as when a failure switches to Lo-Fi)
  await page.eval('__h.switchEl().click()');
  await sleep(1200);
  const after = await page.eval(`(() => {
    const name = document.getElementById('card-edit-name');
    return {
      icons: [...document.querySelectorAll('#card-edit-icon img')].map((i) => decodeURI(i.getAttribute('src'))),
      name: name.value,
      focused: document.activeElement === name,
      selection: [name.selectionStart, name.selectionEnd],
      picked: document.querySelector('#card-edit-icon input:checked')?.value,
    };
  })()`);
  assert.ok(after.icons.every((s) => s.includes('/icons/') && !s.includes('lossless')), after.icons.join(', '));
  assert.equal(after.name, 'Not saved yet');
  assert.equal(after.focused, true);
  assert.deepEqual(after.selection, [2, 5]);
  assert.equal(after.picked, 'continuous');
  const previewAfter = await page.eval(`__h.hash(__h.pixels(document.getElementById('card-edit-preview-canvas')))`);
  assert.notEqual(previewAfter, previewBefore, 'the preview is drawn in Lo-Fi');
  // Cancel changes nothing
  await page.eval(`document.getElementById('card-edit-cancel-btn').click()`);
  await settle(page);
  await page.eval('__h.snap("closed")');
  // A monster's attributes in Hi-Fi
  await toggle();
  await settle(page);
  await page.eval(`document.querySelectorAll('#preview-grid .btn-edit-text')[0].click()`);
  await page.waitFor(`document.getElementById('card-edit-modal').open`);
  await sleep(500);
  const attrs = await page.eval(`[...document.querySelectorAll('#card-edit-attribute img')].map((i) => decodeURI(i.getAttribute('src')))`);
  assert.ok(attrs.length >= 6 && attrs.every((s) => s.includes('/lossless attributes/')), attrs.join(', '));
  await page.eval(`document.getElementById('card-edit-cancel-btn').click()`);
  assert.deepEqual(page.errors, []);
});

test('A master that fails while viewing: one switch to Lo-Fi, said on the status line, no retry', { skip: SKIP }, async () => {
  // Found by the check, gone when the cards ask for it
  await open({ [L('frames/Card-spell.webp')]: { failGet: true } });
  await page.eval('__h.buildDeck()');
  await settle(page);
  await page.eval('__h.snap("lofi")');
  const paints0 = await page.eval('__h.paints()');
  await toggle();
  await settle(page);
  const st = await page.eval(`({ status: __h.status(), hidden: __h.group().hidden, checked: __h.switchEl().checked })`);
  assert.deepEqual(st, {
    status: { text: 'The lossless files are unavailable. Switched to Lo-Fi.', cls: 'status-message status-warn' },
    hidden: true,
    checked: false,
  });
  await page.eval('__h.snap("after")');
  assert.deepEqual(await page.eval('__h.cmp("lofi", "after")'), [0, 0, 0, 0], 'back to the Lo-Fi pictures');
  const paints1 = await page.eval('__h.paints()');
  // The Spell never painted in Hi-Fi, then once in Lo-Fi; the others at most once each way
  assert.equal(paints1[1] - paints0[1], 1);
  for (const [i, n] of paints1.entries()) assert.ok(n - paints0[i] <= 2, `tile ${i}: ${n - paints0[i]} paints`);
  await sleep(2500);
  assert.deepEqual(await page.eval('__h.paints()'), paints1, 'no retry loop');
  const tries = srv.log.filter((e) => e.method === 'GET' && e.rel === L('frames/Card-spell.webp')).length;
  assert.equal(tries, 1);
  assert.equal(await page.eval('__h.tiles().length'), 4, 'the deck is kept');
});

test('A picker image that fails in the edit dialog switches to Lo-Fi too', { skip: SKIP }, async () => {
  // No card uses the Field icon: only the Spell dialog's picker asks for it
  await open({ [L('icons/Field.webp')]: { failGet: true } });
  await page.eval('__h.buildDeck()');
  await settle(page);
  await toggle();
  await settle(page);
  await page.eval(`document.querySelectorAll('#preview-grid .btn-edit-text')[1].click()`);
  await page.waitFor(`document.getElementById('card-edit-modal').open`);
  await page.waitFor('__h.group().hidden', 10000, 'the switch to go');
  await sleep(800);
  const st = await page.eval(`({
    status: __h.status().text,
    icons: [...document.querySelectorAll('#card-edit-icon img')].map((i) => decodeURI(i.getAttribute('src'))),
    open: document.getElementById('card-edit-modal').open,
  })`);
  assert.equal(st.status, 'The lossless files are unavailable. Switched to Lo-Fi.');
  assert.ok(st.icons.every((s) => !s.includes('lossless')), st.icons.join(', '));
  assert.equal(st.open, true, 'the dialog stays open');
  await page.eval(`document.getElementById('card-edit-cancel-btn').click()`);
});

test('PDF-1 (browser): every page in the images of the click; tiles reused only when they match', { skip: SKIP }, async () => {
  await open({ [L('backs/Back_card_yugioh_OG.webp')]: { delayGet: 2500 } });
  await page.eval('__h.buildDeck()');
  // A fifth card whose text does not fit, so Export PDF stops to ask about it
  await page.eval(`__h.addCustom('effect', async () =>
    __h.setValue(document.getElementById('card-edit-desc'), 'This effect text is far too long to fit. '.repeat(40), ['input']))`);
  await settle(page);
  await page.eval('__h.snap("lofi"); __h.setBack("og")');
  const lofiTiles = await page.eval('Promise.all(__h.snaps.lofi.map(__h.hash))');

  // Lo-Fi: every front is its tile, the back the standard Original YGO
  page.requests.length = 0;
  let st = await page.eval(`(async () => {
    const done = __h.exportPdf();
    for (let i = 0; i < 100 && !document.getElementById('text-fit-modal').open; i++) await new Promise((r) => setTimeout(r, 50));
    document.getElementById('text-fit-cancel-btn').click();
    return done;
  })()`);
  assert.equal(st.cls, 'status-message status-info', `the fit question is asked; Cancel makes no PDF (${st.text})`);
  await page.eval(`localStorage.removeItem('gprx_settings')`);
  st = await page.eval(`(async () => {
    const done = __h.exportPdf();
    for (let i = 0; i < 100 && !document.getElementById('text-fit-modal').open; i++) await new Promise((r) => setTimeout(r, 50));
    document.getElementById('text-fit-accept-btn').click();
    return done;
  })()`);
  assert.equal(st.cls, 'status-message status-success', st.text);
  assert.ok(await page.eval(`localStorage.getItem('gprx_settings') !== null`), 'settings saved with the PDF');
  const lofi = await page.eval('__h.pdfRecord()');
  assert.ok(lofi.saved);
  assert.ok(assetRequests(page).includes('assets/backs/Back_card_yugioh_OG.webp'));
  assert.ok(!assetRequests(page).some((p) => p.startsWith('assets/lossless ')));
  assert.deepEqual(lofi.pages[0].slice(0, 4).map((im) => im.hash), lofiTiles.slice(0, 4), 'fronts are the Lo-Fi tiles');
  // The approval was kept with the card: no question next time
  await settle(page);
  await page.eval('__h.snap("lofi")');
  const lofiTiles2 = await page.eval('Promise.all(__h.snaps.lofi.map(__h.hash))');

  // Hi-Fi at the click. While the PDF waits for the answer about the text, the switch goes back to
  // Lo-Fi and the tiles show it: the PDF keeps Hi-Fi for every card (drawn on its own now) and the
  // back, which arrives late. Switching images is not a change to the cards: the approval given is
  // kept as usual
  await toggle();
  await settle(page);
  await page.eval('__h.snap("hifi")');
  const hifiTiles = await page.eval('Promise.all(__h.snaps.hifi.map(__h.hash))');
  // Ask again about the fifth card: its approval is dropped by editing its text a little
  await page.eval(`(async () => {
    document.querySelectorAll('#preview-grid .btn-edit-text')[4].click();
    for (let i = 0; i < 100 && !document.getElementById('card-edit-modal').open; i++) await new Promise((r) => setTimeout(r, 50));
    const desc = document.getElementById('card-edit-desc');
    __h.setValue(desc, desc.value + ' More.', ['input']);
    document.getElementById('card-edit-save-btn').click();
  })()`);
  await settle(page);
  await page.eval('__h.snap("hifi")');
  const hifiTiles2 = await page.eval('Promise.all(__h.snaps.hifi.map(__h.hash))');
  assert.deepEqual(hifiTiles2.slice(0, 4), hifiTiles.slice(0, 4));
  page.requests.length = 0;
  const offscreen0 = await page.eval('window.__offscreenPaints || 0');
  st = await page.eval(`(async () => {
    const done = __h.exportPdf();
    for (let i = 0; i < 100 && !document.getElementById('text-fit-modal').open; i++) await new Promise((r) => setTimeout(r, 50));
    __h.switchEl().click();
    await new Promise((r) => setTimeout(r, 1500));
    window.__tilesDuring = await __h.hashes();
    document.getElementById('text-fit-accept-btn').click();
    return done;
  })()`);
  assert.equal(st.cls, 'status-message status-success', st.text);
  assert.deepEqual((await page.eval('window.__tilesDuring')).slice(0, 4), lofiTiles2.slice(0, 4), 'the tiles showed Lo-Fi meanwhile');
  const hifi = await page.eval('__h.pdfRecord()');
  assert.deepEqual(hifi.pages[0].slice(0, 4).map((im) => im.hash), hifiTiles2.slice(0, 4), 'fronts are Hi-Fi');
  const fifth = await page.eval(`(async () => {
    const px = await __h.pdfImage(0, 4);
    return { hifi: __h.diff(px, __h.snaps.hifi[4]), lofi: __h.diff(px, __h.snaps.lofi[4]) };
  })()`);
  assert.ok(fifth.hifi < fifth.lofi, `the fifth card is Hi-Fi too (${JSON.stringify(fifth)})`);
  // The PDF's own drawings: each card, plus one for the back (an image is copied to a card-sized canvas)
  const rendered = (await page.eval('window.__offscreenPaints || 0')) - offscreen0;
  assert.equal(rendered, 5 + 1, 'the PDF drew all five cards itself');
  const req = assetRequests(page);
  assert.ok(req.includes(L('backs/Back_card_yugioh_OG.webp')), req.join(', '));
  assert.ok(!req.includes('assets/backs/Back_card_yugioh_OG.webp'), 'no standard back in this PDF');
  assert.notEqual(hifi.pages[1][0].hash, lofi.pages[1][0].hash, 'the back is the master');
  // Same pages, places and sizes
  const places = (r) => r.pages.map((p) => p.map(({ type, x, y, w, h }) => [type, x, y, w, h]));
  assert.deepEqual(places(hifi), places(lofi));
  await settle(page);
  assert.equal(await page.eval('__h.switchEl().checked'), false);

  // Hi-Fi again, with tiles reused, a shared back and a custom back
  await toggle();
  await settle(page);
  await page.eval('__h.snap("hifi")');
  const hifiTiles3 = await page.eval('Promise.all(__h.snaps.hifi.map(__h.hash))');
  page.requests.length = 0;
  await page.eval('__h.setBack("tcg")');
  const offscreen1 = await page.eval('window.__offscreenPaints || 0');
  st = await page.eval('__h.exportPdf()');
  assert.equal(st.cls, 'status-message status-success', `no question: the approval was kept (${st.text})`);
  const tcg = await page.eval('__h.pdfRecord()');
  assert.deepEqual(tcg.pages[0].map((im) => im.hash), hifiTiles3);
  assert.equal(await page.eval('window.__offscreenPaints || 0'), offscreen1 + 1, 'every front is its tile (only the back is copied)');
  assert.ok(assetRequests(page).includes('assets/backs/Back_card_yugioh_TCG.webp'));
  await page.eval(`(async () => {
    const input = document.getElementById('back-file-input');
    const dt = new DataTransfer();
    dt.items.add(await __h.photo());
    __h.setBack('custom');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 500));
  })()`);
  st = await page.eval('__h.exportPdf()');
  const custom = await page.eval('__h.pdfRecord()');
  assert.equal(custom.pages.length, 2);
  assert.deepEqual(custom.pages[0].map((im) => im.hash), hifiTiles3);
  assert.deepEqual(page.errors, []);
});

test('PDF-2 (browser): a master that fails stops the PDF, switches to Lo-Fi and a retry works', { skip: SKIP }, async () => {
  await open({ [L('backs/Back_card_yugioh_OG.webp')]: { failGet: true } });
  await page.eval('__h.buildDeck()');
  await settle(page);
  await page.eval('__h.snap("lofi"); __h.setBack("og")');
  await toggle();
  await settle(page);
  const settings = await page.eval(`localStorage.getItem('gprx_settings')`);
  const paints0 = await page.eval('__h.paints()');
  const pdfs0 = await page.eval('window.__pdfs.length');
  let st = await page.eval('__h.exportPdf()');
  assert.deepEqual(st, {
    text: 'PDF not made. The lossless files are unavailable. Switched to Lo-Fi. Try exporting again.',
    cls: 'status-message status-error',
  });
  assert.equal(await page.eval('window.__pdfs.slice(' + pdfs0 + ').filter((r) => r.saved).length'), 0, 'nothing saved');
  assert.deepEqual(await page.eval(`({ hidden: __h.group().hidden, checked: __h.switchEl().checked })`), { hidden: true, checked: false });
  assert.equal(await page.eval(`localStorage.getItem('gprx_settings')`), settings, 'saved settings untouched');
  await settle(page);
  assert.deepEqual(await page.eval('__h.paints()'), paints0.map((n) => n + 1), 'one Lo-Fi redraw');
  await page.eval('__h.snap("after")');
  assert.deepEqual(await page.eval('__h.cmp("lofi", "after")'), [0, 0, 0, 0]);
  // Again: Lo-Fi, made
  page.requests.length = 0;
  st = await page.eval('__h.exportPdf()');
  assert.equal(st.cls, 'status-message status-success', st.text);
  const rec = await page.eval('__h.pdfRecord()');
  assert.ok(rec.saved);
  assert.deepEqual(rec.pages[0].map((im) => im.hash), await page.eval('Promise.all(__h.snaps.lofi.map(__h.hash))'));
  assert.ok(assetRequests(page).includes('assets/backs/Back_card_yugioh_OG.webp'));
});

// The switch's help and Escape (LL1-F-011). Each path starts from help seen visible, then requires
// it hidden as rendered (computed display and visibility, not just the class) while the pointer or
// the focus is still there, the switch unchanged, and the help visible again after leaving and
// coming back.
const helpState = `(() => {
  const help = document.getElementById('asset-mode-help');
  return { dismissed: __h.group().classList.contains('help-dismissed'), display: getComputedStyle(help).display,
    visible: help.checkVisibility(), checked: __h.switchEl().checked, hover: __h.group().matches(':hover'),
    focused: document.activeElement === __h.switchEl() };
})()`;
const helpShown = (what) => page.waitFor(`(${helpState}).visible`, 3000, what);

async function pressKey(k) {
  for (const type of ['keyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: k === 'Escape' ? 27 : 9 });
  }
}

// Hidden as rendered, within a short deadline; the state seen last otherwise
async function helpHidden(what) {
  const end = Date.now() + 2000;
  let st;
  do {
    st = await page.eval(helpState);
    if (!st.visible && st.display === 'none') return st;
    await sleep(50);
  } while (Date.now() < end);
  assert.fail(`${what}: the help is still shown after Escape (${JSON.stringify(st)})`);
}

async function helpByPointer() {
  // In view first: in a narrow window the toolbar can be below the fold
  const box = await page.eval(`(() => { __h.group().scrollIntoView({ block: 'center' });
    const r = __h.group().getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await helpShown('hover shows the help');
  await pressKey('Escape');
  const st = await helpHidden('pointer');
  assert.equal(st.dismissed, true);
  assert.equal(st.hover, true, 'the pointer is still on the switch');
  assert.equal(st.checked, false, 'not switched');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  await page.waitFor(`!(${helpState}).dismissed`, 3000, 'pointer left: it can show again');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await helpShown('pointer back: the help shows again');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  assert.equal((await page.eval(helpState)).checked, false);
}

async function helpByKeyboard() {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  await page.eval(`__h.switchEl().focus({ focusVisible: true })`);
  await helpShown('keyboard focus shows the help');
  await pressKey('Escape');
  const st = await helpHidden('keyboard');
  assert.equal(st.dismissed, true);
  assert.equal(st.focused, true, 'the focus is still on the switch');
  assert.equal(st.checked, false, 'not switched');
  await page.eval(`document.getElementById('theme-select').focus()`);
  await page.waitFor(`!(${helpState}).dismissed`, 3000, 'focus left: it can show again');
  await page.eval(`__h.switchEl().focus({ focusVisible: true })`);
  await helpShown('focus back: the help shows again');
  assert.equal((await page.eval(helpState)).checked, false);
  await page.eval(`document.getElementById('theme-select').focus()`);
}

test('Escape hides the help without switching; it shows again once the pointer or focus leaves', { skip: SKIP }, async () => {
  await open();
  await helpByPointer();
  await helpByKeyboard();
  assert.deepEqual(page.errors, []);
});

test('The Escape test fails on each path when only the help-dismissed rule is missing', { skip: SKIP }, async () => {
  // A changed copy of the stylesheet, served from memory: only the rule that hides dismissed help
  const rule = /#asset-mode-group\.help-dismissed \.asset-mode-help\s*\{[^}]*\}/g;
  let removed = 0;
  await open({ 'css/style.css': { transform: (css) => { removed = css.match(rule)?.length ?? 0; return css.replace(rule, ''); } } });
  assert.equal(removed, 1, 'exactly one rule taken out');
  assert.equal(await page.eval(`[...document.styleSheets].some((s) => [...s.cssRules].some((r) => r.cssText.includes('help-dismissed')))`), false,
    'the page has no help-dismissed rule');
  for (const [path, run] of [['pointer', helpByPointer], ['keyboard', helpByKeyboard]]) {
    await assert.rejects(run(), (err) => err instanceof assert.AssertionError && err.message.startsWith(`${path}: the help is still shown`),
      `the ${path} path notices the help still shown`);
    // Leave that path's state behind for the next: no dismissal, no hover, no focus on the switch
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await page.eval(`document.getElementById('theme-select').focus()`);
  }
  // The full stylesheet again for the tests after this one
  await open();
});

// Save Settings remembers Hi-Fi (chunk 3C): the switch is one more saved setting

test('Save Settings with Hi-Fi on: a reload with the pack starts in Lo-Fi, then turns Hi-Fi on with one redraw', { skip: SKIP }, async () => {
  await open();
  assert.equal(await toggle(), true);
  await click('save-settings-btn');
  assert.equal((await savedCopy())['asset-mode-switch'], true);
  assert.deepEqual(await resets(), { saved: false, defaults: true });

  // The check of the pack is slowed down, so a card is drawn before it ends
  await open({ [MASTERS[0]]: { delayHead: 6000 } }, { expectShown: false, keepSettings: true });
  page.requests.length = 0;
  await page.eval('__h.addCustom("spell")');
  await settle(page);
  await page.eval('__h.snap("lofi")');
  const before = await page.eval(`({ hidden: __h.group().hidden, checked: __h.switchEl().checked, paints: __h.paints() })`);
  assert.deepEqual(before, { hidden: true, checked: false, paints: [1] }, 'drawn in Lo-Fi at once, the switch still hidden');
  assert.ok(!assetRequests(page).some((p) => p.startsWith('assets/lossless ')), 'no master before the pack is found');
  assert.deepEqual(await resets(), { saved: false, defaults: true }, 'the hidden switch shows no reset');

  await page.waitFor('!__h.group().hidden', 20000, 'the switch to show');
  await settle(page);
  await page.eval('__h.snap("hifi")');
  const after = await page.eval(`({ checked: __h.switchEl().checked, paints: __h.paints(), shown: window.__groupShown.length })`);
  assert.deepEqual(after, { checked: true, paints: [2], shown: 1 }, 'turned on, one redraw');
  assert.ok(assetRequests(page).includes(L('frames/Card-spell.webp')));
  assert.ok((await page.eval('__h.cmp("lofi", "hifi")')).every((d) => d > 1), 'the tile is Hi-Fi now');
  assert.deepEqual(await resets(), { saved: false, defaults: true });
  assert.equal(await page.eval(`document.getElementById('status-message').textContent.trim()`), '', 'nothing said');
  assert.deepEqual(page.errors, []);
});

test('A saved Hi-Fi with no pack: Lo-Fi, hidden and silent; another Save keeps it for when the pack is back', { skip: SKIP }, async () => {
  await open();
  await toggle();
  await click('save-settings-btn');

  await open(Object.fromEntries(MASTERS.map((p) => [p, { hide: true }])), { expectShown: false, keepSettings: true });
  await checkEnded();
  await page.eval('__h.addCustom("spell")');
  await settle(page);
  const st = await page.eval(`({ hidden: __h.group().hidden, checked: __h.switchEl().checked, shown: window.__groupShown.length })`);
  assert.deepEqual(st, { hidden: true, checked: false, shown: 0 });
  assert.ok(!assetRequests(page).some((p) => p.startsWith('assets/lossless ')), 'Lo-Fi only');
  assert.ok(await silent(), 'nothing said');
  assert.deepEqual(await resets(), { saved: false, defaults: true });

  // Another setting changed and saved: the remembered Hi-Fi stays
  await page.eval(`document.getElementById('show-normal-toggle').click()`);
  assert.deepEqual(await resets(), { saved: true, defaults: true });
  const normal = await page.eval(`document.getElementById('show-normal-toggle').checked`);
  await click('save-settings-btn');
  const saved = await savedCopy();
  assert.equal(saved['asset-mode-switch'], true, 'still remembered');
  assert.equal(saved['show-normal-toggle'], normal);
  assert.deepEqual(await resets(), { saved: false, defaults: true });
  // Reset to saved after another change: the hidden switch is left alone
  await page.eval(`document.getElementById('show-normal-toggle').click()`);
  await click('reset-saved-settings-btn');
  assert.equal((await savedCopy())['asset-mode-switch'], true);
  assert.equal(await page.eval('__h.switchEl().checked'), false);

  // The pack back: on again
  await open({}, { keepSettings: true });
  await page.waitFor('__h.switchEl().checked', 10000, 'Hi-Fi on');
  assert.deepEqual(page.errors, []);
});

test('Reset to saved and Reset to defaults switch the cards live; the reset buttons follow the switch', { skip: SKIP }, async () => {
  await open();
  await page.eval('__h.addCustom("spell")');
  await settle(page);
  await page.eval('__h.snap("lofi")');
  assert.deepEqual(await resets(), { saved: false, defaults: false });

  await toggle();
  await settle(page);
  await page.eval('__h.snap("hifi")');
  assert.deepEqual(await resets(), { saved: false, defaults: true }, 'Hi-Fi differs from the defaults');
  await click('save-settings-btn');
  assert.deepEqual(await resets(), { saved: false, defaults: true });

  await toggle();
  await settle(page);
  assert.deepEqual(await resets(), { saved: true, defaults: true }, 'Lo-Fi differs from the saved Hi-Fi');
  await click('reset-saved-settings-btn');
  await settle(page);
  await page.eval('__h.snap("saved")');
  assert.equal(await page.eval('__h.switchEl().checked'), true);
  assert.deepEqual(await page.eval('__h.cmp("hifi", "saved")'), [0], 'Hi-Fi again, live');
  assert.deepEqual(await resets(), { saved: false, defaults: true });

  const paints = await page.eval('__h.paints()');
  await click('reset-default-settings-btn');
  await settle(page);
  await page.eval('__h.snap("defaults")');
  assert.equal(await page.eval('__h.switchEl().checked'), false);
  assert.deepEqual(await page.eval('__h.cmp("lofi", "defaults")'), [0], 'Lo-Fi, live');
  assert.deepEqual(await page.eval('__h.paints()'), paints.map((n) => n + 1), 'one redraw');
  assert.equal(await savedCopy(), null);
  assert.deepEqual(await resets(), { saved: false, defaults: false });
  assert.deepEqual(page.errors, []);
});

test('A PDF or a cut file saves the switch as it was at the click', { skip: SKIP }, async () => {
  await open();
  await page.eval('__h.addCustom("spell")');
  await settle(page);
  await toggle();
  await settle(page);
  // Browser PDF clicked in Hi-Fi, switched to Lo-Fi right after the click
  const st = await page.eval(`(async () => {
    const done = __h.exportPdf();
    __h.switchEl().click();
    return done;
  })()`);
  assert.equal(st.cls, 'status-message status-success', st.text);
  assert.equal(await page.eval('__h.switchEl().checked'), false);
  assert.equal((await savedCopy())['asset-mode-switch'], true, 'saved as at the click');
  // Cut file clicked in Lo-Fi, switched to Hi-Fi right after
  await page.eval(`document.getElementById('export-cut-file-btn').click(); __h.switchEl().click()`);
  assert.equal(await page.eval('__h.switchEl().checked'), true);
  assert.equal((await savedCopy())['asset-mode-switch'], false, 'saved as at the click');
  await settle(page);
  assert.deepEqual(page.errors, []);
});

test('A saved copy from before the switch existed starts in Lo-Fi', { skip: SKIP }, async () => {
  await open();
  await click('save-settings-btn');
  await page.eval(`(() => {
    const old = JSON.parse(localStorage.getItem('gprx_settings'));
    delete old['asset-mode-switch'];
    localStorage.setItem('gprx_settings', JSON.stringify(old));
  })()`);
  await open({}, { keepSettings: true });
  page.requests.length = 0;
  await page.eval('__h.addCustom("spell")');
  await settle(page);
  assert.equal(await page.eval('__h.switchEl().checked'), false);
  assert.ok(!assetRequests(page).some((p) => p.startsWith('assets/lossless ')));
  assert.deepEqual(await resets(), { saved: false, defaults: true }, 'equal to the saved copy');
  await toggle();
  assert.deepEqual(await resets(), { saved: true, defaults: true });
  await click('save-settings-btn');
  assert.equal((await savedCopy())['asset-mode-switch'], true);
  assert.deepEqual(page.errors, []);
});

// ---------------------------------------------------------------------------------------------
// Work left behind (LL1-F-001), sheets during a switch (LL1-F-006) and import controls (LL1-F-007).
// Files wait at the server's gates (holdGet) and are answered at a chosen moment: served
// (answer(rel)) or failed with a 404 (answer(rel, false)). A failed file is not kept by the page,
// so later work asks for it again: regate(rel) puts a new, closed gate in front of it. Every step
// waits for what it needs to see (a GET at its gate, a tile drawn, the page seeing a failure) with
// a deadline; settle() is only used to let a quiet page show it stays quiet. The expected words
// are read from the page's own dictionary (js/i18n.js) in the language shown.

const regate = (rel) => srv.rules.set(rel, { holdGet: true });
const gated = (...rels) => Object.fromEntries(rels.map((r) => [r, { holdGet: true }]));
function answer(rel, ok = true) {
  if (!ok) srv.rules.get(rel).failGet = true;
  srv.release(rel);
}
const waiting = (rel, n = 1) => until(() => srv.held(rel) >= n, `${rel} at its gate`);
const gets = (rel) => srv.log.filter((e) => e.method === 'GET' && e.rel === rel).length;
const served = (rel) => srv.log.filter((e) => e.method === 'GET' && e.rel === rel && e.status === 200).length;
// The masters and standard files these tests hold
const M = (p) => L(`frames/${p}`);
const STD = (p) => `assets/frames/${p}`;
const STD_BACK = `assets/${OG}`;

/**
 * As sheetsShow, for any back: an image path under assets/, 'photo' (the custom back H.photo()
 * makes) or null for no back sheets (None).
 */
async function sheetsMatch(back, what, ms = 20000) {
  const image = back === 'photo' ? '(window.__photoImg ??= await __h.decode(URL.createObjectURL(await __h.photo())))'
    : back ? `await __h.cachedAsset(${JSON.stringify(back)})` : 'null';
  const expr = `__h.sheetCheck(__h.tiles(), ${image})`;
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await page.eval(`(async () => ${expr})()`);
    if (last.ok) return last;
    await sleep(150);
  }
  const bad = last.slots.filter((x) => x.diff > 0.5).map((x) => `${x.sheet}/${x.slot} ${x.kind} ${x.diff}`);
  assert.fail(`${what}: no match slot for slot in ${ms} ms (${last.count} of ${last.expectedCount} sheets, size ok ${last.size}; off: ${bad.join(', ')})`);
}

/** Fails rel's waiting GETs and waits until the page has seen the failure. */
async function failNow(rel) {
  const name = encodeURI(rel.replace(/^assets\//, ''));
  const seen = async () => page.console.filter((m) => m.text.includes(name)).length +
    (await page.eval(`window.__imgErrors.filter((s) => decodeURI(s).includes(${JSON.stringify(rel.replace(/^assets\//, ''))})).length`));
  const n0 = await seen();
  answer(rel, false);
  await until(async () => (await seen()) > n0, `the failure of ${rel} seen by the page`);
}

/**
 * Records, in the page: settings saved, object URLs revoked, image errors (also of images in a
 * closed dialog), each write of the status line, and a way to hold the animation frames (so a
 * failure can be made to land before the frame that draws the replacement).
 */
async function watchPage() {
  await page.eval(`(() => {
    window.__settingsWrites = 0;
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === 'gprx_settings') window.__settingsWrites++;
      return set.call(this, k, v);
    };
    window.__revoked = [];
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (u) => { window.__revoked.push(String(u)); return revoke(u); };
    // The type of what each object URL made since is of (a photo is an image/*)
    window.__objectUrls = {};
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (obj) => { const u = create(obj); window.__objectUrls[u] = obj?.type ?? ''; return u; };
    window.__imgErrors = [];
    document.addEventListener('error', (e) => {
      if (e.target instanceof HTMLImageElement) window.__imgErrors.push(e.target.getAttribute('src'));
    }, true);
    window.__statusWrites = [];
    const el = document.getElementById('status-message');
    new MutationObserver((rs) => { for (const r of rs) if (r.type === 'childList') window.__statusWrites.push(el.textContent); })
      .observe(el, { childList: true });
    const raf = window.requestAnimationFrame.bind(window);
    window.__heldFrames = null;
    window.requestAnimationFrame = (cb) => {
      if (window.__heldFrames) { window.__heldFrames.push(cb); return -1; }
      return raf(cb);
    };
    window.__holdFrames = () => { window.__heldFrames = []; };
    window.__runFrames = () => { const f = window.__heldFrames ?? []; window.__heldFrames = null; f.forEach((cb) => raf(cb)); return f.length; };
    return true;
  })()`);
}

/** An approved text in the language the page shows. */
const words = (key, params = {}) => page.eval(`import(new URL('js/i18n.js', document.baseURI).href)
  .then(({ t }) => t(document.getElementById('lang-select').value, ${JSON.stringify(key)}, ${JSON.stringify(params)}))`);

const look = () => page.eval(`({ shown: !__h.group().hidden, on: __h.switchEl().checked, status: __h.status(),
  paints: __h.paints(), sheetPaints: __h.sheets().map((c) => c.__paints || 0), writes: window.__settingsWrites,
  statusWrites: window.__statusWrites.length })`);
const warnings = async (since = 0) => {
  const warn = await words('losslessUnavailable');
  return page.eval(`window.__statusWrites.slice(${since}).filter((s) => s.includes(${JSON.stringify(warn)})).length`);
};

/**
 * Hi-Fi kept after a failure that only work left behind waited for (LL1-Q002): the switch shown
 * and on, nothing said or written on the status line, no tile drawn again, no settings saved.
 */
async function keptHifi(before, what) {
  await settle(page, { which: 'sheets' });
  const now = await look();
  assert.deepEqual([now.shown, now.on], [true, true], `${what}: the switch is still shown and on`);
  assert.equal(await warnings(), 0, `${what}: no warning`);
  assert.deepEqual(now.status, before.status, `${what}: the status line is as it was`);
  assert.equal(now.statusWrites, before.statusWrites, `${what}: nothing written on the status line`);
  assert.deepEqual(now.paints, before.paints, `${what}: no tile drawn again`);
  assert.equal(now.writes, before.writes, `${what}: no settings saved`);
  return now;
}

/**
 * A failure the work shown waited for: one warning, the switch hidden and off, every tile drawn
 * once more, in Lo-Fi, and no second request for the file (no retry loop).
 */
async function recoveredOnce(before, rel, what) {
  await page.waitFor('__h.group().hidden', 10000, `${what}: the switch to go`);
  await page.waitFor(`__h.paints().every((n, i) => n > (${JSON.stringify(before.paints)}[i] ?? 0))`, 20000, `${what}: the tiles drawn again`);
  await settle(page, { which: 'sheets' });
  const now = await look();
  assert.deepEqual(now.status, { text: await words('losslessUnavailable'), cls: 'status-message status-warn' }, `${what}: said once`);
  assert.equal(await warnings(before.statusWrites), 1, `${what}: one warning`);
  assert.deepEqual([now.shown, now.on], [false, false], `${what}: the switch hidden and off`);
  assert.deepEqual(now.paints, before.paints.map((n) => n + 1), `${what}: each tile drawn once more`);
  const tries = gets(rel);
  await settle(page, { which: 'sheets' });
  assert.equal(gets(rel), tries, `${what}: the file is not asked for again`);
  assert.deepEqual(await page.eval('__h.paints()'), now.paints, `${what}: no further drawing`);
  return now;
}

// The next PDF is made in Hi-Fi: its fronts are the tiles, which are not the Lo-Fi ones
async function nextPdfHifi(what) {
  const st = await page.eval('__h.exportPdf()');
  assert.equal(st.cls, 'status-message status-success', `${what}: ${st.text}`);
  const rec = await page.eval('__h.pdfRecord()');
  assert.ok(rec.saved, `${what}: saved`);
  assert.deepEqual(rec.pages[0].map((im) => im.hash), await page.eval('__h.hashes()'), `${what}: its fronts are the tiles`);
  await page.eval('__h.snap("now")');
  assert.ok((await page.eval('__h.cmp("lofi", "now")')).every((d) => d > 1), `${what}: and the tiles are Hi-Fi`);
}

// Opens the app with `rules`, watched, one custom card per type, drawn
async function deckOf(types, rules = {}) {
  await open(rules);
  await watchPage();
  for (const type of types) await page.eval(`__h.addCustom(${JSON.stringify(type)})`);
  await settle(page);
  await page.eval('__h.snap("lofi")');
}
const removeTile = (i) => page.eval(`document.querySelectorAll('#preview-grid .proxy-card-item')[${i}].querySelector('.btn-remove').click()`);
const openEditor = async (i) => {
  await page.eval(`document.querySelectorAll('#preview-grid .btn-edit-text')[${i}].click()`);
  await page.waitFor(`document.getElementById('card-edit-modal').open`, 5000, 'the edit dialog');
};
const closeEditor = () => page.eval(`document.getElementById('card-edit-cancel-btn').click()`);
const setType = (type) => page.eval(`__h.setValue(document.getElementById('card-edit-card-type'), ${JSON.stringify(type)}, ['change'])`);
const hifiOn = async () => {
  const p = await page.eval('__h.paints()');
  assert.equal(await toggle(), true);
  await tilesShow('hifi', p);
};

test('LL1-F-001: an Original YGO back left for None fails, before the next frame and after it: Hi-Fi stays, nothing redrawn, said or saved; the next PDF is Hi-Fi', { skip: SKIP }, async () => {
  await deckOf(['normal'], { [BACK]: { holdGet: true } });
  await hifiOn();
  await page.eval('__h.setBack("none"); __h.setView("print")');
  await sheetsMatch(null, 'None sheets');
  const none = await page.eval('__h.hashes("sheets")');
  assert.equal(none.length, 1);

  // The back's failure lands before the frame that draws the None sheets
  await page.eval('__h.setBack("og")');
  await waiting(BACK);
  let before = await look();
  await page.eval('__holdFrames(); __h.setBack("none")');
  await failNow(BACK);
  assert.deepEqual(await page.eval('[!__h.group().hidden, __h.switchEl().checked, __heldFrames.length > 0]'), [true, true, true],
    'at the failure, before the next frame: Hi-Fi kept');
  await page.eval('__runFrames()');
  await keptHifi(before, 'rejected before the frame');
  assert.deepEqual(await page.eval('__h.hashes("sheets")'), none, 'the None sheets');

  // And after the None sheets are drawn
  regate(BACK);
  await page.eval('__h.setBack("og")');
  await waiting(BACK);
  const drawn = (await look()).sheetPaints[0];
  await page.eval('__h.setBack("none")');
  await page.waitFor(`__h.sheets()[0].__paints > ${drawn}`, 10000, 'the None sheets drawn');
  before = await look();
  await failNow(BACK);
  await keptHifi(before, 'rejected after the None sheets');
  assert.deepEqual(await page.eval('__h.hashes("sheets")'), none);
  await nextPdfHifi('the next PDF');
  assert.deepEqual(page.errors, []);
});

test('LL1-F-001: an Original YGO back left for a custom back, or by leaving Print, fails: Hi-Fi stays', { skip: SKIP }, async () => {
  await deckOf(['normal'], { [BACK]: { holdGet: true } });
  await hifiOn();
  await page.eval('__h.setBack("og"); __h.setView("print")');
  await waiting(BACK);
  // A custom back picked while the master is held
  await page.eval(`(async () => {
    const input = document.getElementById('back-file-input');
    const dt = new DataTransfer();
    dt.items.add(await __h.photo());
    __h.setBack('custom');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await page.waitFor('__h.sheets().length === 2', 10000, 'the custom back sheets');
  await settle(page, { which: 'sheets' });
  const custom = await page.eval('__h.hashes("sheets")');
  let before = await look();
  await failNow(BACK);
  await keptHifi(before, 'custom back');
  assert.deepEqual(await page.eval('__h.hashes("sheets")'), custom, 'the custom back sheets stay');

  // Print left (for the cards) while the master is held
  regate(BACK);
  await page.eval('__h.setBack("og")');
  await waiting(BACK);
  await page.eval('__h.setView("cards")');
  before = await look();
  await failNow(BACK);
  await keptHifi(before, 'Print left');
  await page.eval('__h.setBack("tcg")');
  await nextPdfHifi('the next PDF (TCG back)');
  assert.deepEqual(page.errors, []);
});

test('LL1-F-001: an Original YGO back left by leaving Print fails before the next frame, also when Print is shown again before that frame: Hi-Fi stays', { skip: SKIP }, async () => {
  await deckOf(['normal'], { [BACK]: { holdGet: true } });
  await hifiOn();
  await page.eval('__h.setBack("og"); __h.setView("print")');
  await waiting(BACK);
  // Print left; the failure lands while the next frame is still to come
  let before = await look();
  await page.eval('__holdFrames(); __h.setView("cards")');
  await failNow(BACK);
  assert.deepEqual(await page.eval('[!__h.group().hidden, __h.switchEl().checked]'), [true, true], 'at the failure: Hi-Fi kept');
  await page.eval('__runFrames()');
  await keptHifi(before, 'Print left, rejected before the next frame');
  // Print shown again: its drawing asks for the back; then Print left and shown again, and the
  // failure lands before the frame that starts the new showing's drawing
  regate(BACK);
  await page.eval('__h.setView("print")');
  await waiting(BACK);
  before = await look();
  await page.eval('__holdFrames(); __h.setView("cards"); __h.setView("print")');
  await failNow(BACK);
  assert.deepEqual(await page.eval('[!__h.group().hidden, __h.switchEl().checked, __heldFrames.length > 0]'), [true, true, true],
    'at the failure, before the new showing\'s frame: Hi-Fi kept');
  // The new showing asks for the back itself (at a new gate)
  regate(BACK);
  await page.eval('__runFrames()');
  await waiting(BACK);
  await keptHifi(before, 'Print shown again, rejected before its frame');
  answer(BACK);
  await sheetsMatch(OG_MASTER, 'the Hi-Fi sheets');
  assert.deepEqual(page.errors, []);
});

test('LL1-F-001: an Original YGO back shared by a drawing left behind and the one shown fails: one recovery, complete Lo-Fi sheets', { skip: SKIP }, async () => {
  await deckOf(['normal'], { [BACK]: { holdGet: true } });
  await hifiOn();
  await page.eval('__h.setBack("og"); __h.setView("print")');
  await waiting(BACK);
  // Print left and shown again: the first drawing is left behind, the new one waits for the
  // same request
  await page.eval('__h.setView("cards")');
  await page.eval('__h.setView("print")');
  await settle(page, { which: 'sheets' });
  assert.equal(gets(BACK), 1, 'one request for both');
  const before = await look();
  await failNow(BACK);
  await recoveredOnce(before, BACK, 'shared back');
  await tilesShow('lofi', before.paints);
  await sheetsShow(OG, 'Lo-Fi sheets with the standard back');
  assert.deepEqual(page.errors, []);
});

test('LL1-F-001: a tile left behind (removed, dropped by a Replace import, given a new model) fails: Hi-Fi stays', { skip: SKIP }, async () => {
  const XYZ = 88990031;
  await deckOf(['normal', 'effect'], gated(M('Card-effect.webp'), M('Card-xyz.webp'), M('Card-ritual.webp')));
  // Removed: only the removed tile needed the Effect master
  const p0 = await page.eval('__h.paints()');
  assert.equal(await toggle(), true);
  await waiting(M('Card-effect.webp'));
  await page.waitFor(`__h.paints()[0] > ${p0[0]}`, 20000, 'the Normal drawn in Hi-Fi');
  await removeTile(1);
  let before = await look();
  await failNow(M('Card-effect.webp'));
  await keptHifi(before, 'removed tile');

  // Dropped by a Replace import: an imported Xyz whose Hi-Fi draw is held
  await page.eval(`(() => {
    const card = (id, frameType, type) => ({ id, name: 'Imported ' + id, type, frameType, attribute: 'DARK', race: 'Warrior', desc: 'Plain',
      level: 4, atk: 100, def: 100, card_images: [{ id, image_url: '', image_url_small: '', image_url_cropped: '' }] });
    localStorage.setItem('ygopro_en_${XYZ}', JSON.stringify(card(${XYZ}, 'xyz', 'XYZ Monster')));
    localStorage.setItem('ygopro_en_${XYZ + 1}', JSON.stringify(card(${XYZ + 1}, 'normal', 'Normal Monster')));
    return true;
  })()`);
  assert.equal(await toggle(), false);
  await settle(page);
  await importCards([XYZ]);
  await page.waitFor('__h.tiles().length === 2 && __h.paints()[1] > 0', 20000, 'the Xyz drawn in Lo-Fi');
  await until(async () => (await controls()).load, 'the import ended');
  assert.equal(await toggle(), true);
  await waiting(M('Card-xyz.webp'));
  await importCards([XYZ + 1], { replace: true });
  await until(async () => (await controls()).load && (await page.eval('__h.tiles().length')) === 2, 'the Replace import ended');
  await settle(page);
  before = await look();
  await failNow(M('Card-xyz.webp'));
  await keptHifi(before, 'tile dropped by Replace');

  // A new model: the Normal custom card made a Ritual (its draw waits for the Ritual master),
  // then a Fusion before that master answers
  const custom = 1;
  await openEditor(custom);
  await setType('ritual');
  await page.eval(`document.getElementById('card-edit-save-btn').click()`);
  await waiting(M('Card-ritual.webp'));
  await openEditor(custom);
  await setType('fusion');
  const p1 = await page.eval('__h.paints()');
  await page.eval(`document.getElementById('card-edit-save-btn').click()`);
  await page.waitFor(`__h.paints()[${custom}] > ${p1[custom]}`, 20000, 'the Fusion drawn');
  await settle(page);
  before = await look();
  await failNow(M('Card-ritual.webp'));
  await keptHifi(before, 'tile with a new model');
  assert.deepEqual(page.errors, []);
});

test('LL1-F-001: a master shared by a removed tile and one still in the deck fails: one recovery', { skip: SKIP }, async () => {
  await deckOf(['effect', 'effect'], gated(M('Card-effect.webp')));
  assert.equal(await toggle(), true);
  await waiting(M('Card-effect.webp'));
  await removeTile(1);
  const before = await look();
  await failNow(M('Card-effect.webp'));
  await recoveredOnce(before, M('Card-effect.webp'), 'shared tile master');
  await tilesShow('lofi', before.paints);
  assert.equal(await page.eval('__h.tiles().length'), 1);
  assert.deepEqual(page.errors, []);
});

test('LL1-F-001: an edit draft closed, opened again or changed before its image fails: Hi-Fi stays; the draft still shown recovers once and keeps its form', { skip: SKIP }, async () => {
  const RITUAL = M('Card-ritual.webp');
  await deckOf(['normal'], gated(RITUAL));
  await hifiOn();
  // Closed
  await openEditor(0);
  await setType('ritual');
  await waiting(RITUAL);
  await closeEditor();
  let before = await look();
  await failNow(RITUAL);
  await keptHifi(before, 'closed draft');
  // Closed and opened again on the same card: new work, which does not need the Ritual master
  regate(RITUAL);
  await openEditor(0);
  await setType('ritual');
  await waiting(RITUAL);
  await closeEditor();
  await openEditor(0);
  before = await look();
  await failNow(RITUAL);
  await keptHifi(before, 'draft opened again');
  await closeEditor();
  // Changed to a Fusion before the Ritual master answers
  regate(RITUAL);
  await openEditor(0);
  await setType('ritual');
  await waiting(RITUAL);
  await setType('fusion');
  await settle(page);
  before = await look();
  await failNow(RITUAL);
  await keptHifi(before, 'changed draft');
  assert.equal(await page.eval(`document.getElementById('card-edit-modal').open`), true);
  await closeEditor();
  // The draft still shown: one recovery; the dialog, the form and the focus stay
  regate(RITUAL);
  await openEditor(0);
  await setType('ritual');
  await page.eval(`(() => {
    const name = document.getElementById('card-edit-name');
    __h.setValue(name, 'Draft kept', ['input']);
    name.focus();
    name.setSelectionRange(1, 4);
  })()`);
  await waiting(RITUAL);
  before = await look();
  await failNow(RITUAL);
  await recoveredOnce(before, RITUAL, 'current draft');
  const form = await page.eval(`(() => {
    const name = document.getElementById('card-edit-name');
    return { open: document.getElementById('card-edit-modal').open, type: document.getElementById('card-edit-card-type').value,
      name: name.value, focused: document.activeElement === name, selection: [name.selectionStart, name.selectionEnd] };
  })()`);
  assert.deepEqual(form, { open: true, type: 'ritual', name: 'Draft kept', focused: true, selection: [1, 4] });
  await closeEditor();
  assert.deepEqual(page.errors, []);
});

test('LL1-F-001: a picker image of a closed or rebuilt picker fails: Hi-Fi stays; the picker shown again recovers once', { skip: SKIP }, async (t) => {
  // No card uses the Field icon: only the Spell dialog's icon picker asks for it
  const FIELD = L('icons/Field.webp');
  await deckOf(['spell'], gated(FIELD));
  await hifiOn();
  // Closed: Chrome still delivers the image's error event (counted by the page)
  await openEditor(0);
  await waiting(FIELD);
  await closeEditor();
  let before = await look();
  await failNow(FIELD);
  await keptHifi(before, 'closed picker');
  // Rebuilt: the card made a Trap, whose picker has no Field icon
  regate(FIELD);
  await openEditor(0);
  await waiting(FIELD);
  await page.eval(`window.__oldPicker = 0; document.querySelectorAll('#card-edit-icon img').forEach((i) => i.addEventListener('error', () => window.__oldPicker++)), true`);
  await setType('trap');
  await page.waitFor(`![...document.querySelectorAll('#card-edit-icon img')].some((i) => i.getAttribute('src').includes('Field'))`, 5000, 'the picker rebuilt');
  await settle(page);
  before = await look();
  answer(FIELD, false);
  await until(() => srv.log.some((e) => e.rel === FIELD && e.status === 404), 'the Field icon failed');
  await keptHifi(before, 'rebuilt picker');
  const delivered = await page.eval('window.__oldPicker');
  await closeEditor();
  // Opened again: the picker shown waits for the icon, and recovers once
  regate(FIELD);
  await openEditor(0);
  await waiting(FIELD);
  before = await look();
  await failNow(FIELD);
  await recoveredOnce(before, FIELD, 'picker shown');
  assert.equal(await page.eval(`document.getElementById('card-edit-modal').open`), true, 'the dialog stays open');
  await closeEditor();
  assert.deepEqual(page.errors, []);
  // For the record (native delivery to an image taken out of the page)
  t.diagnostic(`rebuilt picker: error events delivered to the old image: ${delivered}`);
});

test('LL1-F-001 controls: a late error while Lo-Fi and a late success change nothing; on/off/on with one shared request recovers once', { skip: SKIP }, async () => {
  const NORMAL = M('Card-normal.webp');
  await deckOf(['normal'], gated(NORMAL));
  // Off before the master fails
  assert.equal(await toggle(), true);
  await waiting(NORMAL);
  assert.equal(await toggle(), false);
  await settle(page);
  let before = await look();
  await failNow(NORMAL);
  await settle(page);
  let now = await look();
  assert.deepEqual([now.shown, now.on, now.paints, now.status, now.writes], [true, false, before.paints, before.status, before.writes], 'late error while Lo-Fi');
  assert.equal(await warnings(), 0);
  // Off before the master arrives
  regate(NORMAL);
  assert.equal(await toggle(), true);
  await waiting(NORMAL);
  assert.equal(await toggle(), false);
  await settle(page);
  before = await look();
  answer(NORMAL);
  await until(() => served(NORMAL) === 1, 'the master sent');
  await settle(page);
  now = await look();
  assert.deepEqual([now.shown, now.on, now.paints, now.status], [true, false, before.paints, before.status], 'late success while Lo-Fi');
  await page.eval('__h.snap("after")');
  assert.deepEqual(await page.eval('__h.cmp("lofi", "after")'), [0], 'still the Lo-Fi picture');
  // On, off, on: the last drawing shares the first one's request; its failure is current
  const TRAP = M('Card-trap.webp');
  await page.eval('__h.addCustom("trap")');
  regate(TRAP);
  await settle(page);
  await page.eval('__h.snap("lofi")');
  await page.eval('__h.switchEl().click()');
  await waiting(TRAP);
  await page.eval('__h.switchEl().click(); __h.switchEl().click()');
  await settle(page);
  assert.equal(gets(TRAP), 1, 'one request for both drawings');
  before = await look();
  await failNow(TRAP);
  await recoveredOnce(before, TRAP, 'on/off/on');
  await tilesShow('lofi', before.paints);
  assert.deepEqual(page.errors, []);
});

// ---------------------------------------------------------------------------------------------
// LLC-T3-001 and LLC-T3-002 (LL1-F-001): work left behind that SUCCEEDS shows nothing either. The
// page records each publication: every picture put on the edit dialog's preview, every drawing on
// a sheet of the print preview (with the back image it draws), each write of the fit shown under
// the Effect box, and each image loaded, once its handler has run (so the work waiting for it has
// gone on by the next look).

async function watchPublications() {
  await page.eval(`(() => {
    const rel = (src) => decodeURI(new URL(src, document.baseURI).pathname).replace(/^.*?\\/assets\\//, 'assets/');
    window.__previewWrites = 0;
    window.__sheetWrites = [];
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (src, ...rest) {
      const c = this.canvas;
      if (c.id === 'card-edit-preview-canvas') window.__previewWrites++;
      else if (c.isConnected && c.closest('#print-preview')) {
        window.__sheetWrites.push({ sheet: __h.sheets().indexOf(c), src: src instanceof HTMLImageElement ? rel(src.src) : 'tile' });
      }
      return draw.call(this, src, ...rest);
    };
    window.__fitWrites = 0;
    new MutationObserver((rs) => { window.__fitWrites += rs.length; })
      .observe(document.querySelector('#card-edit-desc-fit .edit-hint'), { childList: true });
    window.__loaded = [];
    const onload = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'onload');
    Object.defineProperty(HTMLElement.prototype, 'onload', {
      configurable: true,
      get() { return onload.get.call(this); },
      set(fn) {
        onload.set.call(this, typeof fn !== 'function' ? fn : function (e) {
          const r = fn.call(this, e);
          if (this instanceof HTMLImageElement) window.__loaded.push(rel(this.src));
          return r;
        });
      },
    });
    return true;
  })()`);
}

/** Waits until the page has loaded rel (and the work waiting for it has gone on). */
const loaded = (rel) => until(() => page.eval(`window.__loaded.includes(${JSON.stringify(rel)})`), `${rel} loaded by the page`);

// The edit dialog as these tests check it: the form (an unsaved name, the focus, the selection),
// the preview's picture, the fit shown, and how many times each was written
const editorState = () => page.eval(`(async () => {
  const name = document.getElementById('card-edit-name');
  const fit = document.getElementById('card-edit-desc-fit');
  return { open: document.getElementById('card-edit-modal').open, type: document.getElementById('card-edit-card-type').value,
    name: name.value, focused: document.activeElement === name, selection: [name.selectionStart, name.selectionEnd],
    preview: await __h.hash(__h.pixels(document.getElementById('card-edit-preview-canvas'))),
    fit: { hidden: fit.hidden, text: fit.querySelector('.edit-hint').textContent },
    previewWrites: window.__previewWrites, fitWrites: window.__fitWrites };
})()`);
const form = (s) => [s.open, s.type, s.name, s.focused, s.selection];
// An unsaved name, with the focus in it and part of it selected
const typeName = (text) => page.eval(`(() => {
  const name = document.getElementById('card-edit-name');
  __h.setValue(name, ${JSON.stringify(text)}, ['input']);
  name.focus();
  name.setSelectionRange(1, 4);
  return true;
})()`);

/** Waits, with a deadline, until the preview is drawn after `since` writes, then stays as it is. */
async function previewDrawn(since, what, quietMs = 700) {
  await page.waitFor(`window.__previewWrites > ${since}`, 20000, what);
  const end = Date.now() + 20000;
  let last = null;
  let at = Date.now();
  while (Date.now() < end) {
    const now = await page.eval('[window.__previewWrites, window.__fitWrites].join()');
    if (now !== last) {
      last = now;
      at = Date.now();
    } else if (Date.now() - at >= quietMs) return;
    await sleep(100);
  }
  throw new Error(`${what}: the preview did not settle`);
}

/**
 * The picture and fit a new opening of the card draws for a draft (its images loaded by now): the
 * reference for the Fusion drawn at the end. The dialog is closed again.
 */
async function draftPicture(type, name) {
  const n = await page.eval('window.__previewWrites');
  await openEditor(0);
  await setType(type);
  await typeName(name);
  await previewDrawn(n, `the ${type} reference`);
  const s = await editorState();
  await closeEditor();
  return s;
}

/**
 * One saved Normal custom card in Hi-Fi with the Ritual and the Fusion masters held at their own
 * gates, the edit dialog opened on it and its Normal picture drawn. Returns that state.
 */
async function normalInEditor() {
  await deckOf(['normal'], gated(M('Card-ritual.webp'), M('Card-fusion.webp')));
  await hifiOn();
  await watchPublications();
  await openEditor(0);
  await previewDrawn(0, 'the Normal preview');
  const normal = await editorState();
  assert.ok(normal.fitWrites > 0 && !normal.fit.hidden, 'a drawing writes the fit under the Effect box');
  return normal;
}

/**
 * After the Ritual's drawing has ended (the next drawing waits for the Fusion master): nothing of
 * it was shown, the last valid picture and its fit stay, the form is as it was left.
 */
async function nothingShown(held, normal, what) {
  await waiting(M('Card-fusion.webp'));
  const s = await editorState();
  assert.equal(s.previewWrites, held.previewWrites, `${what}: no picture put on the preview`);
  assert.equal(s.fitWrites, held.fitWrites, `${what}: no fit written`);
  assert.equal(s.preview, normal.preview, `${what}: the last valid picture stays`);
  assert.deepEqual(s.fit, normal.fit, `${what}: its fit stays`);
  assert.deepEqual(form(s), [true, 'fusion', 'Draft kept', true, [1, 4]], `${what}: the form, the focus and the selection`);
}

/** The Fusion master answered: one picture, the Fusion's, and its fit; the form as it was left. */
async function fusionShown(held, what) {
  answer(M('Card-fusion.webp'));
  await previewDrawn(held.previewWrites, `${what}: the Fusion preview`);
  const s = await editorState();
  assert.equal(s.previewWrites, held.previewWrites + 1, `${what}: one picture put on the preview`);
  assert.equal(s.fitWrites, held.fitWrites + 1, `${what}: one fit written`);
  assert.deepEqual(form(s), [true, 'fusion', 'Draft kept', true, [1, 4]], `${what}: the form, the focus and the selection`);
  return s;
}

/** The current images, status line, settings and tiles as they were; the saved card still a Normal. */
async function savedNormal(before, what) {
  const now = await look();
  assert.deepEqual([now.shown, now.on], [true, true], `${what}: Hi-Fi`);
  assert.equal(await warnings(), 0, `${what}: no warning`);
  assert.deepEqual(now.status, before.status, `${what}: the status line is as it was`);
  assert.equal(now.statusWrites, before.statusWrites, `${what}: nothing written on the status line`);
  assert.equal(now.writes, before.writes, `${what}: no settings saved`);
  assert.deepEqual(now.paints, before.paints, `${what}: the tile not drawn again`);
  await closeEditor();
  await openEditor(0);
  assert.equal(await page.eval(`document.getElementById('card-edit-card-type').value`), 'normal', `${what}: the saved card is a Normal`);
  await closeEditor();
}

// The Ritual chosen, its master held, the dialog canceled and the same card opened again: the
// Fusion chosen there (its master held at its own gate) and an unsaved name. Returns the state.
async function reopenedForFusion() {
  await setType('ritual');
  await waiting(M('Card-ritual.webp'));
  await closeEditor();
  await openEditor(0);
  assert.equal(await page.eval(`document.getElementById('card-edit-card-type').value`), 'normal', 'the saved card opened again');
  await setType('fusion');
  await typeName('Draft kept');
  return editorState();
}

/** The Fusion at the end is the one a new opening draws for the same draft, with its fit. */
async function isFusion(end, normal) {
  const fusion = await draftPicture('fusion', 'Draft kept');
  assert.notEqual(fusion.preview, normal.preview);
  assert.equal(end.preview, fusion.preview, 'the Fusion picture');
  assert.deepEqual(end.fit, fusion.fit, 'the Fusion\'s fit');
}

test('LLC-T3-001 (LL1-F-001): a Ritual draft canceled before its master arrives shows nothing in a new opening of the same card: no picture, no fit; the Fusion chosen there is drawn, with its fit', { skip: SKIP }, async () => {
  const normal = await normalInEditor();
  const held = await reopenedForFusion();
  const before = await look();
  // The canceled Ritual arrives first, while the Fusion master is still held
  answer(M('Card-ritual.webp'));
  await until(() => served(M('Card-ritual.webp')) === 1, 'the Ritual master sent');
  await nothingShown(held, normal, 'the canceled Ritual');
  await settle(page);
  const still = await editorState();
  assert.deepEqual([still.previewWrites, still.fitWrites, still.preview], [held.previewWrites, held.fitWrites, normal.preview],
    'still nothing while the Fusion is held');
  const end = await fusionShown(held, 'the Fusion');
  await savedNormal(before, 'after the Fusion');
  await isFusion(end, normal);
  await nextPdfHifi('the next PDF');
  assert.deepEqual(page.errors, []);
});

test('LLC-T3-001 (LL1-F-001): a Ritual draft changed to Fusion in the same opening before its master arrives: no Ritual picture or fit; the Fusion is drawn', { skip: SKIP }, async () => {
  const normal = await normalInEditor();
  await setType('ritual');
  await waiting(M('Card-ritual.webp'));
  await setType('fusion');
  await typeName('Draft kept');
  const before = await look();
  const held = await editorState();
  answer(M('Card-ritual.webp'));
  await until(() => served(M('Card-ritual.webp')) === 1, 'the Ritual master sent');
  await nothingShown(held, normal, 'the superseded Ritual');
  const end = await fusionShown(held, 'the Fusion that superseded it');
  await savedNormal(before, 'after the superseded Ritual');
  await isFusion(end, normal);
  assert.deepEqual(page.errors, []);
});

test('LLC-T3-001 (LL1-F-001): the canceled Ritual arrives in a new opening, then the Fusion shown there fails: nothing of the Ritual shown; one recovery, the form kept', { skip: SKIP }, async () => {
  const normal = await normalInEditor();
  const held = await reopenedForFusion();
  answer(M('Card-ritual.webp'));
  await nothingShown(held, normal, 'the canceled Ritual before a current failure');
  const before = await look();
  await failNow(M('Card-fusion.webp'));
  await recoveredOnce(before, M('Card-fusion.webp'), 'the current Fusion');
  const s = await editorState();
  assert.deepEqual(form(s), [true, 'fusion', 'Draft kept', true, [1, 4]], 'the form, the focus and the selection');
  assert.notEqual(s.preview, normal.preview, 'the Fusion drawn in Lo-Fi');
  await closeEditor();
  assert.deepEqual(page.errors, []);
});

test('LLC-T3-001 (LL1-F-001) control: the canceled Ritual failing in a new opening instead: Hi-Fi stays, nothing shown, said or saved; the Fusion is drawn', { skip: SKIP }, async () => {
  const normal = await normalInEditor();
  const held = await reopenedForFusion();
  const before = await look();
  await failNow(M('Card-ritual.webp'));
  await nothingShown(held, normal, 'the canceled Ritual failed');
  await keptHifi(before, 'the canceled Ritual failed');
  const end = await fusionShown(held, 'the Fusion after the failure');
  await savedNormal(before, 'after the failure');
  await isFusion(end, normal);
  assert.deepEqual(page.errors, []);
});

const TCG = 'assets/backs/Back_card_yugioh_TCG.webp';
const sheetWrites = (since = 0) => page.eval(`window.__sheetWrites.slice(${since})`);

/**
 * One Normal card in Hi-Fi, Print showing its complete front-only sheet (back None), then the
 * Original YGO back picked, its master held at its gate (the TCG back is held at its own).
 * Returns the front-only sheet's hashes.
 */
async function ogHeldOverFrontSheet() {
  await deckOf(['normal'], gated(BACK, TCG));
  await hifiOn();
  await watchPublications();
  await page.eval('__h.setBack("none"); __h.setView("print")');
  await sheetsMatch(null, 'the front-only sheet');
  const sheet = await page.eval('__h.hashes("sheets")');
  assert.equal(sheet.length, 1);
  await page.eval('__h.setBack("og")');
  await waiting(BACK);
  return sheet;
}

/** Nothing drawn on the sheets since `since`, and the front-only sheet is still all there is. */
async function frontSheetStays(sheet, since, what) {
  assert.deepEqual(await sheetWrites(since), [], `${what}: nothing drawn on the sheets`);
  assert.deepEqual(await page.eval('__h.hashes("sheets")'), sheet, `${what}: the front-only sheet stays`);
}

/** The final sheets, slot by slot: the front, the back mirrored (none for None), the empty slots. */
async function finalSheets(back, what) {
  const check = await sheetsMatch(back, what);
  assert.deepEqual(check.slots.filter((x) => x.kind !== 'empty').map((x) => [x.sheet, x.kind]),
    back ? [[0, 'front'], [1, 'back']] : [[0, 'front']], `${what}: the slots`);
  assert.ok(check.slots.some((x) => x.kind === 'empty'), `${what}: the empty slots checked too`);
}

const noOgDrawn = async (since, what) =>
  assert.deepEqual((await sheetWrites(since)).filter((w) => w.src === BACK), [], `${what}: no Original YGO back drawn`);

test('LLC-T3-002 (LL1-F-001): an Original YGO back arriving after TCG was picked, before the next frame: no Original YGO sheet before that frame, nor after it while TCG is held; then the TCG sheets', { skip: SKIP }, async () => {
  const sheet = await ogHeldOverFrontSheet();
  const n = (await sheetWrites()).length;
  await page.eval('__holdFrames(); __h.setBack("tcg")');
  const before = await look();
  answer(BACK);
  await loaded(BACK);
  assert.ok(await page.eval('__heldFrames.length > 0'), 'the frame that draws for TCG is still to come');
  await frontSheetStays(sheet, n, 'arrived before the frame');
  await page.eval('__runFrames()');
  await waiting(TCG);
  await settle(page, { which: 'sheets' });
  await frontSheetStays(sheet, n, 'after the frame, TCG held');
  answer(TCG);
  await finalSheets('backs/Back_card_yugioh_TCG.webp', 'the TCG sheets');
  await noOgDrawn(n, 'throughout');
  const now = await look();
  assert.deepEqual([now.shown, now.on, now.writes, now.statusWrites], [true, true, before.writes, before.statusWrites]);
  assert.equal(await warnings(), 0);
  assert.deepEqual(page.errors, []);
});

test('LLC-T3-002 (LL1-F-001): an Original YGO back arriving after None was picked, before the next frame: no Original YGO sheet; then the front-only sheet', { skip: SKIP }, async () => {
  const sheet = await ogHeldOverFrontSheet();
  const n = (await sheetWrites()).length;
  await page.eval('__holdFrames(); __h.setBack("none")');
  answer(BACK);
  await loaded(BACK);
  assert.ok(await page.eval('__heldFrames.length > 0'), 'the frame is still to come');
  await frontSheetStays(sheet, n, 'None, before the frame');
  await page.eval('__runFrames()');
  await finalSheets(null, 'the None sheet');
  await settle(page, { which: 'sheets' });
  assert.deepEqual(await page.eval('__h.hashes("sheets")'), sheet, 'the front-only sheet');
  await noOgDrawn(n, 'None');
  assert.equal(await warnings(), 0);
  assert.deepEqual(page.errors, []);
});

test('LLC-T3-002 (LL1-F-001): an Original YGO back arriving after a custom back was picked, before the next frame: no Original YGO sheet; then the custom back sheets', { skip: SKIP }, async () => {
  const sheet = await ogHeldOverFrontSheet();
  const n = (await sheetWrites()).length;
  await page.eval(`(async () => {
    __holdFrames();
    const input = document.getElementById('back-file-input');
    const dt = new DataTransfer();
    dt.items.add(await __h.photo());
    __h.setBack('custom');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  answer(BACK);
  await loaded(BACK);
  assert.ok(await page.eval('__heldFrames.length > 0'), 'the frame is still to come');
  await frontSheetStays(sheet, n, 'custom, before the frame');
  await page.eval('__runFrames()');
  await finalSheets('photo', 'the custom back sheets');
  await noOgDrawn(n, 'custom');
  assert.equal(await warnings(), 0);
  assert.deepEqual(page.errors, []);
});

test('LLC-T3-002 (LL1-F-001): an Original YGO back arriving while Print is left: nothing drawn on the hidden sheets; Print shown again draws its own', { skip: SKIP }, async () => {
  const sheet = await ogHeldOverFrontSheet();
  const n = (await sheetWrites()).length;
  await page.eval('__h.setView("cards")');
  answer(BACK);
  await loaded(BACK);
  await settle(page, { which: 'sheets' });
  await frontSheetStays(sheet, n, 'arrived while Print was left');
  await page.eval('__h.setView("print")');
  await finalSheets(OG_MASTER, 'Print shown again');
  assert.deepEqual(page.errors, []);
});

test('LLC-T3-002 (LL1-F-001): an Original YGO back arriving after Print was left and shown again, before the new showing\'s frame: no sheet from it; then the new showing\'s sheets', { skip: SKIP }, async () => {
  const sheet = await ogHeldOverFrontSheet();
  const n = (await sheetWrites()).length;
  await page.eval('__holdFrames(); __h.setView("cards"); __h.setView("print")');
  answer(BACK);
  await loaded(BACK);
  assert.ok(await page.eval('__heldFrames.length > 0'), 'the new showing\'s frame is still to come');
  await frontSheetStays(sheet, n, 'arrived before the new showing\'s frame');
  await page.eval('__runFrames()');
  await finalSheets(OG_MASTER, 'the new showing');
  assert.deepEqual(page.errors, []);
});

test('LLC-T3-002 (LL1-F-001) control: an Original YGO back arriving after the TCG drawing started: no sheet from it; then the TCG sheets', { skip: SKIP }, async () => {
  const sheet = await ogHeldOverFrontSheet();
  const n = (await sheetWrites()).length;
  await page.eval('__h.setBack("tcg")');
  await waiting(TCG);
  answer(BACK);
  await loaded(BACK);
  await settle(page, { which: 'sheets' });
  await frontSheetStays(sheet, n, 'arrived after the TCG drawing started');
  answer(TCG);
  await finalSheets('backs/Back_card_yugioh_TCG.webp', 'the TCG sheets');
  await noOgDrawn(n, 'after the TCG drawing started');
  assert.deepEqual(page.errors, []);
});

test('LLC-T3-002 (LL1-F-001) control: an Original YGO back failing after TCG was picked, before the next frame: Hi-Fi stays, nothing drawn; then the TCG sheets', { skip: SKIP }, async () => {
  const sheet = await ogHeldOverFrontSheet();
  const n = (await sheetWrites()).length;
  await page.eval('__holdFrames(); __h.setBack("tcg")');
  const before = await look();
  await failNow(BACK);
  assert.ok(await page.eval('__heldFrames.length > 0'), 'failed before the frame');
  await frontSheetStays(sheet, n, 'failed before the frame');
  await page.eval('__runFrames()');
  await waiting(TCG);
  await keptHifi(before, 'failed before the frame');
  await frontSheetStays(sheet, n, 'failed, TCG held');
  answer(TCG);
  await finalSheets('backs/Back_card_yugioh_TCG.webp', 'the TCG sheets after the failure');
  assert.deepEqual(page.errors, []);
});

test('LL1-F-001: a Hi-Fi PDF whose master fails after the view went back to Lo-Fi stops visibly, saves nothing; a retry works', { skip: SKIP }, async () => {
  await deckOf(['normal'], { [BACK]: { holdGet: true } });
  await page.eval('__h.setBack("og")');
  await hifiOn();
  const pdfs0 = await page.eval('window.__pdfs.length');
  const before = await look();
  await page.eval('window.__export = __h.exportPdf(), true');
  await waiting(BACK);
  assert.equal(await toggle(), false, 'viewing Lo-Fi');
  await failNow(BACK);
  const st = await page.eval('window.__export');
  assert.deepEqual(st, { text: await words('losslessExportFailed'), cls: 'status-message status-error' });
  assert.equal(await page.eval(`window.__pdfs.slice(${pdfs0}).filter((r) => r.saved).length`), 0, 'no file');
  assert.equal(await page.eval('window.__settingsWrites'), before.writes, 'no settings saved');
  // Again, by hand: made in Lo-Fi
  const again = await page.eval('__h.exportPdf()');
  assert.equal(again.cls, 'status-message status-success', again.text);
  assert.ok((await page.eval('__h.pdfRecord()')).saved);
  assert.deepEqual(page.errors.filter((e) => !e.startsWith('LosslessAssetError')), []);
});

// Imports read cards seeded into the page's own card cache: the card service is never asked
const card = (id, frameType, type, extra = {}) => ({ id, name: `Imported ${id}`, type, frameType, attribute: 'DARK', race: 'Warrior',
  desc: 'Plain', level: 4, atk: 100, def: 100, card_images: [{ id, image_url: '', image_url_small: '', image_url_cropped: '' }], ...extra });
const seed = (...cards) => page.eval(`(${JSON.stringify(cards)}).forEach((c) => localStorage.setItem('ygopro_en_' + c.id, JSON.stringify(c))), true`);
async function importCards(ids, { replace = false } = {}) {
  await page.eval(`(() => {
    document.getElementById('deck-input').value = ${JSON.stringify(ids.join('\n'))};
    document.getElementById('replace-list-toggle').checked = ${replace};
    document.getElementById('load-deck-btn').click();
    return true;
  })()`);
}
const controls = () => page.eval(`({ load: !document.getElementById('load-deck-btn').disabled,
  busy: document.getElementById('load-deck-btn').getAttribute('aria-busy') === 'true',
  pdf: !document.getElementById('export-pdf-btn').disabled, clear: !document.getElementById('clear-deck-btn').disabled })`);

// LL1-F-006: during a switch, the sheets shown stay, pixel for pixel and undrawn (each sheet
// canvas counts its drawings), until every card and the back are ready in the new images, also a
// card added just before or during the switch whose first drawing is still under way; then one
// complete set, slot by slot. To Hi-Fi the masters wait at their gates; to Lo-Fi the standard
// files that the page does not load at startup (a Skill frame, the Token frame, the Original YGO
// back), the page having gone to Hi-Fi before any card was added.
const SHEET_SWITCH = {
  hifi: { card: 'normal', old: M('Card-normal.webp'), token: M('Card-token.webp'), earlier: STD('Card-token.webp'),
    back: BACK, firstBack: OG, finalBack: OG_MASTER },
  lofi: { card: 'skill', old: STD('Card-skill.webp'), token: STD('Card-token.webp'), earlier: M('Card-token.webp'),
    back: STD_BACK, firstBack: OG_MASTER, finalBack: OG },
};
const addToken = async () => {
  const n = await page.eval('__h.tiles().length');
  await page.eval(`document.getElementById('add-monster-token-btn').click()`);
  await page.waitFor(`__h.tiles().length === ${n + 1}`, 5000, 'the Token added');
};
const pickCustomBack = () => page.eval(`(async () => {
  const input = document.getElementById('back-file-input');
  const dt = new DataTransfer();
  dt.items.add(await __h.photo());
  __h.setBack('custom');
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
})()`);
const sheetState = () => page.eval(`Promise.all([__h.hashes('sheets'), __h.sheets().map((c) => c.__paints || 0)])`);

/** One card in Print with `back`, its sheets complete in the first mode; then the switch `to`. */
async function sheetsBeforeSwitch(to, back, rules) {
  const f = SHEET_SWITCH[to];
  await open(rules);
  await watchPage();
  await page.eval('__h.snaps.lofi = []');
  if (to === 'lofi') assert.equal(await toggle(), true);
  await page.eval(`__h.addCustom(${JSON.stringify(f.card)})`);
  await settle(page);
  if (to === 'hifi') await page.eval('__h.snap("lofi")');
  if (back === 'custom') await pickCustomBack();
  else await page.eval(`__h.setBack(${JSON.stringify(back)})`);
  await page.eval('__h.setView("print")');
  const firstBack = { og: f.firstBack, tcg: 'backs/Back_card_yugioh_TCG.webp', custom: 'photo', none: null }[back];
  const finalBack = { og: f.finalBack, tcg: 'backs/Back_card_yugioh_TCG.webp', custom: 'photo', none: null }[back];
  await sheetsMatch(firstBack, 'the first sheets');
  return { f, finalBack };
}

/**
 * The switch `to` 'hifi' or 'lofi' with `back` ('og', 'tcg', 'custom', 'none'); a Token added
 * right after the switch (or right before it, its first drawing in the first mode held too); the
 * held files answered in `order` (of 'old', 'token', 'back').
 */
async function sheetSwitch(to, back, order, { append = 'during' } = {}) {
  const f0 = SHEET_SWITCH[to];
  const rules = gated(f0.old, f0.token, ...(back === 'og' ? [f0.back] : []), ...(append === 'before' ? [f0.earlier] : []));
  const { f, finalBack } = await sheetsBeforeSwitch(to, back, rules);
  if (append === 'before') {
    // An ordinary append, its first drawing held: the sheets may fill in with it (as they always
    // did); what they show once that is seen is what must stay
    await addToken();
    await waiting(f.earlier);
    await settle(page, { which: 'sheets' });
  }
  const [s0, sp0] = await sheetState();
  const p0 = await page.eval('__h.paints()');
  await toggle();
  if (append === 'during') await addToken();
  await waiting(f.old);
  await waiting(f.token);
  if (back === 'og') await waiting(f.back);
  const stays = async (what) => {
    await settle(page, { which: 'sheets' });
    assert.deepEqual(await sheetState(), [s0, sp0], `the last whole sheets stay, undrawn, ${what}`);
  };
  await stays('while all is held');
  if (append === 'before') {
    // The Token's drawing in the first mode, left behind by the switch, ends
    answer(f.earlier);
    await until(() => served(f.earlier) === 1, 'the earlier Token frame sent');
    await stays('after the Token\'s first drawing, left behind, ended');
  }
  const rel = { old: f.old, token: f.token, back: f.back };
  for (const [i, step] of order.entries()) {
    answer(rel[step]);
    if (step === 'old') await page.waitFor(`__h.paints()[0] > ${p0[0]}`, 20000, 'the card drawn again');
    else if (step === 'token') await page.waitFor('__h.paints()[1] > 0 && __h.tiles()[1].width === 813', 20000, 'the Token drawn');
    else await until(() => served(f.back) === 1, 'the back sent');
    if (i < order.length - 1) await stays(`with ${order.slice(i + 1).join(' and ')} still held`);
  }
  await tilesShow(to, p0);
  const final = await sheetsMatch(finalBack, 'the new sheets');
  assert.equal(final.slots.filter((x) => x.kind === 'front').length, 2);
  assert.equal(final.slots.filter((x) => x.kind === 'back').length, back === 'none' ? 0 : 2);
  const [s1, sp1] = await sheetState();
  assert.ok(sp1.every((n) => n > sp0[0]), 'drawn again');
  assert.notDeepEqual(s1, s0);
  for (const r of Object.values(rel)) if (srv.rules.has(r)) assert.equal(served(r), 1, `${r} used`);
  assert.deepEqual(page.errors, []);
}

for (const to of ['hifi', 'lofi']) {
  // All six orders of the three arrivals
  for (const order of [['token', 'back', 'old'], ['old', 'token', 'back'], ['back', 'old', 'token'],
    ['token', 'old', 'back'], ['old', 'back', 'token'], ['back', 'token', 'old']]) {
    test(`LL1-F-006: to ${to === 'hifi' ? 'Hi-Fi' : 'Lo-Fi'}, Original YGO back, a Token added during the switch, ${order.join(', ')}: no sheet until all are ready, then complete`, { skip: SKIP }, async () => {
      await sheetSwitch(to, 'og', order);
    });
  }
  // Both orders; the new card last is the one in which a sheet could be drawn without it
  for (const [back, order] of ['tcg', 'custom', 'none'].flatMap((b) => [[b, ['old', 'token']], [b, ['token', 'old']]])) {
    test(`LL1-F-006: to ${to === 'hifi' ? 'Hi-Fi' : 'Lo-Fi'}, ${back} back, a Token added during the switch, ${order.join(', ')}: no sheet until all are ready, then complete`, { skip: SKIP }, async () => {
      await sheetSwitch(to, back, order);
    });
  }
}

test('LL1-F-006: a Replace import during the switch drops a card still waiting for its new drawing and adds one whose first drawing is held: no sheet until the new deck is ready, then complete', { skip: SKIP }, async () => {
  const f = SHEET_SWITCH.hifi;
  const XYZ_M = M('Card-xyz.webp');
  const EFFECT_M = M('Card-effect.webp');
  const [X, B] = [88990051, 88990052];
  await open(gated(f.old, f.back, XYZ_M, EFFECT_M));
  await watchPage();
  await seed(card(X, 'xyz', 'XYZ Monster'), card(B, 'effect', 'Effect Monster'));
  // A custom card (a Replace keeps it) and an imported one (a Replace drops it), drawn in Lo-Fi
  await page.eval('__h.addCustom("normal")');
  await importCards([X]);
  await importEnded('the first import');
  await page.waitFor('__h.tiles().length === 2 && __h.tiles().every((c) => c.width === 813)', 10000, 'both drawn');
  await page.eval('__h.setBack("og"); __h.setView("print")');
  await sheetsMatch(OG, 'the first sheets');
  const [s0, sp0] = await sheetState();
  await toggle();
  await waiting(f.old);
  await waiting(XYZ_M);
  await waiting(f.back);
  // Replace: the imported card goes (its Hi-Fi drawing still waits); the new one waits for its first
  await importCards([B], { replace: true });
  await waiting(EFFECT_M);
  const stays = async (what) => {
    await settle(page, { which: 'sheets' });
    assert.deepEqual(await sheetState(), [s0, sp0], `the last whole sheets stay, undrawn, ${what}`);
  };
  await stays('after the Replace');
  answer(f.old);
  await until(() => served(f.old) === 1, 'the kept card\'s master sent');
  await stays('with the back and the new card held');
  answer(f.back);
  await until(() => served(f.back) === 1, 'the back sent');
  await stays('with the new card held');
  answer(EFFECT_M);
  await importEnded('the Replace import');
  await page.waitFor('__h.tiles().length === 2 && __h.tiles().every((c) => c.width === 813)', 10000, 'the new deck drawn');
  const final = await sheetsMatch(OG_MASTER, 'the sheets of the new deck');
  assert.equal(final.slots.filter((x) => x.kind === 'front').length, 2);
  assert.equal(final.slots.filter((x) => x.kind === 'back').length, 2);
  const [s1, sp1] = await sheetState();
  assert.ok(sp1.every((n) => n > sp0[0]), 'drawn again');
  const p1 = await page.eval('__h.paints()');
  // The dropped card's master, late: nothing changes
  answer(XYZ_M);
  await until(() => served(XYZ_M) === 1, 'the dropped card\'s master sent');
  await settle(page, { which: 'sheets' });
  assert.deepEqual(await sheetState(), [s1, sp1], 'nothing drawn after the late master');
  assert.deepEqual(await page.eval('__h.paints()'), p1);
  assert.deepEqual(page.errors, []);
});

test('LL1-F-006: a Token added just before the switch to Hi-Fi, its first drawing still under way: no sheet until all are ready', { skip: SKIP }, async () => {
  await sheetSwitch('hifi', 'og', ['old', 'back', 'token'], { append: 'before' });
});

test('LL1-F-006: the pending card removed, or given a new model, during the switch: the sheets wait for nothing more; its late file changes nothing', { skip: SKIP }, async () => {
  // Removed
  const f = SHEET_SWITCH.hifi;
  await sheetsBeforeSwitch('hifi', 'og', gated(f.old, f.token, f.back));
  let [s0, sp0] = await sheetState();
  await toggle();
  await addToken();
  await waiting(f.token);
  answer(f.old);
  answer(f.back);
  await page.waitFor('__h.paints()[0] > 1', 20000, 'the card drawn in Hi-Fi');
  await until(() => served(f.back) === 1, 'the back sent');
  await settle(page, { which: 'sheets' });
  assert.deepEqual(await sheetState(), [s0, sp0], 'the last whole sheets stay while the Token is held');
  await removeTile(1);
  await sheetsMatch(OG_MASTER, 'the sheets of the card left');
  let [s1, sp1] = await sheetState();
  let p1 = await page.eval('__h.paints()');
  answer(f.token);
  await until(() => served(f.token) === 1, 'the Token master sent');
  await settle(page, { which: 'sheets' });
  assert.deepEqual(await sheetState(), [s1, sp1], 'nothing drawn after the late file');
  assert.deepEqual(await page.eval('__h.paints()'), p1);

  // A new model: a Ritual added during the switch (its master held), then made a Normal
  const RITUAL = M('Card-ritual.webp');
  await sheetsBeforeSwitch('hifi', 'og', gated(f.old, f.back, RITUAL));
  [s0, sp0] = await sheetState();
  await toggle();
  await page.eval('__h.addCustom("ritual")');
  await waiting(RITUAL);
  answer(f.old);
  answer(f.back);
  await page.waitFor('__h.paints()[0] > 1', 20000, 'the card drawn in Hi-Fi');
  await until(() => served(f.back) === 1, 'the back sent');
  await settle(page, { which: 'sheets' });
  assert.deepEqual(await sheetState(), [s0, sp0], 'the last whole sheets stay while the Ritual is held');
  await page.eval('__h.setView("cards")');
  await openEditor(1);
  await setType('normal');
  await page.eval(`document.getElementById('card-edit-save-btn').click()`);
  await page.waitFor('__h.paints()[1] > 0', 20000, 'the card drawn as a Normal');
  await page.eval('__h.setView("print")');
  const final = await sheetsMatch(OG_MASTER, 'the sheets with the new model');
  assert.equal(final.slots.filter((x) => x.kind === 'front').length, 2);
  [s1, sp1] = await sheetState();
  p1 = await page.eval('__h.paints()');
  answer(RITUAL);
  await until(() => served(RITUAL) >= 1, 'the Ritual master sent');
  await settle(page, { which: 'sheets' });
  assert.deepEqual(await sheetState(), [s1, sp1], 'nothing drawn after the late file');
  assert.deepEqual(await page.eval('__h.paints()'), p1);
  assert.deepEqual(page.errors, []);
});

test('LL1-F-006: the pending card\'s current master fails during the switch: one recovery, then complete Lo-Fi sheets', { skip: SKIP }, async () => {
  const f = SHEET_SWITCH.hifi;
  await sheetsBeforeSwitch('hifi', 'og', gated(f.old, f.token, f.back));
  const [s0, sp0] = await sheetState();
  await toggle();
  await addToken();
  await waiting(f.token);
  answer(f.old);
  answer(f.back);
  await page.waitFor('__h.paints()[0] > 1', 20000, 'the card drawn in Hi-Fi');
  await until(() => served(f.back) === 1, 'the back sent');
  await settle(page, { which: 'sheets' });
  assert.deepEqual(await sheetState(), [s0, sp0], 'the last whole sheets stay while the Token is held');
  await failNow(f.token);
  await page.waitFor('__h.group().hidden', 10000, 'the switch to go');
  await page.waitFor('__h.tiles().every((c) => c.width === 813)', 20000, 'both drawn');
  const final = await sheetsMatch(OG, 'complete Lo-Fi sheets');
  assert.equal(final.slots.filter((x) => x.kind === 'front').length, 2);
  assert.equal(await warnings(), 1);
  await page.eval('__h.snap("now")');
  assert.equal((await page.eval('__h.cmp("lofi", "now")'))[0], 0, 'the card in Lo-Fi');
  assert.deepEqual(page.errors, []);
});

test('LL1-F-006: switched back to Lo-Fi before anything arrives: complete Lo-Fi sheets at once; the late masters change nothing', { skip: SKIP }, async () => {
  const f = SHEET_SWITCH.hifi;
  await sheetsBeforeSwitch('hifi', 'og', gated(f.old, f.token, f.back));
  await toggle();
  await addToken();
  await waiting(f.old);
  await waiting(f.token);
  await waiting(f.back);
  assert.equal(await toggle(), false);
  const final = await sheetsMatch(OG, 'complete Lo-Fi sheets while every master is held');
  assert.equal(final.slots.filter((x) => x.kind === 'front').length, 2);
  await settle(page, { which: 'sheets' });
  const [s1, sp1] = await sheetState();
  const p1 = await page.eval('__h.paints()');
  for (const r of [f.old, f.token, f.back]) answer(r);
  await until(() => served(f.old) + served(f.token) + served(f.back) === 3, 'the masters sent');
  await settle(page, { which: 'sheets' });
  assert.deepEqual(await sheetState(), [s1, sp1], 'nothing drawn after the late masters');
  assert.deepEqual(await page.eval('__h.paints()'), p1);
  assert.equal(await page.eval('__h.switchEl().checked'), false);
  assert.deepEqual(page.errors, []);
});

test('LL1-F-006 control: an ordinary append with no switch still fills in the sheets while the new card is drawn', { skip: SKIP }, async () => {
  const TOKEN = STD('Card-token.webp');
  await open(gated(TOKEN));
  await page.eval('__h.addCustom("normal")');
  await settle(page);
  await page.eval('__h.setBack("og"); __h.setView("print")');
  await sheetsMatch(OG, 'the first sheets');
  const [, sp0] = await sheetState();
  await addToken();
  await waiting(TOKEN);
  await page.waitFor(`__h.sheets()[0].__paints > ${sp0[0]}`, 10000, 'the sheets drawn with the new card still blank');
  assert.equal(await page.eval('__h.tiles()[1].width'), 300, 'the new card not drawn yet');
  answer(TOKEN);
  const final = await sheetsMatch(OG, 'the sheets with the new card');
  assert.equal(final.slots.filter((x) => x.kind === 'front').length, 2);
  assert.deepEqual(page.errors, []);
});

// LL1-F-007: an import ends once the cards it added show their latest drawing (or have left the
// deck): a master only a drawing left behind waits for holds nothing up, and its late answer
// changes nothing. Work still current keeps it running.
const NORMAL_M = M('Card-normal.webp');
// The photos (image object URLs) alive now, and which of `photos` have been let go of since
const livePhotos = () => page.eval(`Object.keys(window.__objectUrls).filter((u) => /^image\\//.test(window.__objectUrls[u]) && !window.__revoked.includes(u))`);
const photosLetGo = (photos) => page.eval(`${JSON.stringify(photos)}.filter((u) => window.__revoked.includes(u))`);
const LINK_STD = STD('link frames/link-2/Card-link-BL-BR.webp');
const IDS = { a: 88990041, b: 88990042, c: 88990043, link: 88990044, d: 88990045 };
const RITUAL_M = M('Card-ritual.webp');
const linkCard = (id) => card(id, 'link', 'Link Monster', { linkval: 2, linkmarkers: ['Bottom-Left', 'Bottom-Right'], level: undefined, def: undefined });

/** Waits for Load, Clear and Export PDF to be free again (the import ended), with a deadline. */
async function importEnded(what, ms = 10000) {
  const end = Date.now() + ms;
  let c;
  while (Date.now() < end) {
    c = await controls();
    if (c.load && !c.busy && c.pdf && c.clear) return c;
    await sleep(50);
  }
  assert.fail(`${what}: the import still holds the controls after ${ms} ms (${JSON.stringify(c)})`);
}
const stillBusy = async (what) => {
  await settle(page);
  const c = await controls();
  assert.deepEqual([c.load, c.busy, c.pdf], [false, true, false], `${what}: the import is still running`);
};

/** After a late answer for a drawing left behind: nothing drawn, said, switched or saved. */
async function lateChangesNothing(before, what) {
  await settle(page);
  const now = await look();
  assert.deepEqual(now.paints, before.paints, `${what}: no tile drawn`);
  assert.deepEqual(now.status, before.status, `${what}: the status line is as it was`);
  assert.equal(await warnings(), 0, `${what}: no warning`);
  assert.deepEqual([now.shown, now.on], [before.shown, before.on], `${what}: the switch as it was`);
  assert.equal(now.writes, before.writes, `${what}: no settings saved`);
}

async function importScene(rules) {
  await open(rules);
  await watchPage();
  await seed(card(IDS.a, 'normal', 'Normal Monster'), card(IDS.b, 'normal', 'Normal Monster'), card(IDS.c, 'effect', 'Effect Monster'),
    linkCard(IDS.link), card(IDS.d, 'ritual', 'Ritual Monster'));
}

for (const replace of [false, true]) {
  const kind = replace ? 'Replace' : 'Append';
  test(`LL1-F-007: ${kind} import: the master of a drawing left behind by the switch to Lo-Fi holds nothing up; its late failure, or late arrival, changes nothing`, { skip: SKIP }, async () => {
    await importScene(gated(NORMAL_M, RITUAL_M));
    if (replace) {
      // A card the Replace import drops
      await importCards([IDS.c]);
      await importEnded('the first import');
    }
    assert.equal(await toggle(), true);
    await settle(page);
    // Each round its own master (one that arrived is kept by the page)
    for (const [round, id, master, ok] of [[1, IDS.a, NORMAL_M, !replace], [2, IDS.d, RITUAL_M, replace]]) {
      await importCards([id], { replace });
      await waiting(master);
      await stillBusy(`${kind} ${round}, its master held`);
      const p = await page.eval('__h.paints()');
      assert.equal(await toggle(), false);
      // The Lo-Fi drawing replaces it: the import ends with the master still held
      const c = await importEnded(`${kind} ${round}`);
      assert.equal(srv.held(master), 1, 'the master is still held');
      const summary = await words('loadedSummary', { unique: await page.eval('__h.tiles().length'), copies: await page.eval('__h.tiles().length') });
      assert.equal((await look()).status.text, summary, 'the import said it is ready');
      assert.ok(c.load);
      await page.waitFor(`__h.tiles().every((c, i) => c.width === 813 && __h.paints()[i] >= ${JSON.stringify(p)}[i])`, 10000, 'every tile drawn');
      const before = await look();
      if (ok) {
        answer(master);
        await until(() => served(master) === 1, 'the master sent');
      } else await failNow(master);
      await lateChangesNothing(before, `${kind} ${round}, late ${ok ? 'arrival' : 'failure'}`);
      if (replace) assert.equal(await page.eval('__h.tiles().length'), 1, 'Replace kept only the new card');
      if (round === 1) {
        // On again for round 2: the first card is drawn in Hi-Fi (its master served now)
        if (!ok) srv.rules.delete(master);
        assert.equal(await toggle(), true);
        await settle(page);
      }
    }
    assert.deepEqual(page.errors, []);
  });
}

test('LL1-F-007: the import waits for current work: a slower Lo-Fi drawing, another card still drawing; then ends with the old masters still held', { skip: SKIP }, async () => {
  // The Lo-Fi drawing that replaces the Hi-Fi one is the slower: busy until it ends
  await importScene(gated(LINK, LINK_STD, NORMAL_M));
  assert.equal(await toggle(), true);
  await importCards([IDS.link]);
  await waiting(LINK);
  assert.equal(await toggle(), false);
  await waiting(LINK_STD);
  answer(LINK);
  await until(() => served(LINK) === 1, 'the old master sent');
  await stillBusy('the Lo-Fi drawing held');
  answer(LINK_STD);
  await importEnded('the Lo-Fi drawing done');
  await page.waitFor('__h.tiles()[0].width === 813', 10000, 'the Link drawn');

  // Two cards: the first one's master left behind and held, the second one's current Lo-Fi
  // drawing held: busy until that ends, then free with the master still held
  await importScene(gated(NORMAL_M, LINK, LINK_STD));
  assert.equal(await toggle(), true);
  await importCards([IDS.a, IDS.link]);
  await waiting(NORMAL_M);
  await waiting(LINK);
  assert.equal(await toggle(), false);
  await waiting(LINK_STD);
  await page.waitFor('__h.tiles()[0].width === 813', 10000, 'the first card drawn in Lo-Fi');
  await stillBusy('the second card still drawing');
  answer(LINK_STD);
  await importEnded('both drawn');
  assert.deepEqual([srv.held(NORMAL_M), srv.held(LINK)], [1, 1], 'both masters are still held');
  const before = await look();
  answer(NORMAL_M);
  await until(() => served(NORMAL_M) === 1, 'the master sent');
  await lateChangesNothing(before, 'late master');
  assert.deepEqual(page.errors, []);
});

test('LL1-F-007: a card removed while its master is held ends the import; the late failure changes nothing', { skip: SKIP }, async () => {
  await importScene(gated(NORMAL_M));
  await page.eval('__h.addCustom("spell")');
  assert.equal(await toggle(), true);
  await settle(page);
  await importCards([IDS.a]);
  await waiting(NORMAL_M);
  await stillBusy('its master held');
  await removeTile(1);
  await importEnded('the card removed');
  assert.equal(srv.held(NORMAL_M), 1);
  const before = await look();
  await failNow(NORMAL_M);
  await lateChangesNothing(before, 'late failure of the removed card');
  assert.equal(await page.eval('__h.switchEl().checked'), true, 'Hi-Fi kept');
  assert.deepEqual(page.errors, []);
});

test('LL1-F-007 control: an import whose own Hi-Fi master is held, with no switch, waits for it', { skip: SKIP }, async () => {
  await importScene(gated(NORMAL_M));
  assert.equal(await toggle(), true);
  await importCards([IDS.a]);
  await waiting(NORMAL_M);
  await stillBusy('its master held');
  answer(NORMAL_M);
  await importEnded('the master sent');
  await page.waitFor('__h.tiles()[0].width === 813', 10000, 'drawn in Hi-Fi');
  assert.deepEqual(page.errors, []);
});

test('LL1-F-007: a PDF clicked in Hi-Fi waits for the master an import left behind and is made with it; a photo shown is not let go of', { skip: SKIP }, async () => {
  await importScene(gated(NORMAL_M, M('Card-fusion.webp')));
  // A Fusion with a photo, its Hi-Fi drawing held, then left behind
  await page.eval(`__h.addCustom('fusion', async () => __h.setPhoto('card-edit-art-input'))`);
  await settle(page);
  await page.eval('__h.snap("lofi")');
  assert.equal(await toggle(), true);
  await waiting(M('Card-fusion.webp'));
  await importCards([IDS.a]);
  await waiting(NORMAL_M);
  assert.equal(await toggle(), false);
  await importEnded('both left behind');
  await settle(page);
  const photos = await livePhotos();
  assert.ok(photos.length >= 1, 'the photo shown');
  let before = await look();
  answer(M('Card-fusion.webp'));
  await until(() => served(M('Card-fusion.webp')) === 1, 'the Fusion master sent');
  await lateChangesNothing(before, 'late Fusion master');
  assert.deepEqual(await photosLetGo(photos), [], 'the photo shown is not let go of');
  // Hi-Fi again: the Fusion is drawn with its photo (the artwork window as in Lo-Fi)
  assert.equal(await toggle(), true);
  await page.waitFor(`__h.paints()[0] > ${before.paints[0]}`, 10000, 'the Fusion drawn in Hi-Fi');
  await page.eval('__h.snap("hifi")');
  const art = await page.eval('__h.cmp("lofi", "hifi", [250, 330, 560, 640])[0]');
  assert.ok(art < 3, `the photo still shows (artwork window differs by ${art})`);
  // The imported card's drawing shares the held master; a PDF clicked now (in Hi-Fi) waits for it
  await page.eval('window.__export = __h.exportPdf(), true');
  await page.waitFor(`document.getElementById('export-pdf-btn').getAttribute('aria-busy') === 'true'`, 5000, 'the PDF started');
  assert.equal(srv.held(NORMAL_M), 1);
  answer(NORMAL_M);
  const st = await page.eval('window.__export');
  assert.equal(st.cls, 'status-message status-success', st.text);
  await settle(page);
  const rec = await page.eval('__h.pdfRecord()');
  assert.ok(rec.saved);
  assert.deepEqual(rec.pages[0].map((im) => im.hash), await page.eval('__h.hashes()'), 'its fronts are the Hi-Fi tiles');
  assert.equal(await warnings(), 0);
  assert.deepEqual(await photosLetGo(photos), [], 'the photo shown is not let go of');
  assert.deepEqual(page.errors, []);
});
