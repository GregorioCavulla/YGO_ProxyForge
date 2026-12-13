// Local backend detection and the asset mode of server exports in js/pdf_server.js, and the asset
// mode of browser exports in js/pdf.js, with fetch, window, document, canvases, Image and jsPDF
// stubbed. Plain Node, no dependencies:
//   node --test tests/lossless/js_pdf_server.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import { ASSET_BASE_URL, LosslessAssetError, setAssetBaseUrl } from '../../js/assets.js';
import { exportDeckToPdf } from '../../js/pdf.js';
import {
  LosslessAssetsUnavailableError,
  detectLocalBackend,
  exportDeckViaPythonServer,
} from '../../js/pdf_server.js';
import { CARD_HEIGHT, CARD_WIDTH } from '../../js/renderer.js';

const HEALTH_NOW = { status: 'ok', engine: 'python-pillow-reportlab', api: 2, losslessAssets: true };
// What a server from before this change answers (server/main.py at a6c5dd4)
const HEALTH_OLD = { status: 'ok', engine: 'python-pillow-reportlab', api: 2 };

let calls = [];
function stub({ hostname = '127.0.0.1', respond }) {
  calls = [];
  globalThis.window = { location: { hostname } };
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, init });
    return respond(url, init);
  };
}
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('detectLocalBackend reads identity and pack availability apart', async () => {
  const cases = [
    [HEALTH_NOW, { python: true, losslessAssets: true }],
    [{ ...HEALTH_NOW, losslessAssets: false }, { python: true, losslessAssets: false }],
    [HEALTH_OLD, { python: true, losslessAssets: false }],
    [{ ...HEALTH_NOW, losslessAssets: 'true' }, { python: true, losslessAssets: false }],
    [{ ...HEALTH_NOW, losslessAssets: 1 }, { python: true, losslessAssets: false }],
    [{ ...HEALTH_NOW, engine: 'other' }, { python: false, losslessAssets: false }],
    [{ ...HEALTH_NOW, status: 'down' }, { python: false, losslessAssets: false }],
    [null, { python: false, losslessAssets: false }],
  ];
  for (const [health, want] of cases) {
    stub({ respond: () => json(health) });
    assert.deepEqual(await detectLocalBackend(), want, JSON.stringify(health));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/health');
    assert.equal(calls[0].init.cache, 'no-store');
    assert.equal((await detectLocalBackend()).python, want.python);
  }
});

test('detectLocalBackend: failures and hosts give no backend', async () => {
  const none = { python: false, losslessAssets: false };
  stub({ respond: () => json(HEALTH_NOW, 500) });
  assert.deepEqual(await detectLocalBackend(), none);
  stub({ respond: () => new Response('<!doctype html>', { status: 200 }) });
  assert.deepEqual(await detectLocalBackend(), none);
  stub({ respond: () => Promise.reject(new TypeError('Failed to fetch')) });
  assert.deepEqual(await detectLocalBackend(), none);
  assert.equal((await detectLocalBackend()).python, false);
  for (const hostname of ['example.github.io', '192.168.1.5', '']) {
    stub({ hostname, respond: () => json(HEALTH_NOW) });
    assert.deepEqual(await detectLocalBackend(), none, hostname);
    assert.equal(calls.length, 0, 'never asks a host that is not local');
  }
  stub({ hostname: 'localhost', respond: () => json(HEALTH_NOW) });
  assert.deepEqual(await detectLocalBackend(), { python: true, losslessAssets: true });
});

test('detectLocalBackend gives up after 1.2 s', async () => {
  stub({
    respond: (_url, init) =>
      new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))),
  });
  const started = Date.now();
  assert.deepEqual(await detectLocalBackend(), { python: false, losslessAssets: false });
  assert.ok(Date.now() - started >= 1100);
});

function stubExport(respond) {
  stub({ respond });
  const clicked = [];
  globalThis.document = {
    createElement: () => ({ click() { clicked.push(this.download); }, remove() {} }),
    body: { appendChild() {} },
  };
  return clicked;
}
const ITEMS = [{ qty: 2, model: { name: 'A', artworkUrl: 'https://x/a.jpg' } }];
const OPTIONS = { format: 'a4', scale: 100, gap: 1, backMode: 'og', watermark: { mode: 'none' } };
const sentOptions = () => JSON.parse(calls.at(-1).init.body).options;
const pdf = () => new Response(new Blob(['%PDF-1.4']), { status: 200, headers: { 'Content-Type': 'application/pdf' } });

test('exportDeckViaPythonServer sends the asset mode', async () => {
  for (const [given, sent] of [[undefined, 'standard'], [null, 'standard'], ['standard', 'standard'], ['lossless', 'lossless']]) {
    const clicked = stubExport(pdf);
    await exportDeckViaPythonServer(ITEMS, given === undefined ? OPTIONS : { ...OPTIONS, assetMode: given });
    assert.equal(calls.at(-1).url, '/api/export-pdf');
    assert.equal(sentOptions().assetMode, sent);
    assert.equal(sentOptions().backMode, 'og');
    assert.equal(clicked.length, 1, 'downloaded');
  }
});

test('exportDeckViaPythonServer: the 409 pack code throws LosslessAssetsUnavailableError, no download', async () => {
  const detail = { code: 'lossless_assets_unavailable', message: 'The lossless asset pack is not complete.' };
  const clicked = stubExport(() => json({ detail }, 409));
  const err = await exportDeckViaPythonServer(ITEMS, { ...OPTIONS, assetMode: 'lossless' }).catch((e) => e);
  assert.ok(err instanceof LosslessAssetsUnavailableError);
  assert.ok(err instanceof Error);
  assert.equal(err.name, 'LosslessAssetsUnavailableError');
  assert.match(err.message, /not complete/);
  assert.equal(clicked.length, 0);
});

test('exportDeckViaPythonServer: other errors keep the plain Error', async () => {
  const answers = [
    () => json({ detail: { code: 'something_else', message: 'x' } }, 409),
    () => new Response('conflict', { status: 409 }),
    () => json({ detail: { code: 'lossless_assets_unavailable' } }, 500),
    () => json({ detail: "Unknown assetMode 'x'" }, 400),
    () => json({ detail: 'PDF generation failed: boom' }, 500),
  ];
  for (const respond of answers) {
    const clicked = stubExport(respond);
    const err = await exportDeckViaPythonServer(ITEMS, OPTIONS).catch((e) => e);
    assert.ok(err instanceof Error);
    assert.ok(!(err instanceof LosslessAssetsUnavailableError), err.message);
    assert.match(err.message, /^Server PDF error \(\d+\): /);
    assert.equal(clicked.length, 0);
  }
});

// The asset mode is checked before anything is done: an unknown mode is a TypeError with nothing
// converted, drawn or sent (LL1-F-008). Missing, undefined and null are 'standard'.
const BAD_MODES = ['Hi-Fi', 'Lossless', '', 0, 1, false, true, ['lossless'], []];
const SAME_AS_STANDARD = [['omitted'], ['undefined', undefined], ['null', null], ['standard', 'standard']];
const BACKS = ['none', 'custom', 'tcg', 'og'];
const withMode = (options, mode) => {
  const copy = { ...options };
  if (mode.length > 1) copy.assetMode = mode[1];
  return copy;
};

function stubAdapter(respond) {
  const seen = { canvases: 0, clicked: [] };
  stub({
    respond: (url, init) =>
      url.startsWith('blob:') ? new Response(new Blob(['art'], { type: 'image/png' })) : respond(url, init),
  });
  globalThis.FileReader = class {
    readAsDataURL(blob) {
      blob.arrayBuffer().then((b) => {
        this.result = `data:${blob.type};base64,${Buffer.from(b).toString('base64')}`;
        this.onloadend();
      }, this.onerror);
    }
  };
  globalThis.document = {
    createElement: (tag) => {
      if (tag === 'canvas') {
        seen.canvases++;
        return { getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/png;base64,Y3VzdG9t' };
      }
      return { click() { seen.clicked.push(this.download); }, remove() {} };
    },
    body: { appendChild() {} },
  };
  return seen;
}
const ADAPTER_ITEMS = [
  { qty: 2, model: { name: 'A', artworkUrl: 'blob:http://127.0.0.1/photo' } },
  { qty: 1, model: { name: 'B', artworkUrl: 'https://x/b.jpg' } },
];
const adapterOptions = (backMode) => ({
  format: 'a4',
  scale: 100,
  gap: 1,
  backMode,
  customBackImage: { naturalWidth: 813, naturalHeight: 1185 },
  watermark: { mode: 'none' },
});

for (const backMode of BACKS) {
  test(`exportDeckViaPythonServer, ${backMode} back: an unknown mode is a TypeError, nothing converted or sent`, async () => {
    for (const mode of BAD_MODES) {
      const seen = stubAdapter(pdf);
      const err = await exportDeckViaPythonServer(ADAPTER_ITEMS, { ...adapterOptions(backMode), assetMode: mode }).then(
        () => null,
        (e) => e
      );
      const what = JSON.stringify(mode);
      assert.ok(err instanceof TypeError, `${what}: ${err}`);
      assert.equal(calls.length, 0, `${what}: no blob read and no POST`);
      assert.equal(seen.canvases, 0, `${what}: no custom back converted`);
      assert.equal(seen.clicked.length, 0, `${what}: nothing downloaded`);
    }
  });

  test(`exportDeckViaPythonServer, ${backMode} back: missing, undefined, null and standard send the same; lossless only differs in its mode`, async () => {
    const sent = [];
    for (const mode of [...SAME_AS_STANDARD, ['lossless', 'lossless']]) {
      const seen = stubAdapter(pdf);
      await exportDeckViaPythonServer(ADAPTER_ITEMS, withMode(adapterOptions(backMode), mode));
      const posts = calls.filter((c) => c.url === '/api/export-pdf');
      assert.equal(posts.length, 1, mode[0]);
      assert.equal(calls.filter((c) => c.url.startsWith('blob:')).length, 1, `${mode[0]}: the photo is read once`);
      assert.equal(seen.canvases, backMode === 'custom' ? 1 : 0, mode[0]);
      assert.equal(seen.clicked.length, 1, `${mode[0]}: downloaded`);
      sent.push(JSON.parse(posts[0].init.body));
    }
    const standard = sent[0];
    assert.equal(standard.options.assetMode, 'standard');
    assert.equal(standard.options.backMode, backMode);
    assert.equal(standard.options.customBackDataUrl, backMode === 'custom' ? 'data:image/png;base64,Y3VzdG9t' : '');
    assert.match(standard.items[0].model.artworkUrl, /^data:image\/png;base64,/);
    assert.equal(standard.items[1].model.artworkUrl, 'https://x/b.jpg');
    for (const body of sent.slice(1, -1)) assert.deepEqual(body, standard);
    assert.deepEqual(sent.at(-1), { ...standard, options: { ...standard.options, assetMode: 'lossless' } });
  });
}

test('exportDeckViaPythonServer: in every valid mode only the coded 409 is LosslessAssetsUnavailableError', async () => {
  const coded = () => json({ detail: { code: 'lossless_assets_unavailable', message: 'not complete' } }, 409);
  const answers = [
    [coded, LosslessAssetsUnavailableError],
    [() => json({ detail: "Unknown assetMode 'x'" }, 400), Error],
    [() => json({ detail: { code: 'something_else' } }, 409), Error],
    [() => json({ detail: 'PDF generation failed: boom' }, 500), Error],
  ];
  for (const mode of [...SAME_AS_STANDARD, ['lossless', 'lossless']]) {
    for (const [respond, kind] of answers) {
      const seen = stubAdapter(respond);
      const err = await exportDeckViaPythonServer(ADAPTER_ITEMS, withMode(adapterOptions('og'), mode)).catch((e) => e);
      assert.equal(Object.getPrototypeOf(err), kind.prototype, `${mode[0]}: ${err}`);
      assert.equal(calls.filter((c) => c.url === '/api/export-pdf').length, 1);
      assert.equal(seen.clicked.length, 0);
    }
  }
});

test('exportDeckViaPythonServer sends the mode it was called with, whatever is switched meanwhile', async () => {
  for (const [given, later, sent] of [
    ['lossless', 'standard', 'lossless'],
    ['standard', 'lossless', 'standard'],
    [null, 'lossless', 'standard'],
  ]) {
    stubAdapter(pdf);
    const options = { ...adapterOptions('og'), assetMode: given };
    const run = exportDeckViaPythonServer(ADAPTER_ITEMS, options);
    options.assetMode = later;
    await run;
    assert.equal(sentOptions().assetMode, sent, `${given} then ${later}`);
  }
});

// js/pdf.js, the browser export, with jsPDF, canvases, document and Image as recording doubles:
// every image put in the PDF is traced back to the tile, the custom back or the asset files drawn.
let rec;
let encoded = [];
function stubBrowser({ jsPDF = true, failImages = false } = {}) {
  rec = { tiles: 0, created: 0, encoded: 0, images: 0, docs: 0, saves: 0, ops: [] };
  const lineage = (x) => (x.tag ? [x.tag] : x.url ? [x.url] : (x.drawn || []).flatMap(lineage));
  globalThis.HTMLCanvasElement = class {
    constructor(tag) {
      this.tag = tag;
      this.width = 300;
      this.height = 150;
      this.drawn = [];
    }
    getContext() {
      const base = {
        drawImage: (src) => this.drawn.push(src),
        getImageData: () => ({ data: new Uint8Array(4) }),
        measureText: (s) => ({ width: String(s).length * 6 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
      };
      return new Proxy(base, { get: (obj, k) => obj[k] ?? (() => {}) });
    }
    toDataURL(mime, quality) {
      rec.encoded++;
      encoded.push({ mime, quality, from: [...new Set(lineage(this))].sort() });
      return `data:${mime};base64,${encoded.length - 1}`;
    }
  };
  globalThis.document = {
    createElement: () => {
      rec.created++;
      return new HTMLCanvasElement();
    },
    body: { appendChild() {} },
  };
  globalThis.Image = class {
    set src(u) {
      rec.images++;
      this.url = decodeURI(u);
      this.width = this.naturalWidth = CARD_WIDTH;
      this.height = this.naturalHeight = CARD_HEIGHT;
      queueMicrotask(() => (failImages ? this.onerror() : this.onload()));
    }
  };
  globalThis.fetch = async () => {
    throw new TypeError('offline');
  };
  const doc = new Proxy(
    {},
    {
      get: (_, method) => (...args) => {
        if (method === 'save') rec.saves++;
        if (method === 'addImage') args[0] = encoded[Number(args[0].split(',')[1])];
        rec.ops.push([method, ...args]);
      },
    }
  );
  globalThis.window = jsPDF
    ? {
        jspdf: {
          jsPDF: function (opts) {
            rec.docs++;
            rec.ops.push(['new', opts]);
            return doc;
          },
        },
      }
    : {};
}
const MODEL = { frameType: 'spell', cardCategory: 'spell', name: 'A', desc: '', artworkUrl: '' };
const FRONTS = {
  reused: () => Object.assign(new HTMLCanvasElement('tile'), { width: CARD_WIDTH, height: CARD_HEIGHT }),
  offscreen: () => null,
};
const browserDeck = (front) => [
  {
    qty: 2,
    model: MODEL,
    tileCanvas: () => {
      rec.tiles++;
      return FRONTS[front]();
    },
  },
];
const browserOptions = (backMode) => ({ format: 'a4', backMode, customBackImage: { tag: 'custom' } });
const nothingDone = () => ({ tiles: 0, created: 0, encoded: 0, images: 0, docs: 0, saves: 0, ops: [] });
// The asset files an image put in the PDF was drawn from, or the tile or custom back
const sourcesOf = (ops, format) => ops.filter((o) => o[0] === 'addImage' && o[2] === format).map((o) => o[1].from);
// Every call to jsPDF with the images left out: pages, positions, sizes, marks and the file name
const geometry = (ops) => ops.map((o) => (o[0] === 'addImage' ? ['addImage', o[1].mime, o[1].quality, ...o.slice(2)] : o));

for (const front of Object.keys(FRONTS)) {
  for (const backMode of BACKS) {
    test(`exportDeckToPdf, ${front} front, ${backMode} back: an unknown mode is a TypeError before any tile, image or save`, async () => {
      for (const mode of BAD_MODES) {
        stubBrowser();
        const err = await exportDeckToPdf(browserDeck(front), { ...browserOptions(backMode), assetMode: mode }).then(
          () => null,
          (e) => e
        );
        assert.ok(err instanceof TypeError, `${JSON.stringify(mode)}: ${err}`);
        assert.deepEqual(rec, nothingDone(), JSON.stringify(mode));
      }
    });

    test(`exportDeckToPdf, ${front} front, ${backMode} back: missing, undefined, null and standard agree; lossless keeps the layout`, async () => {
      const runs = [];
      for (const mode of [...SAME_AS_STANDARD, ['lossless', 'lossless']]) {
        stubBrowser();
        await exportDeckToPdf(browserDeck(front), withMode(browserOptions(backMode), mode));
        assert.equal(rec.saves, 1, mode[0]);
        assert.equal(rec.docs, 1, mode[0]);
        assert.equal(rec.tiles, 1, `${mode[0]}: the tile is asked for once`);
        runs.push(rec);
      }
      const standard = runs[0];
      for (const run of runs.slice(1, -1)) assert.deepEqual(run.ops, standard.ops);
      const lossless = runs.at(-1);
      assert.deepEqual(geometry(lossless.ops), geometry(standard.ops));
      // Fronts: the tile when it is given, otherwise drawn from the files of the mode
      for (const [run, hifi] of [[standard, false], [lossless, true]]) {
        const fronts = sourcesOf(run.ops, 'PNG');
        assert.equal(fronts.length, 2);
        for (const from of fronts) {
          if (front === 'reused') assert.deepEqual(from, ['tile']);
          else {
            assert.ok(from.some((u) => u.includes('/frames/Card-spell')) !== hifi, from.join());
            assert.ok(from.some((u) => u.includes('/lossless frames/Card-spell')) === hifi, from.join());
          }
        }
      }
      // Backs: only the Original YGO back has a lossless master
      const backs = [standard, lossless].map((run) => sourcesOf(run.ops, 'JPEG'));
      const expected = {
        none: [[], []],
        custom: [[['custom'], ['custom']], [['custom'], ['custom']]],
        tcg: [Array(2).fill(['./assets/backs/Back_card_yugioh_TCG.webp']), Array(2).fill(['./assets/backs/Back_card_yugioh_TCG.webp'])],
        og: [
          Array(2).fill(['./assets/backs/Back_card_yugioh_OG.webp']),
          Array(2).fill(['./assets/lossless backs/Back_card_yugioh_OG.webp']),
        ],
      }[backMode];
      assert.deepEqual(backs, expected);
    });
  }
}

test('exportDeckToPdf uses the mode it was called with, whatever is switched meanwhile', async () => {
  for (const [given, later, back] of [
    ['lossless', 'standard', './assets/lossless backs/Back_card_yugioh_OG.webp'],
    ['standard', 'lossless', './assets/backs/Back_card_yugioh_OG.webp'],
    [null, 'lossless', './assets/backs/Back_card_yugioh_OG.webp'],
  ]) {
    stubBrowser();
    const options = { ...browserOptions('og'), assetMode: given };
    const run = exportDeckToPdf(browserDeck('offscreen'), options);
    options.assetMode = later;
    await run;
    assert.equal(rec.saves, 1);
    assert.deepEqual(sourcesOf(rec.ops, 'JPEG')[0], [back]);
  }
});

test('exportDeckToPdf keeps its errors: no jsPDF is an Error, a failed lossless file a LosslessAssetError, nothing saved', async () => {
  for (const mode of [...SAME_AS_STANDARD, ['lossless', 'lossless']]) {
    stubBrowser({ jsPDF: false });
    const err = await exportDeckToPdf(browserDeck('reused'), withMode(browserOptions('og'), mode)).catch((e) => e);
    assert.equal(Object.getPrototypeOf(err), Error.prototype, `${mode[0]}: ${err}`);
    assert.equal(err.message, 'jsPDF library not loaded.');
  }
  // Files that do not load: Lo-Fi still makes the PDF, Hi-Fi rejects with nothing saved
  const base = ASSET_BASE_URL;
  try {
    for (const [i, [front, back]] of [['offscreen', 'none'], ['reused', 'og'], ['offscreen', 'og']].entries()) {
      for (const mode of [...SAME_AS_STANDARD, ['lossless', 'lossless']]) {
        setAssetBaseUrl(`./cold-${i}-${mode[0]}`);
        stubBrowser({ failImages: true });
        const err = await exportDeckToPdf(browserDeck(front), withMode(browserOptions(back), mode)).then(
          () => null,
          (e) => e
        );
        if (mode[0] === 'lossless') {
          assert.ok(err instanceof LosslessAssetError, `${front} ${back}: ${err}`);
          assert.equal(rec.saves, 0);
        } else {
          assert.equal(err, null, `${mode[0]} ${front} ${back}`);
          assert.equal(rec.saves, 1);
        }
      }
    }
  } finally {
    setAssetBaseUrl(base);
  }
});

test('exportDeckToPdf: an unknown mode is a TypeError even without jsPDF', async () => {
  for (const mode of BAD_MODES) {
    stubBrowser({ jsPDF: false });
    const err = await exportDeckToPdf(browserDeck('reused'), { ...browserOptions('og'), assetMode: mode }).catch((e) => e);
    assert.ok(err instanceof TypeError, `${JSON.stringify(mode)}: ${err}`);
    assert.deepEqual(rec, nothingDone(), JSON.stringify(mode));
  }
});
