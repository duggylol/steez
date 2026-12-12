// Moving Steez's data folder to another drive (src/main/dataMove.cjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { moveData, listDataFiles, POINTER } = require('../src/main/dataMove.cjs');

function fakeSteez() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steez-move-'));
  const def = path.join(root, 'AppData', 'Steez');
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(def, rel)), { recursive: true });
    fs.writeFileSync(path.join(def, rel), text);
  };
  put('steez.json', '{"twitchClientId":"x"}');
  put('bot/db.json', JSON.stringify({ users: { a: { points: 50 } }, commands: { hi: {} } }));
  put('bot/backups/db-2026-12-01.json', '{}');
  put('subathon/db.json', '{"goals":[]}');
  put('subathon/uploads/sound.mp3', 'x'.repeat(5000));
  put('queueup-state.json', '{"queue":[]}');
  put('songseek-overlay.html', '<html></html>');
  put('Local Storage/leveldb/000003.log', 'ls');
  put('Cache/Cache_Data/f_000001', 'cache');
  put('GPUCache/data_0', 'gpu');
  put('lockfile', '');
  put('bot/db.json.tmp', 'half a save');
  fs.mkdirSync(path.join(def, 'blob_storage', 'abc'), { recursive: true });
  fs.mkdirSync(path.join(def, 'subathon', 'empty'), { recursive: true });
  return { root, def, other: path.join(root, 'D', 'Steez Data') };
}

test('every saved file is moved and checked; caches, temp files and the lock are left out', () => {
  const { def, other } = fakeSteez();
  const rels = listDataFiles(def).map((f) => f.rel.replace(/\\/g, '/')).sort();
  assert.deepEqual(rels, [
    'Local Storage/leveldb/000003.log',
    'bot/backups/db-2026-12-01.json',
    'bot/db.json',
    'queueup-state.json',
    'songseek-overlay.html',
    'steez.json',
    'subathon/db.json',
    'subathon/uploads/sound.mp3',
  ]);
  const r = moveData(def, other, { control: def });
  assert.equal(r.files, 8);
  assert.equal(r.left, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(other, 'bot/db.json'), 'utf8')).users.a.points, 50);
  assert.equal(fs.readFileSync(path.join(other, 'subathon/uploads/sound.mp3'), 'utf8').length, 5000);
  // Steez now points at the new folder.
  assert.equal(path.resolve(JSON.parse(fs.readFileSync(path.join(def, POINTER), 'utf8')).dir), path.resolve(other));
  // The old drive is cleared: data and caches gone, only the pointer and the OBS page remain.
  assert.ok(!fs.existsSync(path.join(def, 'bot', 'db.json')));
  assert.ok(!fs.existsSync(path.join(def, 'subathon')));
  assert.ok(!fs.existsSync(path.join(def, 'Cache')));
  assert.ok(fs.existsSync(path.join(def, 'songseek-overlay.html')));
  assert.deepEqual(fs.readdirSync(def).sort(), [POINTER, 'lockfile', 'songseek-overlay.html'].sort(), 'no empty folders left behind');
});

test('moving back to the default folder removes the pointer and the other folder', () => {
  const { def, other } = fakeSteez();
  moveData(def, other, { control: def });
  moveData(other, def, { control: def });
  assert.ok(!fs.existsSync(path.join(def, POINTER)));
  assert.ok(fs.existsSync(path.join(def, 'bot', 'db.json')));
  assert.ok(!fs.existsSync(other), 'the emptied folder on the other drive is removed');
});

test('a folder inside the data folder is refused and nothing is touched', () => {
  const { def } = fakeSteez();
  assert.throws(() => moveData(def, path.join(def, 'inner'), { control: def }), /inside/);
  assert.ok(fs.existsSync(path.join(def, 'bot', 'db.json')));
  assert.ok(!fs.existsSync(path.join(def, POINTER)));
});

test('when a copy does not match, the originals stay and Steez keeps using them', () => {
  const { def, other } = fakeSteez();
  const real = fs.copyFileSync;
  fs.copyFileSync = (a, b) => {
    real(a, b);
    if (a.endsWith('db.json') && a.includes('bot')) fs.writeFileSync(b, 'short');
  };
  try {
    assert.throws(() => moveData(def, other, { control: def }), /Copy check failed/);
  } finally {
    fs.copyFileSync = real;
  }
  assert.ok(fs.existsSync(path.join(def, 'bot', 'db.json')));
  assert.ok(!fs.existsSync(path.join(def, POINTER)));
});
