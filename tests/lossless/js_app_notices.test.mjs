// The status line when the messages that must be seen meet other work (LL1-F-002 … LL1-F-005): a
// PDF that failed (CL-Q09) and Hi-Fi switched off because a file the cards shown needed failed
// (P02, QA01), with a language refresh, an import and Refetch Token Stats running at the same
// time. Headless Chrome over CDP, the app on a static subpath that answers like the local server:
// every request the page makes is paused before it is sent (CDP Fetch). The app's own files go on
// to the test server; /api/* and the card service are answered here, from fixtures, or held until
// a test answers them; anything else fails. Nothing leaves the machine. The expected words are
// read from the page's own dictionary (js/i18n.js) in the language that should show them.
//   node --test tests/lossless/js_app_notices.test.mjs
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';

import { findChrome, launchChrome, settle, sleep, startApp } from './_app_harness.mjs';

const SKIP = findChrome() ? false : 'Chrome or Chromium not found (set CHROME)';

// The card in the deck (read from the page's own card cache) and a passcode the service does not know
const CARD = {
  id: 88990011, name: 'Fixture', type: 'Effect Monster', frameType: 'effect', attribute: 'DARK', race: 'Dragon',
  desc: 'Test', level: 4, atk: 100, def: 200, card_images: [{ id: 88990011, image_url: '', image_url_small: '', image_url_cropped: '' }],
};
const MISSING = 99999991;
// The master the card's tile needs in Hi-Fi: failing it is a live viewing failure
const VIEW = 'lossless%20frames/Card-effect.webp';

let app;
let page;
let local;
// Requests a test holds: { match, req, seen }
let holds = [];
const external = new Set();

before(async () => {
  if (SKIP) return;
  app = await startApp({ launch: () => launchChrome({ blockExternal: false }) });
  ({ page } = app);
  local = new URL(app.srv.base).origin + '/';
  page.on('Fetch.requestPaused', (p) => onRequest(p).catch(() => {}));
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
}, { timeout: 60000 });

after(async () => {
  await app?.close();
});

const json = (status, body) => ({ status, body: JSON.stringify(body), type: 'application/json' });
function fulfil(requestId, { status = 200, body = '', type = 'text/plain' }) {
  return page.send('Fetch.fulfillRequest', {
    requestId, responseCode: status,
    responseHeaders: [{ name: 'Content-Type', value: type }, { name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Cache-Control', value: 'no-store' }],
    body: Buffer.from(body).toString('base64'),
  });
}

// The local server's answers: health (API 2, with the pack), a text fit check that fits, a PDF
function serverAnswer(u, postData) {
  if (u.pathname === '/api/health') return json(200, { status: 'ok', api: 2, engine: 'python-pillow-reportlab', losslessAssets: true });
  if (u.pathname === '/api/measure-text') {
    const { models } = JSON.parse(postData || '{}');
    return json(200, { results: (models ?? []).map(() => [{ key: 'desc', size: 10, tight: false, lines: 2, lost: 0, omitted: 0 }]) });
  }
  if (u.pathname === '/api/export-pdf') return { status: 200, body: '%PDF-1.4\n%%EOF\n', type: 'application/pdf' };
  return { status: 404 };
}

// The card service: the deck's card by passcode, in any language; nothing else
function serviceAnswer(u) {
  if (u.searchParams.has('type')) return json(200, { data: [] });
  const ids = u.searchParams.get('id')?.split(',') ?? [];
  return ids.includes(String(CARD.id)) ? json(200, { data: [CARD] }) : json(400, { error: 'No card matching your query was found in the database.' });
}

async function onRequest(p) {
  const url = p.request.url;
  const h = holds.find((x) => !x.req && x.match(url));
  if (h) {
    h.req = p.requestId;
    h.hit();
    return;
  }
  const u = new URL(url);
  if (url.startsWith(local)) {
    if (u.pathname.startsWith('/api/')) return fulfil(p.requestId, serverAnswer(u, p.request.postData));
    return page.send('Fetch.continueRequest', { requestId: p.requestId });
  }
  external.add(u.host);
  if (u.hostname === 'db.ygoprodeck.com') return fulfil(p.requestId, serviceAnswer(u));
  return page.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' });
}

/** Holds the next request whose URL matches, until the test answers it. */
function hold(match, what) {
  const h = { match, what, req: null };
  h.seen = new Promise((r) => (h.hit = r));
  holds.push(h);
  return h;
}
async function arrived(h) {
  const t = sleep(15000).then(() => 'late');
  if ((await Promise.race([h.seen, t])) === 'late') throw new Error(`never asked for: ${h.what}`);
}
const failReq = (h) => page.send('Fetch.failRequest', { requestId: h.req, errorReason: 'Failed' });
const respond = (h, a) => fulfil(h.req, a);
const service = (pred) => (u) => u.includes('db.ygoprodeck.com') && pred(u);
const fitHold = () => hold((u) => u.endsWith('/api/measure-text'), 'the text fit check');
const exportHold = () => hold((u) => u.endsWith('/api/export-pdf'), 'the PDF');
const viewHold = () => hold((u) => u.startsWith(local) && u.includes(VIEW), 'the Effect master');
const langHold = (lang) => hold(service((u) => u.includes(`language=${lang}`)), `the ${lang} lookup`);
const importHold = () => hold(service((u) => u.includes(`id=${MISSING}`)), 'the import lookup');
const refetchHold = () => hold(service((u) => u.includes('type=Token')), 'Refetch Token Stats');

/**
 * A fresh page with the card loaded and drawn in Lo-Fi, watched: every write of the status line
 * (its text and class), settings saved and downloads.
 */
async function openDeck() {
  holds = [];
  await page.eval(`location.origin === ${JSON.stringify(new URL(app.srv.base).origin)} && localStorage.clear()`).catch(() => {});
  await page.goto(app.srv.base);
  await page.waitFor('!__h.group().hidden', 20000, 'the switch to show');
  await page.eval(`(() => {
    localStorage.setItem('ygopro_en_${CARD.id}', ${JSON.stringify(JSON.stringify(CARD))});
    document.querySelector('input[name="art-pref"][value="standard"]').click();
    window.__settingsWrites = 0;
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === 'gprx_settings') window.__settingsWrites++;
      return set.call(this, k, v);
    };
    return true;
  })()`);
  await load(CARD.id);
  await page.waitFor(`document.querySelectorAll('#preview-grid .proxy-card-item').length === 1 && !document.getElementById('load-deck-btn').disabled`,
    10000, 'the card loaded');
  await settle(page);
  await page.eval(`(() => {
    window.__statusWrites = [];
    const el = document.getElementById('status-message');
    new MutationObserver(() => window.__statusWrites.push({ text: el.textContent, cls: el.className }))
      .observe(el, { childList: true, attributes: true, attributeFilter: ['class'] });
    return true;
  })()`);
}

const load = (input, { replace = false } = {}) => page.eval(`(() => {
  document.getElementById('deck-input').value = ${JSON.stringify(String(input))};
  document.getElementById('replace-list-toggle').checked = ${replace};
  document.getElementById('load-deck-btn').click();
  return true;
})()`);
const setLang = (lang) => page.eval(`(() => { const s = document.getElementById('lang-select'); s.value = ${JSON.stringify(lang)};
  s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const clickExport = () => page.eval(`document.getElementById('export-pdf-btn').click(), true`);
const exportEnded = () => page.waitFor(`document.getElementById('export-pdf-btn').getAttribute('aria-busy') !== 'true'`, 10000, 'the PDF ended');
const status = () => page.eval('__h.status()');
const toggle = () => page.eval('__h.switchEl().click(), __h.switchEl().checked');
const fallback = () => page.waitFor('__h.group().hidden', 10000, 'the switch to Lo-Fi');
const idle = () => page.waitFor(`!document.getElementById('load-deck-btn').disabled`, 10000, 'Load free again');
const downloads = () => page.eval('window.__anchorDownloads || 0');

/** An approved text in `lang` (the page's language when null). */
const words = (key, params = {}, lang = null) => page.eval(`import(new URL('js/i18n.js', document.baseURI).href)
  .then(({ t }) => t(${lang ? JSON.stringify(lang) : `document.getElementById('lang-select').value`}, ${JSON.stringify(key)}, ${JSON.stringify(params)}))`);

/** A live viewing failure: Hi-Fi on, the card's master failed while it is the drawing shown. */
async function viewFails() {
  const v = viewHold();
  assert.equal(await toggle(), true);
  await arrived(v);
  await failReq(v);
  await fallback();
}

/**
 * How often each of `parts` is in `text` (longer parts first, so a message inside a longer one is
 * not counted twice), and what is left once they are taken out.
 */
function partsOf(text, parts) {
  let rest = text;
  const counts = new Map();
  for (const p of [...new Set(parts)].sort((a, b) => b.length - a.length)) {
    counts.set(p, rest.split(p).length - 1);
    rest = rest.split(p).join('\u0001');
  }
  return { counts, rest: rest.replace(/\u0001/g, '').trim() };
}

/**
 * Waits, with a deadline, until the status line holds each of `parts` exactly once and nothing
 * else (when `only`), in class `cls`; then checks it stays so while the page is quiet.
 */
async function lineShows(parts, cls, what, { only = true, ms = 6000 } = {}) {
  const ok = (s) => {
    const { counts, rest } = partsOf(s.text, parts);
    return [...counts.values()].every((n) => n === 1) && (!only || rest === '') && s.cls === `status-message status-${cls}`;
  };
  const end = Date.now() + ms;
  let s;
  while (Date.now() < end) {
    s = await status();
    if (ok(s)) break;
    await sleep(100);
  }
  const { counts, rest } = partsOf(s.text, parts);
  const seen = [...counts].map(([p, n]) => `${n}× "${p.slice(0, 50)}…"`).join(', ');
  assert.ok(ok(s), `${what}: the line is "${s.text}" (${s.cls}): ${seen}${only && rest ? `; also "${rest}"` : ''}`);
  await settle(page);
  assert.deepEqual(await status(), s, `${what}: and stays so`);
  return s;
}

const noPdf = async (writes0, what) => {
  assert.equal(await downloads(), 0, `${what}: no download`);
  assert.equal(await page.eval('window.__settingsWrites'), writes0, `${what}: no settings saved`);
};

// LL1-F-002: a failed PDF and a live switch to Lo-Fi outside an import: both said, once each,
// with the retry guidance, as an error, and the language result that belongs to them after them

for (const lang of [null, 'fr']) {
  for (const order of ['PDF first', 'switch first']) {
    test(`LL1-F-002: a PDF fit check failure and a live switch to Lo-Fi, ${order}${lang ? ', a French refresh pending' : ''}: both said once, as an error`, { skip: SKIP }, async () => {
      await openDeck();
      const writes0 = await page.eval('window.__settingsWrites');
      const fit = fitHold();
      await clickExport();
      await arrived(fit);
      let fr = null;
      if (lang) {
        fr = langHold(lang);
        await setLang(lang);
        await arrived(fr);
      }
      const v = viewHold();
      assert.equal(await toggle(), true);
      await arrived(v);
      if (order === 'PDF first') {
        await respond(fit, { status: 503 });
        await exportEnded();
        await failReq(v);
        await fallback();
      } else {
        await failReq(v);
        await fallback();
        await respond(fit, { status: 503 });
        await exportEnded();
      }
      const parts = [await words('fitCheckFailed', {}, lang), await words('losslessUnavailable', {}, lang)];
      if (fr) {
        await respond(fr, json(400, {}));
        await idle();
        parts.push(await words('errorNotTranslated', { cards: CARD.name }, lang));
      }
      await lineShows(parts, 'error', `${order}${lang ? ' with French' : ''}`);
      await noPdf(writes0, order);
      assert.deepEqual(page.errors.filter((e) => !/TextFitCheckError|Server text measure|LosslessAsset/.test(e)), []);
    });
  }
}

test('LL1-F-002: a switch to Lo-Fi, then a Hi-Fi PDF the server refuses for the pack (409): both distinct events said once', { skip: SKIP }, async () => {
  await openDeck();
  const writes0 = await page.eval('window.__settingsWrites');
  const exp = exportHold();
  const v = viewHold();
  assert.equal(await toggle(), true);
  await arrived(v);
  // The PDF is clicked in Hi-Fi; the tile's master fails while the server makes it
  await clickExport();
  await arrived(exp);
  await failReq(v);
  await fallback();
  await respond(exp, json(409, { detail: { code: 'lossless_assets_unavailable', message: 'pack incomplete' } }));
  await exportEnded();
  await lineShows([await words('losslessUnavailable'), await words('losslessExportFailed')], 'error', 'switch, then 409');
  await noPdf(writes0, '409');
});

for (const order of ['PDF first', 'switch first']) {
  test(`LL1-F-002: a PDF that fails (500) and a live switch to Lo-Fi, ${order}: both said once, as an error`, { skip: SKIP }, async () => {
    await openDeck();
    const writes0 = await page.eval('window.__settingsWrites');
    const exp = exportHold();
    await clickExport();
    await arrived(exp);
    const v = viewHold();
    assert.equal(await toggle(), true);
    await arrived(v);
    if (order === 'PDF first') {
      await respond(exp, { status: 500, body: 'boom' });
      await exportEnded();
      await failReq(v);
      await fallback();
    } else {
      await failReq(v);
      await fallback();
      await respond(exp, { status: 500, body: 'boom' });
      await exportEnded();
    }
    await lineShows([await words('errorGeneric', { msg: 'Server PDF error (500): boom' }), await words('losslessUnavailable')], 'error', `500, ${order}`);
    await noPdf(writes0, `500, ${order}`);
  });
}

test('LL1-F-002 control: a Hi-Fi PDF refused for the pack (409) says so once; its own words explain the switch, no second warning', { skip: SKIP }, async () => {
  await openDeck();
  assert.equal(await toggle(), true);
  await settle(page);
  const exp = exportHold();
  await clickExport();
  await arrived(exp);
  await respond(exp, json(409, { detail: { code: 'lossless_assets_unavailable', message: 'pack incomplete' } }));
  await exportEnded();
  await lineShows([await words('losslessExportFailed')], 'error', '409 alone');
  assert.equal(await page.eval('__h.group().hidden'), true, 'switched to Lo-Fi');
});

test('LL1-F-002 controls: one notice with a French refresh pending: the notice, then the language result', { skip: SKIP }, async () => {
  // A PDF failure alone
  await openDeck();
  const fit = fitHold();
  await clickExport();
  await arrived(fit);
  let fr = langHold('fr');
  await setLang('fr');
  await arrived(fr);
  await respond(fit, { status: 503 });
  await exportEnded();
  await respond(fr, json(400, {}));
  await idle();
  await lineShows([await words('fitCheckFailed', {}, 'fr'), await words('errorNotTranslated', { cards: CARD.name }, 'fr')], 'error', 'PDF alone');
  // A switch to Lo-Fi alone
  await openDeck();
  fr = langHold('fr');
  await setLang('fr');
  await arrived(fr);
  await viewFails();
  await respond(fr, json(400, {}));
  await idle();
  await lineShows([await words('losslessUnavailable', {}, 'fr'), await words('errorNotTranslated', { cards: CARD.name }, 'fr')], 'warn', 'switch alone');
});

test('LL1-F-002: after both notices, Export again makes the PDF and says only that; the next action says only its own', { skip: SKIP }, async () => {
  await openDeck();
  const writes0 = await page.eval('window.__settingsWrites');
  const fit = fitHold();
  await clickExport();
  await arrived(fit);
  await respond(fit, { status: 503 });
  await exportEnded();
  await viewFails();
  await lineShows([await words('fitCheckFailed'), await words('losslessUnavailable')], 'error', 'both');
  await noPdf(writes0, 'both');
  // Again, by hand: made (in Lo-Fi), and only that is said
  await clickExport();
  await exportEnded();
  await lineShows([await words('exportPdfDone')], 'success', 'the retry');
  assert.equal(await downloads(), 1, 'one download');
  // The next action, unrelated: only its own words
  await load('');
  await lineShows([await words('errorEmptyInput')], 'error', 'the next action');
});

// LL1-F-003: a language refresh started during an import ends after it: what the import had to
// say, a switch to Lo-Fi or a failed PDF among it, stays with its class, and the language result
// is added once

/**
 * An import of an unknown passcode held at its lookup; a French refresh starts (its lookup held);
 * then `during` runs (after the language change, so what it says is in French from the start and
 * the first display in the language chosen, LL1-F-005, plays no part); the import ends, then the
 * refresh is answered with `frAnswer`.
 */
async function importThenFrench(during, frAnswer, beforeImport = async () => {}) {
  await openDeck();
  await beforeImport();
  const imp = importHold();
  await load(MISSING);
  await arrived(imp);
  const fr = langHold('fr');
  await setLang('fr');
  await arrived(fr);
  await during();
  await respond(imp, json(400, {}));
  const summary = await words('loadedSummary', { unique: 1, copies: 1 }, 'fr');
  await page.waitFor(`__h.status().text.includes(${JSON.stringify(summary)})`, 8000, 'the import summary');
  const atImportEnd = await status();
  await respond(fr, frAnswer);
  await idle();
  return { summary, notFound: await words('errorNotFound', { cards: String(MISSING) }, 'fr'), atImportEnd };
}

test('LL1-F-003: a French refresh that ends after the import, untranslated: the switch to Lo-Fi stays, the result is added once', { skip: SKIP }, async () => {
  const { summary, notFound } = await importThenFrench(viewFails, json(400, {}));
  await lineShows([summary, notFound, await words('losslessUnavailable', {}, 'fr'), await words('errorNotTranslated', { cards: CARD.name }, 'fr')],
    'warn', 'untranslated');
});

test('LL1-F-003: a French refresh that ends after the import with a service failure: the switch to Lo-Fi stays, the failure is added as an error', { skip: SKIP }, async () => {
  await importThenFrench(viewFails, { status: 503, body: 'down' });
  const s = await status();
  const prefix = (await words('errorGeneric', { msg: '\u0002' }, 'fr')).split('\u0002')[0];
  const { counts } = partsOf(s.text, [await words('losslessUnavailable', {}, 'fr'), prefix]);
  assert.deepEqual([...counts.values()], [1, 1].slice(0, counts.size), `the warning and the failure once each: "${s.text}"`);
  assert.equal(s.cls, 'status-message status-error');
});

test('LL1-F-003: a PDF that failed during the import stays an error, with its retry guidance, when a French refresh ends after it', { skip: SKIP }, async () => {
  // Export PDF is clicked first (an import cannot start one), and fails while the import runs
  let fit;
  const { summary, notFound } = await importThenFrench(async () => {
    await respond(fit, { status: 503 });
    await exportEnded();
  }, json(400, {}), async () => {
    fit = fitHold();
    await clickExport();
    await arrived(fit);
  });
  await lineShows([summary, notFound, await words('fitCheckFailed', {}, 'fr'), await words('errorNotTranslated', { cards: CARD.name }, 'fr')],
    'error', 'queued PDF error');
  assert.equal(await downloads(), 0);
});

test('LL1-F-003: a French refresh that ends after the import with every card translated adds nothing', { skip: SKIP }, async () => {
  const { summary, notFound } = await importThenFrench(viewFails, json(200, { data: [CARD] }));
  await lineShows([summary, notFound, await words('losslessUnavailable', {}, 'fr')], 'warn', 'clean');
});

test('LL1-F-003: a French refresh left behind by a German one cannot bring its result back', { skip: SKIP }, async () => {
  await openDeck();
  const imp = importHold();
  await load(MISSING);
  await arrived(imp);
  await viewFails();
  const fr = langHold('fr');
  await setLang('fr');
  await arrived(fr);
  await respond(imp, json(400, {}));
  await page.waitFor(`__h.status().text.includes(${JSON.stringify(await words('loadedSummary', { unique: 1, copies: 1 }, 'fr'))})`, 8000, 'the import summary');
  // German, run to the end (the card found), while the French lookup is still held
  await setLang('de');
  await page.waitFor(`document.getElementById('lang-select').value === 'de'`, 5000, 'German');
  await settle(page);
  const before = await status();
  await respond(fr, json(400, {}));
  await idle();
  await settle(page);
  const after = await status();
  assert.deepEqual(after, before, 'the French result changes nothing');
  assert.ok(!after.text.includes(await words('errorNotTranslated', { cards: CARD.name }, 'fr')));
});

test('LL1-F-003 control: a French refresh that ends before the import: summary, language result and switch, each once', { skip: SKIP }, async () => {
  await openDeck();
  const imp = importHold();
  await load(MISSING);
  await arrived(imp);
  const fr = langHold('fr');
  await setLang('fr');
  await arrived(fr);
  await respond(fr, json(400, {}));
  await viewFails();
  await respond(imp, json(400, {}));
  await idle();
  await lineShows([await words('loadedSummary', { unique: 1, copies: 1 }, 'fr'), await words('errorNotFound', { cards: String(MISSING) }, 'fr'),
    await words('losslessUnavailable', {}, 'fr'), await words('errorNotTranslated', { cards: CARD.name }, 'fr')], 'warn', 'language first');
});

// LL1-F-004: Refetch Token Stats takes the status line while an import runs: what the import had
// to say still reaches the line, once, with its summary, Refetch's own result and the graver class

/**
 * An import of an unknown passcode held; Refetch Token Stats `when` ('before' or 'after') the
 * notices are queued by `notices`; Refetch answered with `refetchAnswer` `ends` ('before' or
 * 'after') the import ends.
 */
async function importAndRefetch({ when, ends, notices, refetchAnswer = json(200, { data: [] }), beforeImport = async () => {} }) {
  await openDeck();
  await beforeImport();
  const imp = importHold();
  await load(MISSING);
  await arrived(imp);
  const rf = refetchHold();
  if (when === 'before') {
    await page.eval(`document.getElementById('refetch-token-stats-btn').click(), true`);
    await arrived(rf);
  }
  await notices();
  if (when === 'after') {
    await page.eval(`document.getElementById('refetch-token-stats-btn').click(), true`);
    await arrived(rf);
  }
  if (ends === 'before') await respond(rf, refetchAnswer);
  await settle(page);
  await respond(imp, json(400, {}));
  await idle();
  if (ends === 'after') {
    await settle(page);
    const atDrain = await status();
    await respond(rf, refetchAnswer);
    await settle(page);
    return atDrain;
  }
  return null;
}
const refetchParts = async () => [await words('tokenStatsRefetched', { tokens: 0, updated: 0 }), await words('loadedSummary', { unique: 1, copies: 1 }),
  await words('errorNotFound', { cards: String(MISSING) })];

for (const when of ['before', 'after']) {
  for (const ends of ['before', 'after']) {
    test(`LL1-F-004: Refetch Token Stats started ${when} the switch to Lo-Fi is queued, ending ${ends} the import: the warning is said once, with the summary and Refetch's result`, { skip: SKIP }, async () => {
      const atDrain = await importAndRefetch({ when, ends, notices: viewFails });
      const warn = await words('losslessUnavailable');
      if (atDrain) assert.equal(partsOf(atDrain.text, [warn]).counts.get(warn), 1, `delivered when the import ends: "${atDrain.text}"`);
      const s = await lineShows([...(await refetchParts()), warn], 'warn', `${when}/${ends}`);
      const progress = (await words('loadingStatus', { done: '\u0002', total: '\u0002' })).split('\u0002')[0];
      assert.ok(!s.text.includes(progress), 'no progress replayed');
    });
  }
}

test('LL1-F-004: Refetch Token Stats with a failed PDF and a switch to Lo-Fi queued: both said once, as an error', { skip: SKIP }, async () => {
  let fit;
  await importAndRefetch({
    when: 'before', ends: 'after',
    beforeImport: async () => {
      fit = fitHold();
      await clickExport();
      await arrived(fit);
    },
    notices: async () => {
      await respond(fit, { status: 503 });
      await exportEnded();
      await viewFails();
    },
  });
  await lineShows([...(await refetchParts()), await words('fitCheckFailed'), await words('losslessUnavailable')], 'error', 'both queued');
  assert.equal(await downloads(), 0);
});

test('LL1-F-004: Refetch Token Stats with a switch to Lo-Fi and then a failed PDF queued: both said once, as an error', { skip: SKIP }, async () => {
  let fit;
  await importAndRefetch({
    when: 'before', ends: 'after',
    beforeImport: async () => {
      fit = fitHold();
      await clickExport();
      await arrived(fit);
    },
    notices: async () => {
      await viewFails();
      await respond(fit, { status: 503 });
      await exportEnded();
    },
  });
  await lineShows([...(await refetchParts()), await words('losslessUnavailable'), await words('fitCheckFailed')], 'error', 'both queued, switch first');
  assert.equal(await downloads(), 0);
});

test('LL1-F-004: Refetch Token Stats takes the line, then the Replace import is cancelled at its confirmation: the queued switch warning is still said once', { skip: SKIP }, async () => {
  const OTHER = 77777771;
  await openDeck();
  // A Replace with a card the service fails for: it asks before replacing the list
  const lookup = hold(service((u) => u.includes(String(OTHER))), 'the import lookup');
  await load(`${CARD.id}\n${OTHER}`, { replace: true });
  await arrived(lookup);
  await viewFails();
  const rf = refetchHold();
  await page.eval(`document.getElementById('refetch-token-stats-btn').click(), true`);
  await arrived(rf);
  await respond(lookup, { status: 503, body: 'down' });
  await page.waitFor(`document.getElementById('replace-confirm-modal').open`, 8000, 'the Replace confirmation');
  await respond(rf, json(200, { data: [] }));
  await settle(page);
  await page.eval(`document.getElementById('replace-confirm-cancel-btn').click(), true`);
  await idle();
  await lineShows([await words('tokenStatsRefetched', { tokens: 0, updated: 0 }), await words('importCancelled'), await words('losslessUnavailable')],
    'warn', 'cancelled import');
  assert.equal(await page.eval('__h.tiles().length'), 1, 'the list is unchanged');
});

test('LL1-F-004: Refetch Token Stats that fails, with a switch to Lo-Fi queued: its error, the summary and the warning, as an error', { skip: SKIP }, async () => {
  await importAndRefetch({ when: 'before', ends: 'before', notices: viewFails, refetchAnswer: { status: 500, body: 'down' } });
  const s = await status();
  const warn = await words('losslessUnavailable');
  const prefix = (await words('tokenStatsRefetchError', { msg: '\u0002' })).split('\u0002')[0];
  const { counts } = partsOf(s.text, [warn, prefix, await words('loadedSummary', { unique: 1, copies: 1 })]);
  assert.ok([...counts.values()].every((n) => n === 1), `each once: "${s.text}"`);
  assert.equal(s.cls, 'status-message status-error');
});

test('LL1-F-004 control: Refetch Token Stats during an import with nothing queued: Refetch\'s result stands', { skip: SKIP }, async () => {
  await importAndRefetch({ when: 'before', ends: 'before', notices: async () => {} });
  const s = await status();
  assert.ok(s.text.includes(await words('tokenStatsRefetched', { tokens: 0, updated: 0 })), s.text);
  assert.ok(!s.text.includes(await words('losslessUnavailable')));
});

// LL1-F-005: a message queued during an import is first shown in the language chosen by then

for (const lang of ['it', 'fr', 'de', 'pt']) {
  test(`LL1-F-005: the switch to Lo-Fi queued in English, ${lang} chosen before the import ends: first shown in ${lang}`, { skip: SKIP }, async () => {
    await openDeck();
    const imp = importHold();
    await load(MISSING);
    await arrived(imp);
    await viewFails();
    const english = await words('losslessUnavailable', {}, 'en');
    await setLang(lang);
    // The language's own work ends first (the card found in it)
    await page.waitFor(`document.getElementById('lang-select').value === ${JSON.stringify(lang)}`, 5000, lang);
    await settle(page);
    await respond(imp, json(400, {}));
    await idle();
    await lineShows([await words('loadedSummary', { unique: 1, copies: 1 }, lang), await words('errorNotFound', { cards: String(MISSING) }, lang),
      await words('losslessUnavailable', {}, lang)], 'warn', lang);
    const writes = await page.eval('window.__statusWrites.map((w) => w.text)');
    assert.ok(!writes.some((w) => w.includes(english)), `never shown in English: ${JSON.stringify(writes)}`);
  });
}

test('LL1-F-005: once first shown in French, a later change to German does not translate the shown notice again', { skip: SKIP }, async () => {
  await openDeck();
  const imp = importHold();
  await load(MISSING);
  await arrived(imp);
  await viewFails();
  await setLang('fr');
  await settle(page);
  await respond(imp, json(400, {}));
  await idle();
  const fr = await words('losslessUnavailable', {}, 'fr');
  await lineShows([await words('loadedSummary', { unique: 1, copies: 1 }, 'fr'), await words('errorNotFound', { cards: String(MISSING) }, 'fr'), fr],
    'warn', 'first shown in French');
  const since = await page.eval('window.__statusWrites.length');
  await setLang('de');
  await page.waitFor(`document.getElementById('lang-select').value === 'de'`, 5000, 'German');
  await idle();
  await settle(page);
  const de = await words('losslessUnavailable', {}, 'de');
  const writes = await page.eval(`window.__statusWrites.slice(${since}).map((w) => w.text)`);
  assert.ok(!writes.some((w) => w.includes(de)), `the notice is not written again in German: ${JSON.stringify(writes)}`);
  assert.ok(!(await status()).text.includes(de));
});

test('LL1-F-005: a failed PDF queued in English, French chosen before the import ends: first shown in French, with its retry guidance, as an error', { skip: SKIP }, async () => {
  await openDeck();
  const fit = fitHold();
  await clickExport();
  await arrived(fit);
  const imp = importHold();
  await load(MISSING);
  await arrived(imp);
  await respond(fit, { status: 503 });
  await exportEnded();
  const english = await words('fitCheckFailed', {}, 'en');
  await setLang('fr');
  await settle(page);
  await respond(imp, json(400, {}));
  await idle();
  await lineShows([await words('loadedSummary', { unique: 1, copies: 1 }, 'fr'), await words('errorNotFound', { cards: String(MISSING) }, 'fr'),
    await words('fitCheckFailed', {}, 'fr')], 'error', 'queued PDF in French');
  const writes = await page.eval('window.__statusWrites.map((w) => w.text)');
  assert.ok(!writes.some((w) => w.includes(english)), 'never shown in English');
});

test('LL1-F-005 controls: the language unchanged, or chosen before the failure: shown in that language', { skip: SKIP }, async () => {
  for (const [lang, first] of [['en', false], ['fr', true]]) {
    await openDeck();
    if (first) {
      await setLang(lang);
      await settle(page);
    }
    const imp = importHold();
    await load(MISSING);
    await arrived(imp);
    await viewFails();
    await respond(imp, json(400, {}));
    await idle();
    await lineShows([await words('loadedSummary', { unique: 1, copies: 1 }, lang), await words('errorNotFound', { cards: String(MISSING) }, lang),
      await words('losslessUnavailable', {}, lang)], 'warn', lang);
  }
  // Only the card service was asked, and answered here
  assert.deepEqual([...external].filter((h) => h === 'db.ygoprodeck.com'), ['db.ygoprodeck.com']);
});
