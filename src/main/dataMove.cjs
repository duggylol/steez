// The file work behind moving Steez's data folder (see dataLocation.js). No Electron here, so it can be tested.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const POINTER = 'data-location.json';
const PENDING = 'data-move.json';
const RESULT = 'data-move-result.json';
const CONTROL = new Set([POINTER, PENDING, PENDING + '.running', RESULT]);
/** Chromium caches: rebuilt by themselves, never worth copying. */
const CACHES = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache', 'ShaderCache', 'GPUPersistentCache', 'Crashpad']);
/** Left behind in the default folder: OBS browser sources may point at this file there. */
const KEEP_IN_DEFAULT = new Set(['songseek-overlay.html']);
const DATA_FOLDER_NAME = 'Steez Data';

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
/** Forces a file's contents onto the disk (Windows otherwise may keep them in memory for a while). */
function flushFile(file) {
  const fd = fs.openSync(file, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
/** Saved so a power cut leaves the old or the new version, never an empty file (the pointer decides where the data is). */
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(data, null, 2);
  const tmp = file + '.tmp';
  try {
    fs.writeFileSync(tmp, text);
    flushFile(tmp);
    fs.renameSync(tmp, file);
  } catch {
    // Briefly locked (antivirus, indexing): write it in place instead.
    fs.writeFileSync(file, text);
    fs.rmSync(tmp, { force: true });
  }
}
const norm = (p) => path.resolve(String(p || '')).replace(/[\\/]+$/, '').toLowerCase();
const same = (a, b) => norm(a) === norm(b);
/** True when `child` is `parent` or inside it. */
const inside = (child, parent) => {
  const c = norm(child);
  const p = norm(parent);
  return c === p || c.startsWith(p + path.sep);
};
const driveOf = (p) => path.parse(path.resolve(p)).root.toUpperCase();
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Every file Steez should carry along, as paths relative to `dir` (caches and control files left out). */
function listDataFiles(dir) {
  const out = [];
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel ? path.join(rel, e.name) : e.name;
      if (!rel && (CACHES.has(e.name) || CONTROL.has(e.name) || e.name === 'lockfile')) continue;
      if (e.isDirectory()) walk(r);
      else if (e.isFile() && !/\.tmp$/i.test(e.name)) {
        try {
          out.push({ rel: r, size: fs.statSync(path.join(dir, r)).size });
        } catch {
          /* vanished */
        }
      }
    }
  };
  walk('');
  return out;
}

/** Waits (up to `ms`) for a closing Steez to let go of its folder. */
function waitForRelease(dir, ms = 20000) {
  const lock = path.join(dir, 'lockfile');
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!fs.existsSync(lock)) break;
    try {
      fs.closeSync(fs.openSync(lock, 'r+'));
      break;
    } catch (e) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) break;
      sleepSync(250);
    }
  }
  sleepSync(300);
}

/**
 * Can Steez create (or write into) `dir`? Tries for real: makes the folder and a test file, then
 * removes whatever it made. Windows can refuse folders at the top of a drive (only administrators
 * may create them there) or in places Windows Security's ransomware protection guards.
 */
function canWrite(dir) {
  dir = path.resolve(dir);
  let firstMade;
  try {
    // mkdirSync says which folder it created first (undefined when they all existed).
    firstMade = fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.steez-write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, code: e.code || '', error: e.message || String(e) };
  } finally {
    // Remove only the (now empty) folders made here, one by one: never a folder that was already there.
    if (firstMade) {
      for (let d = dir; ; d = path.dirname(d)) {
        try {
          fs.rmdirSync(d);
        } catch {
          break;
        }
        if (same(d, firstMade) || path.dirname(d) === d) break;
      }
    }
  }
}

/** The plain-words version of a "not allowed" error for folder `dir`. */
function deniedMessage(dir) {
  return (
    `Windows won't let Steez create or write to ${dir}. This happens at the top of some drives, and in folders guarded by Windows Security's ransomware protection. ` +
    'Click “Choose a folder instead…” and pick a folder you made yourself on that drive (for example D:\\Games).'
  );
}

/** Every copy must match the original's size. */
function verifyCopies(from, to, files) {
  for (const f of files) {
    let size = -1;
    try {
      size = fs.statSync(path.join(to, f.rel)).size;
    } catch {
      /* missing */
    }
    if (size !== f.size) throw new Error(`Copy check failed for ${f.rel}. Nothing was removed; your data is still in ${from}.`);
  }
}

/** Copies `from` → `to`, checks every copy, then removes the originals. Throws if anything is off. */
function moveData(from, to, { control = from } = {}) {
  if (!fs.existsSync(from)) throw new Error(`The current data folder ${from} is missing.`);
  if (inside(to, from) || inside(from, to)) throw new Error('The new folder cannot be inside the old one (or the other way round).');
  // Only into an empty (or new) folder, so a failed move can clear what it copied without risk.
  const toWasEmpty = !fs.existsSync(to) || !fs.readdirSync(to).length;
  if (!toWasEmpty && !same(to, control)) throw new Error(`${to} already has files in it. Pick an empty folder.`);
  const files = listDataFiles(from);
  let bytes = 0;
  try {
    fs.mkdirSync(to, { recursive: true });
    for (const f of files) {
      const dest = path.join(to, f.rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(from, f.rel), dest);
      try {
        flushFile(dest); // on the disk before the originals are removed, or a power cut right after loses both
      } catch {
        /* a read-only file can't be opened to flush it: the size check below still applies */
      }
      bytes += f.size;
    }
    verifyCopies(from, to, files);
  } catch (e) {
    if (toWasEmpty && !same(to, control)) fs.rmSync(to, { recursive: true, force: true });
    throw e;
  }

  // Every copy checks out: point Steez at the new folder, then clear the old one.
  if (same(to, control)) fs.rmSync(path.join(control, POINTER), { force: true });
  else writeJson(path.join(control, POINTER), { dir: path.resolve(to), movedAt: Date.now() });
  let left = 0;
  const fromIsControl = same(from, control);
  for (const f of files) {
    if (fromIsControl && KEEP_IN_DEFAULT.has(f.rel)) continue;
    try {
      fs.rmSync(path.join(from, f.rel), { force: true });
    } catch {
      left++;
    }
  }
  for (const c of CACHES) fs.rmSync(path.join(from, c), { recursive: true, force: true, maxRetries: 2 });
  // Remove folders left empty (deepest first); folders that still hold something stay.
  const prune = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      // Leftovers of a save that never finished are not data: they go too.
      if (e.isFile() && /\.tmp$/i.test(e.name)) fs.rmSync(path.join(dir, e.name), { force: true });
      if (!e.isDirectory()) continue;
      const sub = path.join(dir, e.name);
      prune(sub);
      try {
        fs.rmdirSync(sub);
      } catch {
        /* not empty */
      }
    }
  };
  prune(from);
  if (!fromIsControl) {
    try {
      if (!fs.readdirSync(from).filter((n) => n !== 'lockfile').length) fs.rmSync(from, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  return { files: files.length, bytes, left };
}

module.exports = { canWrite, deniedMessage, POINTER, PENDING, RESULT, DATA_FOLDER_NAME, readJson, writeJson, same, inside, driveOf, sleepSync, listDataFiles, waitForRelease, moveData };
