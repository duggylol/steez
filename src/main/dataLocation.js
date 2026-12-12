// Where Steez keeps its data (settings, viewers, commands, subathon, queue, logins…).
//
// By default that is %APPDATA%\Steez on the C: drive, wherever Steez itself is installed.
// The streamer can move it to another drive. A move never happens while Steez is running:
// Settings writes a request file and restarts Steez, and the next start copies every file
// to the new folder (before anything opens them), checks the copies, points Steez at the new
// folder and only then removes the old files.
//
// The small control files below always stay in the default folder, so Steez can find its
// data again after a move:
//   data-location.json     { dir }           the folder in use, when it is not the default
//   data-move.json         { from, to }       a move waiting for the next start
//   data-move-result.json  { ok, from, to… }  what the last move did, shown once in the app
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { canWrite, deniedMessage, POINTER, PENDING, RESULT, DATA_FOLDER_NAME, readJson, writeJson, same, inside, driveOf, listDataFiles, waitForRelease, moveData } = require('./dataMove.cjs');
export { DATA_FOLDER_NAME };

const state = { control: '', dir: '', missing: '', lastMove: null };

/**
 * Call once at the very start, before anything uses the userData folder: finishes a move that
 * Settings asked for, then points Electron at the data folder in use.
 */
export function resolveDataDir() {
  const control = process.env.STEEZ_USER_DATA || app.getPath('userData');
  if (process.env.STEEZ_USER_DATA) app.setPath('userData', control);
  state.control = control;
  state.dir = control;

  const pendingFile = path.join(control, PENDING);
  const pending = readJson(pendingFile);
  if (pending?.from && pending?.to) {
    let claimed = false;
    try {
      fs.renameSync(pendingFile, pendingFile + '.running');
      claimed = true;
    } catch {
      /* another start is doing it */
    }
    if (claimed) {
      const result = { from: pending.from, to: pending.to, at: Date.now() };
      try {
        waitForRelease(pending.from);
        Object.assign(result, { ok: true }, moveData(pending.from, pending.to, { control }));
      } catch (e) {
        // "Not allowed" about the new folder (not a locked file in the old one) gets the plain-words help.
        const denied = ['EPERM', 'EACCES'].includes(e.code) && (!e.path || inside(e.path, pending.to));
        Object.assign(result, { ok: false, error: denied ? deniedMessage(pending.to) : e.message || String(e) });
      }
      try {
        writeJson(path.join(control, RESULT), result);
      } catch {
        /* ignore */
      }
      fs.rmSync(pendingFile + '.running', { force: true });
    }
  }

  const loc = readJson(path.join(control, POINTER));
  if (loc?.dir && !same(loc.dir, control)) {
    if (fs.existsSync(driveOf(loc.dir)) && fs.existsSync(loc.dir)) state.dir = path.resolve(loc.dir);
    else state.missing = path.resolve(loc.dir);
  }
  if (!same(state.dir, app.getPath('userData'))) app.setPath('userData', state.dir);
  state.lastMove = readJson(path.join(control, RESULT));
  return { ...state };
}

/** The folder Steez's data was moved to, when it is missing (e.g. a drive that is unplugged). */
export const missingDataDir = () => state.missing;
export const defaultDataDir = () => state.control;
export const dataMoved = () => !same(state.dir, state.control);

function drives() {
  const out = [];
  if (process.platform !== 'win32') return out;
  for (let c = 67; c <= 90; c++) {
    const root = String.fromCharCode(c) + ':\\';
    try {
      const s = fs.statfsSync(root);
      const total = s.blocks * s.bsize;
      if (total > 0) out.push({ root, letter: root.slice(0, 2), free: s.bavail * s.bsize, total });
    } catch {
      /* no such drive */
    }
  }
  return out;
}

/** What Settings shows about the data folder. */
export function dataInfo() {
  // STEEZ_TEST_INSTALL_DIR: lets a test pretend Steez is installed somewhere else.
  const installDir = process.env.STEEZ_TEST_INSTALL_DIR || path.dirname(process.execPath);
  const files = listDataFiles(state.dir);
  return {
    dir: state.dir,
    defaultDir: state.control,
    onDefault: same(state.dir, state.control),
    dataDrive: driveOf(state.dir).slice(0, 2),
    defaultDrive: driveOf(state.control).slice(0, 2),
    installDir,
    installDrive: driveOf(installDir).slice(0, 2),
    packaged: app.isPackaged || !!process.env.STEEZ_TEST_INSTALL_DIR,
    bytes: files.reduce((n, f) => n + f.size, 0),
    files: files.length,
    drives: drives(),
    lastMove: state.lastMove,
  };
}

/** The folder a move to `drive` (e.g. "D:") would use. */
export function folderForDrive(drive) {
  const root = String(drive || '').slice(0, 1).toUpperCase() + ':\\';
  if (driveOf(state.control) === root) return state.control;
  // The top of the drive first; if Windows won't allow a folder there, next to the Steez program
  // folder when Steez is installed on that drive (the streamer could install there, so it's allowed).
  const candidates = [path.join(root, DATA_FOLDER_NAME)];
  const installDir = process.env.STEEZ_TEST_INSTALL_DIR || path.dirname(process.execPath);
  const beside = path.join(path.dirname(installDir), DATA_FOLDER_NAME);
  if (driveOf(installDir) === root && !candidates.some((c) => same(c, beside))) candidates.push(beside);
  const usable = (c) => (!fs.existsSync(c) || !fs.readdirSync(c).length) && canWrite(c).ok;
  return candidates.find(usable) || candidates[0];
}

/** Checks a move to `to` and saves it for the next start. Throws a readable error if it cannot work. */
export function requestMove(to) {
  to = path.resolve(String(to || ''));
  const from = state.dir;
  if (!path.isAbsolute(to)) throw new Error('Pick a folder for your data.');
  if (same(to, from)) throw new Error('Your data is already there.');
  if (inside(to, from) || inside(from, to)) throw new Error('Pick a folder outside the current data folder.');
  if (app.isPackaged && inside(to, path.dirname(process.execPath)))
    throw new Error('Pick a folder outside the Steez program folder — updates replace everything in there.');
  if (!fs.existsSync(driveOf(to))) throw new Error(`Drive ${driveOf(to)} is not available.`);
  if (!same(to, state.control) && fs.existsSync(to) && fs.readdirSync(to).length)
    throw new Error(`${to} already has files in it. Pick an empty folder.`);
  const bytes = listDataFiles(from).reduce((n, f) => n + f.size, 0);
  try {
    const s = fs.statfsSync(driveOf(to));
    if (s.bavail * s.bsize < bytes + 200 * 1024 * 1024) throw new Error(`Not enough free space on ${driveOf(to)}.`);
  } catch (e) {
    if (/free space/.test(e.message)) throw e;
  }
  if (!same(to, state.control) && !canWrite(to).ok) throw new Error(deniedMessage(to));
  writeJson(path.join(state.control, PENDING), { from, to, requestedAt: Date.now() });
  fs.rmSync(path.join(state.control, RESULT), { force: true });
  return { from, to, bytes };
}

/** Forget the last move's result once the app has shown it. */
export function clearMoveResult() {
  state.lastMove = null;
  fs.rmSync(path.join(state.control, RESULT), { force: true });
}
