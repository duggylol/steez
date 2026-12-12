// Power-cut-safe saving (src/main/safeFile.cjs) and backups + restore (src/main/backups.cjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { writeFileDurable, readJsonRecover, problems } = require('../src/main/safeFile.cjs');
const { createBackups, applyPendingRestore, takeRestoreResult } = require('../src/main/backups.cjs');

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `steez-${name}-`));
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

function fakeData(dir, { viewers = 3 } = {}) {
  const users = Object.fromEntries(Array.from({ length: viewers }, (_, i) => [`v${i}`, { points: 10 * i }]));
  writeFileDurable(path.join(dir, 'bot', 'db.json'), JSON.stringify({ users, commands: { hi: {}, lurk: {} }, quotes: [1], auth: {} }));
  writeFileDurable(path.join(dir, 'subathon', 'db.json'), JSON.stringify({ goals: [{ target: 5 }] }));
  writeFileDurable(path.join(dir, 'steez.json'), JSON.stringify({ twitchClientId: 'abc' }));
  writeFileDurable(path.join(dir, 'queueup-state.json'), JSON.stringify({ queue: [{ login: 'a' }], party: [] }));
  writeFileDurable(path.join(dir, 'queueup-avatars.json'), JSON.stringify({ cache: true }));
}

test('a power cut that empties the file falls back to the save before it', () => {
  const dir = tmp('cut');
  const file = path.join(dir, 'db.json');
  writeFileDurable(file, JSON.stringify({ points: 1 }));
  writeFileDurable(file, JSON.stringify({ points: 2 }));
  assert.equal(read(file + '.bak').points, 1, 'the previous save is kept');
  // What Windows can leave behind after the power goes: the right size, all zero bytes.
  fs.writeFileSync(file, Buffer.alloc(40));
  const before = problems.length;
  const r = readJsonRecover(file, 'Chat bot');
  assert.equal(r.data.points, 1);
  assert.equal(r.recovered, 'bak');
  assert.equal(problems.length, before + 1);
  assert.ok(fs.readdirSync(dir).some((n) => n.startsWith('db.json.corrupt-')), 'the damaged file is kept aside');
});

test('a damaged file with no usable copy is reported, a missing file is not', () => {
  const dir = tmp('lost');
  const file = path.join(dir, 'x.json');
  fs.writeFileSync(file, '{"half": ');
  const r = readJsonRecover(file, 'Subathon');
  assert.equal(r.data, undefined);
  assert.equal(r.existed, true);
  assert.deepEqual(problems.at(-1), { file, name: 'Subathon', recovered: null });
  const n = problems.length;
  assert.equal(readJsonRecover(path.join(dir, 'never.json')).existed, false);
  assert.equal(problems.length, n);
});

test('backups copy the data files, summarize them, and skip when nothing changed', () => {
  const dir = tmp('snap');
  fakeData(dir);
  const b = createBackups({ dir });
  const first = b.snapshot('auto');
  assert.ok(first);
  assert.deepEqual([...first.files].sort(), ['bot/db.json', 'queueup-state.json', 'steez.json', 'subathon/db.json']);
  assert.deepEqual(first.summary, { viewers: 3, commands: 2, quotes: 1, connected: false, subathon: true, queue: 1 });
  assert.equal(b.snapshot('auto'), null, 'unchanged: no new backup');
  assert.ok(b.snapshot('manual', { force: true }), '"Back up now" always makes one');
  fs.writeFileSync(path.join(dir, 'steez.json'), '');
  const partial = b.snapshot('auto');
  assert.ok(!partial.files.includes('steez.json'), 'a damaged file is never backed up');
  b.pause();
  fakeData(dir, { viewers: 9 });
  assert.equal(b.snapshot('auto'), null, 'paused after a bad start: the good backups stay');
});

test('keeps the newest 24, plus one a day for 30 days', () => {
  const dir = tmp('prune');
  fakeData(dir);
  let t = Date.UTC(2026, 10, 1, 12);
  const b = createBackups({ dir, now: () => t });
  const allDays = new Set();
  for (let i = 0; i < 60; i++) {
    allDays.add(new Date(t).toDateString());
    fakeData(dir, { viewers: i + 1 });
    b.snapshot('auto');
    t += 6 * 3600000; // four a day for 15 days
  }
  const snaps = b.list().filter((x) => x.kind === 'snapshot');
  const days = new Set(snaps.map((x) => new Date(x.at).toDateString()));
  assert.equal(days.size, allDays.size, 'every day still has one');
  assert.ok(snaps.length < 60 && snaps.length >= 24);
  assert.equal(snaps[0].summary.viewers, 60, 'newest first');
});

test('restoring happens on the next start, backs up the current data first, and can be undone', () => {
  const dir = tmp('restore');
  fakeData(dir, { viewers: 5 });
  const b = createBackups({ dir });
  const good = b.snapshot('auto');
  // Power cut: the chat bot starts over with nobody.
  writeFileDurable(path.join(dir, 'bot', 'db.json'), JSON.stringify({ users: {}, commands: {} }));
  b.requestRestore(good.id);
  assert.equal(read(path.join(dir, 'bot', 'db.json')).users.v4, undefined, 'nothing changes until the restart');

  const r = applyPendingRestore(dir);
  assert.equal(r.ok, true);
  assert.equal(read(path.join(dir, 'bot', 'db.json')).users.v4.points, 40);
  assert.ok(!fs.existsSync(path.join(dir, 'restore-pending.json')));
  assert.equal(takeRestoreResult(dir).ok, true);
  assert.equal(takeRestoreResult(dir), null, 'reported once');
  const undo = createBackups({ dir }).list().find((x) => x.reason === 'before-restore');
  assert.ok(undo, 'the state before restoring was backed up');
  assert.equal(undo.summary.viewers, 0);
  assert.equal(applyPendingRestore(dir), null, 'nothing pending: nothing happens');
});

test("the chat bot's older daily copies are listed and can be restored", () => {
  const dir = tmp('legacy');
  fakeData(dir);
  fs.mkdirSync(path.join(dir, 'bot', 'backups'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bot', 'backups', 'db-2026-12-08.json'), JSON.stringify({ users: { old: {}, older: {} }, commands: {} }));
  const b = createBackups({ dir });
  const daily = b.list().find((x) => x.kind === 'bot-daily');
  assert.equal(daily.summary.viewers, 2);
  b.requestRestore(daily.id);
  applyPendingRestore(dir);
  assert.deepEqual(Object.keys(read(path.join(dir, 'bot', 'db.json')).users), ['old', 'older']);
  assert.equal(read(path.join(dir, 'subathon', 'db.json')).goals.length, 1, 'other data is left alone');
});

test('a fallback copy much older than the damaged file still loads, but is reported so a backup is offered', () => {
  const dir = tmp('stale');
  const file = path.join(dir, 'db.json');
  fs.writeFileSync(file + '.bak', JSON.stringify({ old: true }));
  const old = new Date(Date.now() - 3 * 86400000);
  fs.utimesSync(file + '.bak', old, old);
  fs.writeFileSync(file, Buffer.alloc(20));
  const r = readJsonRecover(file, 'Chat bot');
  assert.equal(r.data.old, true);
  assert.equal(r.recovered, null);
  assert.equal(r.stale, true);
});

test('the hold after unreadable data lasts across restarts until restored or kept; your own backups are never pruned', () => {
  const dir = tmp('hold');
  fakeData(dir);
  let t = Date.UTC(2026, 10, 1, 12);
  const b = createBackups({ dir, now: () => t });
  const mine = b.snapshot('manual', { force: true });
  b.pause({ names: ['Chat bot'] });
  const later = createBackups({ dir, now: () => t }); // next launch
  fakeData(dir, { viewers: 1 });
  assert.equal(later.snapshot('auto'), null, 'still on hold after a restart');
  assert.deepEqual(later.hold().names, ['Chat bot']);
  later.clearHold();
  for (let i = 0; i < 80; i++) {
    t += 3600000;
    fakeData(dir, { viewers: i + 2 });
    later.snapshot('auto');
  }
  assert.ok(later.list().some((x) => x.id === mine.id), 'a backup you made is kept');
});

test('a restore keeps the newest Twitch login and clears the hold', () => {
  const dir = tmp('auth');
  fakeData(dir);
  const b = createBackups({ dir });
  const good = b.snapshot('auto');
  b.pause({ names: ['Chat bot'] });
  writeFileDurable(path.join(dir, 'bot', 'db.json'), JSON.stringify({ users: {}, auth: { broadcaster: { login: 'me', token: 'new' } } }));
  b.requestRestore(good.id);
  assert.equal(applyPendingRestore(dir, { wait: false }).ok, true);
  const db = read(path.join(dir, 'bot', 'db.json'));
  assert.equal(Object.keys(db.users).length, 3);
  assert.equal(db.auth.broadcaster.token, 'new');
  assert.equal(createBackups({ dir }).hold(), null);
});
