// The real Twitch Chat page in a real (hidden) Electron window, as an OBS dock against a fake Steez:
// deleting/timing out/banning must not freeze it (markDeleted once looped forever), and the viewer
// card opens from a name or an @mention, with two-click ban, timeouts, inline errors and Esc to close.
// The page is built from src/renderer with Vite first, so this tests the current source.
// Skipped when Electron isn't installed. Set CHAT_UI_SHOT=<file.png> to also save a screenshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let electron = null;
try {
  electron = (await import('electron')).default;
  if (typeof electron !== 'string' || !fs.existsSync(electron)) electron = null;
} catch {
  electron = null;
}

async function buildHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steez-chatui-'));
  const src = path.join(dir, 'src');
  fs.mkdirSync(src);
  const chat = path.join(root, 'src/renderer/views/chat/twitchChat.js').replace(/\\/g, '/');
  fs.writeFileSync(path.join(src, 'harness.html'), '<!doctype html><html><head><meta charset="utf-8"><title>chat</title><style>html,body{margin:0;background:#0e0e10}</style></head><body><div id="root"></div><script type="module" src="./harness.js"></script></body></html>');
  fs.writeFileSync(path.join(src, 'harness.js'), `import { mountTwitchChat } from ${JSON.stringify(chat)};\nconst dock = new URLSearchParams(location.search).get('dock');\nmountTwitchChat(document.getElementById('root'), { popout: true, dock });\n`);
  const { build } = await import('vite');
  const react = (await import('@vitejs/plugin-react')).default;
  const out = path.join(dir, 'out');
  await build({
    configFile: false,
    root: src,
    base: './',
    logLevel: 'error',
    plugins: [react()],
    build: { outDir: out, emptyOutDir: true, rollupOptions: { input: path.join(src, 'harness.html') }, chunkSizeWarningLimit: 5000 },
  });
  return { dir, out };
}

test('chat page: deletes return promptly, and the viewer card works in the dock', { skip: !electron && 'Electron is not installed', timeout: 150_000 }, async () => {
  const { dir, out } = await buildHarness();
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electron, [path.join(root, 'test/helpers/chat-ui-electron.cjs'), out], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const code = await new Promise((resolve) => {
      const kill = setTimeout(() => child.kill(), 90_000);
      child.on('exit', (c) => (clearTimeout(kill), resolve(c)));
    });
    const line = stdout.split('\n').find((l) => l.startsWith('CHAT_UI_RESULT '));
    assert.ok(line, `no result from Electron (exit ${code}): ${stderr.slice(-1500)}`);
    const r = JSON.parse(line.slice('CHAT_UI_RESULT '.length));
    if (process.env.CHAT_UI_SHOT) console.log(line);
    assert.equal(r.ok, true, r.error);

    // markDeleted: by id twice and by login twice, promptly, lines show as deleted
    assert.ok(r.deleteMs < 3000, `deleting took ${r.deleteMs} ms`);
    assert.deepEqual(r.deleted, ['<message deleted>', '<message deleted>']);
    assert.equal(r.kept, 3);

    // the card
    assert.equal(r.card.cards, 1);
    assert.match(r.card.name, /mrkeater929/);
    assert.deepEqual(r.card.rows, ['Account created on November 20th, 2026', 'Following since November 20th, 2026', 'Tier 1 - Subscribed for 1 month']);
    assert.deepEqual(r.card.tabs, ['1000+Messages', '1Warnings', '1Timeouts', '0Bans', '1Comments']);
    assert.equal(r.card.chips, '1s 30s 1m 10m 30m 1h 4h 12h 1d 7d 14d');
    assert.equal(r.card.lines, 24);
    assert.ok(r.card.emotes >= 2, 'emotes render in the card like in chat');
    assert.equal(r.modAfterOneClick, 0, 'one click on ban does nothing yet');
    assert.equal(r.armed, true);
    assert.deepEqual(r.modAfterTwoClicks, ['ban']);
    assert.equal(r.timeout.act, 'timeout');
    assert.equal(r.timeout.seconds, 600);
    assert.equal(r.timeout.login, 'mrkeater929');
    assert.match(r.warnError, /test refusal/);
    assert.equal(r.notes, 1);
    assert.equal(r.cardsAfterMention, 1, 'one card at a time');
    assert.equal(r.cardsAfterEsc, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
