// The browser tests' setup when Chrome starts but its DevTools setup then fails (LL1-F-009): a
// command answered with an error, a connection lost before the reply, a setup that gets no reply,
// and the controls (a connection that fails before it opens, a whole start, no browser). No Chrome:
// CHROME is a stand-in browser of this test's own (a real Node process that ends itself after
// BACKSTOP_MS), its profile a real temporary folder, and the DevTools endpoint and connection
// (fetch, WebSocket) are simulated here. Each case looks at what is left before cleaning up after
// itself; the last ones run a real `node --test` whose before hook starts the app this way.
//   node --test tests/lossless/js_harness_setup.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findChrome, launchChrome, sleep, startApp } from './_app_harness.mjs';

const HARNESS = new URL('./_app_harness.mjs', import.meta.url).href;
// When the stand-in browser ends itself if nobody stops it (longer than any of these setups takes)
const BACKSTOP_MS = 8000;
// The setup commands of launchChrome, in order
const COMMANDS = ['Runtime.enable', 'Page.enable', 'Network.enable', 'Network.setCacheDisabled',
  'Network.setBlockedURLs', 'Emulation.setFocusEmulationEnabled', 'Page.addScriptToEvaluateOnNewDocument'];

/** p's outcome within ms: { value }, { error } or { pending: true }; leaves no timer behind. */
function within(p, ms) {
  let t;
  return Promise.race([
    p.then((value) => ({ value }), (error) => ({ error })),
    new Promise((r) => { t = setTimeout(() => r({ pending: true }), ms); }),
  ]).finally(() => clearTimeout(t));
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

/**
 * Until restore(): fetch answers the DevTools endpoint's /json/new, and WebSocket is a stand-in
 * connection that opens (or, for 'pre-open', fails before it opens) and answers every command,
 * except Page.enable: 'protocol' answers it with CDP error -32000, 'disconnect' closes the
 * connection instead, 'silent' never answers. rec holds the commands sent, the calls of close() and
 * the injected errors. log(what) is told of each close() (the hook fixture prints it). Self-contained:
 * the hook fixture runs its source.
 */
function fakeTransport(mode, log = () => {}) {
  const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
  const rec = { commands: [], closes: 0, urls: [], injected: null };
  globalThis.fetch = async (url) => {
    rec.urls.push(url);
    return { json: async () => ({ webSocketDebuggerUrl: 'ws://standin.invalid/devtools/page/1' }) };
  };
  globalThis.WebSocket = class {
    constructor(url) {
      rec.urls.push(url);
      queueMicrotask(() => {
        if (mode !== 'pre-open') return this.onopen?.();
        rec.injected = new Error('connection failed before it opened (injected)');
        this.onerror?.({ error: rec.injected });
      });
    }
    send(data) {
      const { id, method } = JSON.parse(data);
      rec.commands.push(method);
      queueMicrotask(() => {
        if (method === 'Page.enable' && mode === 'silent') return;
        if (method === 'Page.enable' && mode === 'disconnect') return this.onclose?.({ code: 1006, reason: '' });
        const reply = method === 'Page.enable' && mode === 'protocol'
          ? { id, error: { code: -32000, message: 'Page.enable refused (injected)' } } : { id, result: {} };
        this.onmessage?.({ data: JSON.stringify(reply) });
      });
    }
    close() {
      rec.closes++;
      log('socket closed');
    }
  };
  return { rec, restore: () => Object.assign(globalThis, real) };
}

/**
 * A stand-in browser in a new temporary folder, which CHROME and TMPDIR name until restore(): a
 * script that runs a Node program, which writes its pid and profile to `record`, the DevTools port
 * file to its profile, and ends itself after BACKSTOP_MS, leaving `backstop`. state() reads the pid
 * and profile; restore() stops the process if it is still running and removes the folder.
 */
function standIn() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pf3-setup-')));
  const env = { CHROME: process.env.CHROME, TMPDIR: process.env.TMPDIR };
  const sh = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
  const program = [
    "const fs = require('fs'), path = require('path');",
    "const profile = process.argv.find((a) => a.startsWith('--user-data-dir=')).slice(16);",
    "fs.writeFileSync(path.join(__dirname, 'record'), JSON.stringify({ pid: process.pid, profile }));",
    "fs.writeFileSync(path.join(profile, 'DevToolsActivePort'), '9222\\n/devtools/browser/standin\\n');",
    `setTimeout(() => { fs.writeFileSync(path.join(__dirname, 'backstop'), 'ended itself'); process.exit(90); }, ${BACKSTOP_MS});`,
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'standin.cjs'), program);
  const chrome = path.join(dir, 'chrome');
  fs.writeFileSync(chrome, `#!/bin/sh\nexec ${sh(process.execPath)} ${sh(path.join(dir, 'standin.cjs'))} "$@"\n`, { mode: 0o700 });
  process.env.CHROME = chrome;
  process.env.TMPDIR = dir;
  const state = () => {
    const file = path.join(dir, 'record');
    if (!fs.existsSync(file)) return null;
    const { pid, profile } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { pid, profile, alive: alive(pid), profileLeft: fs.existsSync(profile), backstop: fs.existsSync(path.join(dir, 'backstop')) };
  };
  return {
    dir,
    chrome,
    state,
    async restore() {
      for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      const s = state();
      if (s?.alive) {
        process.kill(s.pid, 'SIGKILL');
        for (let i = 0; i < 100 && alive(s.pid); i++) await sleep(20);
      }
      fs.rmSync(dir, { recursive: true, force: true });
      assert.ok(!s?.alive || !alive(s.pid), 'the stand-in browser is stopped after the test');
    },
  };
}

/**
 * Starts the app (a stand-in server, the stand-in browser, the transport in `mode`) and returns,
 * as soon as it has settled or after observeMs, what is left at that moment: the outcome, the
 * commands, the socket's and the server's closes, the stand-in process and its profile. The
 * fixture is cleaned up only after check(seen) has run.
 */
async function setupCase(mode, check, observeMs = 3000) {
  const fx = standIn();
  const net = fakeTransport(mode);
  let serverCloses = 0;
  try {
    const begin = Date.now();
    const r = await within(startApp({ start: async () => ({ close: async () => { serverCloses++; } }) }), observeMs);
    const seen = { ...r, ms: Date.now() - begin, commands: [...net.rec.commands], socketCloses: net.rec.closes, serverCloses, ...fx.state() };
    await check(seen, { net, fx, serverCloses: () => serverCloses });
  } finally {
    net.restore();
    await fx.restore();
  }
}

/** Nothing left of a failed setup: one socket close, one server close, no process, no profile. */
function nothingLeft(seen) {
  assert.ok(seen.pid, 'the stand-in browser was started');
  assert.equal(seen.socketCloses, 1, 'the connection is closed');
  assert.equal(seen.alive, false, `the browser process ${seen.pid} is stopped and reaped`);
  assert.equal(seen.profileLeft, false, 'its profile is removed');
  assert.equal(seen.serverCloses, 1, 'the server is closed exactly once');
}

test('setup: Page.enable answered with CDP error -32000 after Runtime.enable fails the start at once with that error and leaves nothing running', async () => {
  await setupCase('protocol', (seen) => {
    assert.ok(!seen.pending, 'the setup has settled');
    assert.equal(seen.error?.message, '{"code":-32000,"message":"Page.enable refused (injected)"}', `the CDP error itself: ${seen.error}`);
    assert.deepEqual(seen.commands, COMMANDS.slice(0, 2), 'nothing is sent after the failed command');
    nothingLeft(seen);
  });
});

test('setup: a connection lost while Page.enable waits for its reply fails the start at once with that cause and leaves nothing running', async () => {
  await setupCase('disconnect', (seen) => {
    assert.ok(!seen.pending, 'the setup has settled, not left waiting for a reply that cannot come');
    assert.match(String(seen.error?.message), /^Chrome closed the CDP connection \(code 1006\)$/, `the lost connection: ${seen.error}`);
    assert.deepEqual(seen.commands, COMMANDS.slice(0, 2));
    nothingLeft(seen);
  });
});

test('setup: a setup command that gets no reply fails the start after 10 s and leaves nothing running', { timeout: 30000 }, async () => {
  await setupCase('silent', (seen) => {
    assert.ok(!seen.pending, 'the setup has settled at its deadline');
    assert.equal(seen.error?.message, 'Chrome did not finish its setup over CDP in 10 s');
    assert.ok(seen.ms >= 9500 && seen.ms < 13000, `after about 10 s (${seen.ms} ms)`);
    assert.deepEqual(seen.commands, COMMANDS.slice(0, 2));
    nothingLeft(seen);
  }, 14000);
});

test('setup: a connection that fails before it opens fails the start with its own error and leaves nothing running', async () => {
  await setupCase('pre-open', async (seen, { net }) => {
    assert.ok(!seen.pending);
    assert.equal(seen.error, net.rec.injected, `the original error object: ${seen.error}`);
    assert.deepEqual(seen.commands, []);
    // As before this correction, the browser may still be ending when the error arrives (it was
    // only sent SIGTERM then); it has to be gone within a second
    for (let i = 0; i < 50 && seen.alive; i++) {
      await sleep(20);
      seen.alive = alive(seen.pid);
    }
    nothingLeft(seen);
  });
});

test('setup: a whole start keeps the browser until close(); repeated closes stop it, its connection and the server once each', async () => {
  await setupCase('ok', async (seen, { net, fx, serverCloses }) => {
    assert.ok(seen.value, `started (${seen.pending ? 'still waiting' : seen.error})`);
    assert.deepEqual(seen.commands, COMMANDS);
    assert.deepEqual([seen.socketCloses, seen.serverCloses, seen.alive, seen.profileLeft], [0, 0, true, true], 'all running until closed');
    const { page } = seen.value;
    assert.deepEqual(Object.keys(page).sort(), ['close', 'console', 'errors', 'eval', 'goto', 'on', 'requests', 'send', 'waitFor']);
    await Promise.all([seen.value.close(), seen.value.close()]);
    await seen.value.close();
    await page.close();
    const after = fx.state();
    assert.deepEqual([net.rec.closes, serverCloses(), after.alive, after.profileLeft], [1, 1, false, false]);
  });
});

test('setup: with no browser found, the start fails with "Chrome not found" before any profile or process, and closes the server once', async () => {
  const fx = standIn();
  const existsSync = fs.existsSync;
  let serverCloses = 0;
  try {
    process.env.CHROME = '';
    fs.existsSync = (p) => (typeof p === 'string' && /chrome|chromium/i.test(p) ? false : existsSync(p));
    assert.equal(findChrome(), null);
    await assert.rejects(launchChrome(), { message: 'Chrome not found (set CHROME)' });
    const r = await within(startApp({ start: async () => ({ close: async () => { serverCloses++; } }) }), 2000);
    assert.equal(r.error?.message, 'Chrome not found (set CHROME)');
    assert.equal(serverCloses, 1);
    assert.deepEqual(fs.readdirSync(fx.dir).filter((n) => n.startsWith('pf3-chrome-')), [], 'no profile made');
    assert.equal(fx.state(), null, 'no browser started');
  } finally {
    fs.existsSync = existsSync;
    await fx.restore();
  }
});

/**
 * A real `node --test` run of a test file whose before hook starts the app as the app tests do
 * (startApp, with a stand-in server), with the stand-in browser and the transport in `mode`, and
 * one test that needs it. Returns the run (exit, output, counts, time) and what is left after it.
 */
async function hookRun(mode) {
  const fx = standIn();
  try {
    const file = path.join(fx.dir, 'hook.test.mjs');
    fs.writeFileSync(file, [
      "import test, { after, before } from 'node:test';",
      "import fs from 'node:fs';",
      `import { startApp } from ${JSON.stringify(HARNESS)};`,
      `${fakeTransport.toString()}`,
      `fakeTransport(${JSON.stringify(mode)}, (what) => console.log('fixture: ' + what));`,
      'let app;',
      "before(async () => { app = await startApp({ start: async () => ({ close: async () => console.log('fixture: server closed') }) }); }, { timeout: 60000 });",
      'after(async () => { await app?.close(); });',
      `test('fixture: a test that needs the browser', () => { fs.writeFileSync(${JSON.stringify(path.join(fx.dir, 'body'))}, 'ran'); });`,
    ].join('\n'));
    const env = { ...process.env, CHROME: fx.chrome, TMPDIR: fx.dir };
    delete env.NODE_TEST_CONTEXT; // a run of its own, not a child of this one
    const begin = Date.now();
    const p = spawnSync(process.execPath, ['--test', '--test-reporter=spec', file],
      { cwd: fx.dir, env, encoding: 'utf8', timeout: BACKSTOP_MS + 7000 });
    const ms = Date.now() - begin;
    const out = `${p.stdout}\n${p.stderr}`;
    const count = (k) => Number(out.match(new RegExp(`ℹ ${k} (\\d+)`))?.[1]);
    const lines = (s) => out.split('\n').filter((l) => l.trim() === `fixture: ${s}`).length;
    return {
      p, ms, out,
      counts: Object.fromEntries(['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'].map((k) => [k, count(k)])),
      serverCloses: lines('server closed'), socketCloses: lines('socket closed'),
      body: fs.existsSync(path.join(fx.dir, 'body')),
      ...fx.state(),
    };
  } finally {
    await fx.restore();
  }
}

for (const [mode, cause] of [['protocol', /\{"code":-32000,"message":"Page\.enable refused \(injected\)"\}/], ['disconnect', /Chrome closed the CDP connection \(code 1006\)/]]) {
  test(`setup: in a real node --test run, a before hook whose start meets ${mode === 'protocol' ? 'CDP error -32000' : 'a lost connection'} fails the test, runs no test body, skips nothing and ends before the browser's backstop`, { timeout: BACKSTOP_MS + 15000 }, async () => {
    const run = await hookRun(mode);
    const where = `\n--- the run's output ---\n${run.out}`;
    assert.equal(run.p.error, undefined, `the run ended by itself (${run.ms} ms)${where}`);
    assert.equal(run.p.status, 1, `the run fails${where}`);
    assert.deepEqual(run.counts, { tests: 1, pass: 0, fail: 1, cancelled: 0, skipped: 0, todo: 0 }, `one failed test, nothing skipped or cancelled${where}`);
    assert.match(run.out, cause, `the setup's own error is reported${where}`);
    assert.equal(run.body, false, 'no test body ran');
    assert.equal(run.backstop, false, `the run did not wait for the browser to end itself (${run.ms} ms)`);
    assert.ok(run.ms < BACKSTOP_MS, `the run ended in ${run.ms} ms, before the ${BACKSTOP_MS} ms backstop`);
    assert.deepEqual([run.socketCloses, run.serverCloses, run.alive, run.profileLeft], [1, 1, false, false],
      `connection and server closed once each, browser stopped, profile removed${where}`);
  });
}
