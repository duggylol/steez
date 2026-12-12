// Saving and loading Steez's data files so a power cut or crash can't wipe them.
//
// Saving: the new text goes to `<file>.tmp` and is forced onto the disk (fsync) before it replaces
// the file, and the previous version is kept as `<file>.bak`. Without the fsync, Windows can
// finish the rename but lose the file's contents when the power goes, leaving an empty file.
//
// Loading: if the file is unreadable, the newer of `.bak` (the save before) and `.tmp` is used.
// A copy much older than the damaged file is still loaded (better than nothing) but reported as
// not recovered, so the streamer is told and offered a backup. Anything that couldn't be read is
// kept as `<file>.corrupt-<time>`.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** A fallback copy this much older than the damaged file isn't "the save just before it". */
const STALE_MS = 15 * 60000;

/** Files that could not be read at start-up this session: { file, name, recovered: 'bak'|'tmp'|null }. */
const problems = [];

function fsyncWrite(file, text) {
  const fd = fs.openSync(file, 'w');
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Write `text` to `file` so that a crash or power cut leaves either the old or the new version. */
function writeFileDurable(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fsyncWrite(tmp, text);
  try {
    if (fs.existsSync(file)) {
      try {
        fs.renameSync(file, file + '.bak');
      } catch {
        /* locked for a moment (antivirus, indexing): keep going without a fresh .bak this time */
      }
    }
    fs.renameSync(tmp, file);
  } catch {
    // Antivirus or file indexing can briefly lock a file on Windows: write it in place instead.
    fsyncWrite(file, text);
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* still being scanned; harmless, it is replaced on the next save */
    }
  }
}

function tryParse(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.trim() || text.charCodeAt(0) === 0) return undefined;
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
const mtime = (file) => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};

/**
 * Read a JSON data file, falling back to the copy before it when the file is damaged.
 * Returns { data, existed, recovered } — `data` is undefined when nothing usable was found.
 */
function readJsonRecover(file, name = path.basename(file)) {
  const existed = fs.existsSync(file);
  const main = existed ? tryParse(file) : undefined;
  if (main !== undefined) return { data: main, existed: true, recovered: null };
  // The newest readable copy: .tmp is newer than .bak if the process died between the two renames.
  const copies = [
    ['bak', file + '.bak'],
    ['tmp', file + '.tmp'],
  ]
    .map(([how, f]) => ({ how, f, at: mtime(f), data: tryParse(f) }))
    .filter((c) => c.data !== undefined)
    .sort((a, b) => b.at - a.at);
  const best = copies[0];
  if (best) {
    if (existed) keepBroken(file);
    const stale = existed && mtime(file) - best.at > STALE_MS;
    problems.push({ file, name, recovered: stale ? null : best.how });
    return { data: best.data, existed: true, recovered: stale ? null : best.how, stale };
  }
  if (existed) {
    keepBroken(file);
    problems.push({ file, name, recovered: null });
  }
  return { data: undefined, existed, recovered: null };
}

function keepBroken(file) {
  try {
    fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`);
  } catch {
    /* nothing more to do */
  }
}

module.exports = { writeFileDurable, readJsonRecover, problems, STALE_MS };
