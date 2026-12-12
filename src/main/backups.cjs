// Automatic backups of everything Steez saved, and restoring one.
//
// A backup is a folder in <data>/backups/<time>/ with a copy of each data file plus manifest.json
// (when, why, and a short summary such as how many viewers and commands it holds). Steez takes
// one 10 minutes after starting, every 2 hours while running, and when it closes, skipping it
// when nothing changed. It keeps the newest 24, plus the newest of each day for 30 days.
//
// If Steez could not read some of its data at start-up (power cut), it puts automatic backups on
// hold (backups/hold.json, kept across restarts) until the streamer restores a backup or chooses
// to keep the current data, so the good backups from before are never pushed out by empty data.
// Backups the streamer made ("Back up now") and "Before restoring" ones are kept separately
// (newest 20) and never pushed out by automatic ones.
//
// Restoring never happens while Steez runs: it is saved as a request, Steez restarts, and the
// next start copies the files back before anything reads them (applyPendingRestore). A backup of
// the current state ("Before restoring") is taken first, so a restore can be undone.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeFileDurable } = require('./safeFile.cjs');
const { waitForRelease } = require('./dataMove.cjs');

const DIR = 'backups';
const PENDING = 'restore-pending.json';
const RESULT = 'restore-result.json';
const KEEP_RECENT = 24;
const KEEP_DAYS = 30;
const KEEP_PINNED = 20;
const PINNED = new Set(['manual', 'before-restore']);
const HOLD = 'hold.json';
const SKIP_ROOT = /^(data-location|data-move.*|restore-.*|.*avatars.*)\.json$/i;
const REASONS = { auto: 'Automatic', quit: 'When Steez closed', manual: 'Made by you', 'before-restore': 'Before restoring' };

/** The data files worth backing up, relative to `dir` (settings and data, not caches or uploads). */
function dataFiles(dir) {
  const out = [];
  let root = [];
  try {
    root = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of root) if (e.isFile() && /\.json$/i.test(e.name) && !SKIP_ROOT.test(e.name)) out.push(e.name);
  for (const rel of ['bot/db.json', 'subathon/db.json']) if (fs.existsSync(path.join(dir, rel))) out.push(rel);
  return out;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** A few numbers so the streamer can tell backups apart. */
function summarize(read) {
  const s = {};
  const bot = read('bot/db.json');
  if (bot) {
    s.viewers = Object.keys(bot.users || {}).length;
    s.commands = Object.keys(bot.commands || {}).length;
    s.quotes = (bot.quotes || []).length;
    s.connected = !!bot.auth?.broadcaster;
  }
  const sub = read('subathon/db.json');
  if (sub) s.subathon = true;
  const q = read('queueup-state.json');
  if (q) s.queue = (q.queue || []).length + (q.party || []).length;
  return s;
}

const stamp = (t) => new Date(t).toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);

function createBackups({ dir, log = console, now = () => Date.now() }) {
  const root = path.join(dir, DIR);
  let lastHash = null;
  let paused = false;
  let timers = [];
  const holdFile = path.join(root, HOLD);
  const hold = () => readJson(holdFile) || null;

  function snapshot(reason = 'auto', { force = false, strict = false } = {}) {
    if ((paused || hold()) && !force) return null;
    const files = [];
    const hash = crypto.createHash('sha1');
    for (const rel of dataFiles(dir)) {
      let text;
      try {
        text = fs.readFileSync(path.join(dir, rel), 'utf8');
        JSON.parse(text); // never back up a damaged file
      } catch {
        continue;
      }
      files.push({ rel, text });
      hash.update(rel).update('\0').update(text);
    }
    if (!files.length) return null;
    const digest = hash.digest('hex');
    if (lastHash == null) lastHash = list().find((b) => b.kind === 'snapshot')?.hash ?? '';
    if (!force && digest === lastHash) return null;
    const at = now();
    let id = stamp(at);
    while (fs.existsSync(path.join(root, id))) id += '-1';
    const folder = path.join(root, id);
    try {
      for (const f of files) writeFileDurable(path.join(folder, f.rel), f.text);
      const byRel = Object.fromEntries(files.map((f) => [f.rel, f.text]));
      const manifest = {
        at,
        reason,
        hash: digest,
        files: files.map((f) => f.rel),
        bytes: files.reduce((n, f) => n + Buffer.byteLength(f.text), 0),
        summary: summarize((rel) => (byRel[rel] ? JSON.parse(byRel[rel]) : undefined)),
      };
      writeFileDurable(path.join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2));
      lastHash = digest;
      prune();
      return { id, ...manifest };
    } catch (e) {
      log.warn?.('Backup failed: ' + (e.message || e));
      try {
        fs.rmSync(folder, { recursive: true, force: true });
      } catch {
        /* left for prune */
      }
      if (strict) throw e;
      return null;
    }
  }

  /** Keep the newest KEEP_RECENT, plus the newest backup of each of the last KEEP_DAYS days. */
  function prune() {
    const all = list().filter((b) => b.kind === 'snapshot');
    const pinned = all.filter((b) => PINNED.has(b.reason));
    const snaps = all.filter((b) => !PINNED.has(b.reason));
    const keep = new Set([...pinned.slice(0, KEEP_PINNED), ...snaps.slice(0, KEEP_RECENT)].map((b) => b.id));
    const days = new Set();
    for (const b of snaps) {
      const day = new Date(b.at).toDateString();
      if (days.has(day)) continue;
      days.add(day);
      if (now() - b.at <= KEEP_DAYS * 86400000) keep.add(b.id);
    }
    for (const b of all) if (!keep.has(b.id)) fs.rmSync(path.join(root, b.id), { recursive: true, force: true });
    // Folders from a backup cut short (crash) have no manifest: clear them after an hour.
    try {
      for (const e of fs.readdirSync(root, { withFileTypes: true })) {
        const p = path.join(root, e.name);
        if (e.isDirectory() && !fs.existsSync(path.join(p, 'manifest.json')) && now() - fs.statSync(p).mtimeMs > 3600000) fs.rmSync(p, { recursive: true, force: true });
      }
    } catch {
      /* ignore */
    }
  }

  /** Every backup, newest first: Steez's own, plus the chat bot's older daily copies. */
  function list() {
    const out = [];
    let names = [];
    try {
      names = fs.readdirSync(root);
    } catch {
      /* none yet */
    }
    for (const id of names) {
      if (id === HOLD) continue;
      const m = readJson(path.join(root, id, 'manifest.json'));
      if (m?.at && Array.isArray(m.files)) out.push({ id, kind: 'snapshot', label: REASONS[m.reason] || 'Backup', ...m });
    }
    // Daily chat-bot copies (made when a stream ends) from before Steez had full backups.
    const legacy = path.join(dir, 'bot', 'backups');
    try {
      for (const name of fs.readdirSync(legacy)) {
        const m = /^db-(\d{4}-\d{2}-\d{2})\.json$/.exec(name);
        if (!m) continue;
        const file = path.join(legacy, name);
        const data = readJson(file);
        if (!data) continue;
        out.push({
          id: 'bot:' + name,
          kind: 'bot-daily',
          label: 'Chat bot only (after a stream)',
          at: fs.statSync(file).mtimeMs,
          files: ['bot/db.json'],
          bytes: fs.statSync(file).size,
          summary: summarize((rel) => (rel === 'bot/db.json' ? data : undefined)),
        });
      }
    } catch {
      /* none */
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /** Where each file of backup `id` is stored: { rel: absolutePath }. */
  function filesOf(id) {
    const b = list().find((x) => x.id === id);
    if (!b) throw new Error('That backup no longer exists.');
    if (b.kind === 'bot-daily') return { 'bot/db.json': path.join(dir, 'bot', 'backups', id.slice(4)) };
    return Object.fromEntries(b.files.map((rel) => [rel, path.join(root, id, rel)]));
  }

  /** Ask for `id` to be restored on the next start. */
  function requestRestore(id) {
    filesOf(id); // throws when it's gone
    writeFileDurable(path.join(dir, PENDING), JSON.stringify({ id, requestedAt: now() }));
  }

  function start({ firstMs = 10 * 60000, everyMs = 2 * 3600000 } = {}) {
    stop();
    const t1 = setTimeout(() => snapshot('auto'), firstMs);
    const t2 = setInterval(() => snapshot('auto'), everyMs);
    t1.unref?.();
    t2.unref?.();
    timers = [t1, t2];
  }
  function stop() {
    for (const t of timers) clearTimeout(t);
    timers = [];
  }

  return {
    root,
    snapshot,
    list,
    filesOf,
    requestRestore,
    start,
    stop,
    /** Some data couldn't be read at start-up: no automatic backups until restored or kept (survives restarts). */
    pause(info = {}) {
      paused = true;
      if (!hold()) writeFileDurable(holdFile, JSON.stringify({ at: now(), ...info }));
    },
    hold,
    /** The streamer chose to keep the current data: automatic backups resume. */
    clearHold() {
      paused = false;
      fs.rmSync(holdFile, { force: true });
    },
    get paused() {
      return paused || !!hold();
    },
  };
}

/**
 * Run at start-up, before anything reads the data: if a restore was asked for, back up the current
 * files, then copy the chosen backup's files into place. Returns what happened, or null.
 */
function applyPendingRestore(dir, { log = console, wait = true } = {}) {
  const pendingFile = path.join(dir, PENDING);
  const pending = readJson(pendingFile);
  if (!pending?.id) return null;
  // Claim it (a second Steez starting at the same moment leaves it alone), then wait for the
  // closing Steez to finish its last saves so they can't land on top of the restored files.
  try {
    fs.renameSync(pendingFile, pendingFile + '.running');
  } catch {
    return null;
  }
  if (wait) waitForRelease(dir);
  const b = createBackups({ dir, log });
  const result = { id: pending.id, at: Date.now() };
  const before = [];
  try {
    const files = b.filesOf(pending.id);
    const texts = Object.entries(files).map(([rel, src]) => {
      let text = fs.readFileSync(src, 'utf8');
      const data = JSON.parse(text);
      const target = path.join(dir, rel);
      let current;
      try {
        current = JSON.parse(fs.readFileSync(target, 'utf8'));
      } catch {
        /* missing or damaged */
      }
      before.push([target, current === undefined ? null : fs.readFileSync(target, 'utf8')]);
      // Keep the newest Twitch logins and API keys: old tokens may no longer work.
      if (rel === 'bot/db.json' && current) {
        if (current.auth && Object.keys(current.auth).length) data.auth = current.auth;
        if (current.secrets && Object.keys(current.secrets).length) data.secrets = current.secrets;
        text = JSON.stringify(data);
      }
      return [target, text];
    });
    b.snapshot('before-restore', { force: true, strict: true }); // the undo point, or no restore
    try {
      for (const [target, text] of texts) {
        writeFileDurable(target, text);
        fs.rmSync(target + '.bak', { force: true });
      }
    } catch (e) {
      // Put back what was there, so it's all-or-nothing.
      for (const [target, text] of before) if (text != null) writeFileDurable(target, text);
      throw e;
    }
    b.clearHold();
    Object.assign(result, { ok: true, files: texts.map(([t]) => path.relative(dir, t)) });
  } catch (e) {
    Object.assign(result, { ok: false, error: e.message || String(e) });
  }
  try {
    fs.rmSync(pendingFile + '.running', { force: true });
  } catch {
    /* ignore */
  }
  try {
    fs.writeFileSync(path.join(dir, RESULT), JSON.stringify(result));
  } catch {
    /* ignore */
  }
  return result;
}

/** The last restore's outcome, once; cleared after reading. */
function takeRestoreResult(dir) {
  const file = path.join(dir, RESULT);
  const r = readJson(file);
  fs.rmSync(file, { force: true });
  return r || null;
}

module.exports = { createBackups, applyPendingRestore, takeRestoreResult, dataFiles };
