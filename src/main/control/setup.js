// Wires Computer Control into the app: the input helper, the rules engine, TikTok events from the
// bot's event bus, the panic shortcut, and the window.steez.control API (see preload.cjs).
import { globalShortcut, shell } from 'electron';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../store.js';

const require = createRequire(import.meta.url);
const { InputHelper } = require('./input.cjs');
const { createControl } = require('./engine.cjs');
const LIKES_PAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'likes.html');

/** Close a program by its .exe name, like Task Manager's End task (force) or a normal close. */
function closeProgram(exe, force) {
  return new Promise((resolve, reject) => {
    execFile('taskkill', ['/IM', exe, ...(force ? ['/F'] : [])], { windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve();
      const msg = String(stderr || stdout || err.message).trim();
      reject(new Error(/not found/i.test(msg) ? `${exe} isn't running.` : msg.slice(0, 200)));
    });
  });
}

async function openTarget(target) {
  if (/^https?:\/\//i.test(target)) return shell.openExternal(target);
  const err = await shell.openPath(target);
  if (err) throw new Error(err);
}

export function setupComputerControl({ ipcMain, send, bot, userData, log = console, quitHooks = [] }) {
  const input = new InputHelper({ log });
  const store = createStore(userData, 'control', { settings: {}, rules: [], gifts: [] });
  const control = createControl({
    store,
    input,
    closeProgram,
    openTarget,
    log,
    onChange: (state) => send('steez:control', state),
  });
  input.on('status', () => send('steez:control', control.state()));
  // Only start the helper when it can be needed (rules exist, or the page asks).
  if (store.data.rules.length) input.start();

  // TikTok LIVE events (queueup/index.cjs puts them on the bot's event bus).
  bot.on('tiktok:gift', (g) => control.handle({ type: 'gift', ...g }));
  bot.on('tiktok:like', (d) => control.handle({ type: 'likes', ...d }));
  for (const t of ['follow', 'share', 'chat', 'subscribe']) bot.on(`tiktok:${t}`, (d) => control.handle({ type: t, ...d }));
  let room = null;
  bot.on('tiktok:status', (st) => {
    control.setTikTok(st?.status);
    if (st?.status === 'live' && st.roomId && st.roomId !== room) {
      room = st.roomId;
      control.newLive();
    }
  });

  // The panic shortcut works anywhere, even in a fullscreen game.
  let panic = '';
  function registerPanic() {
    const key = control.state().settings.panicKey;
    if (key === panic) return;
    if (panic) globalShortcut.unregister(panic);
    panic = '';
    try {
      if (key && globalShortcut.register(key, () => control.stop())) panic = key;
      else log.warn?.(`Computer Control: couldn't use ${key} as the stop shortcut (another app may have it).`);
    } catch (e) {
      log.warn?.(`Computer Control: ${key} isn't a valid shortcut (${e.message}).`);
    }
  }
  registerPanic();

  const withHelper = async (fn) => {
    input.start();
    return fn();
  };
  ipcMain.handle('steez:control:get', () => {
    input.start();
    return control.state();
  });
  ipcMain.handle('steez:control:save', (_e, patch) => {
    const s = control.save(patch || {});
    registerPanic();
    if (s.rules.length || s.settings.armed) input.start();
    return s;
  });
  ipcMain.handle('steez:control:test', (_e, steps) => withHelper(() => control.test(steps)));
  ipcMain.handle('steez:control:stop', () => control.stop());
  ipcMain.handle('steez:control:processes', () => withHelper(() => input.processes()));
  ipcMain.handle('steez:control:detectGame', () => withHelper(async () => {
    await new Promise((r) => setTimeout(r, 5000));
    return input.foreground();
  }));

  quitHooks.push(() => {
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* ignore */
    }
    input.close();
  });
  /** The like-goal text overlay (OBS / TikTok LIVE Studio). Called once the local server exists. */
  function mount(router) {
    router.get('/overlay/likes', (_req, res) => res.type('html').send(fs.readFileSync(LIKES_PAGE, 'utf8')));
    router.get('/overlay/likes/state', (req, res) => res.set('Cache-Control', 'no-store').json(control.nextLikeGoal(String(req.query.rule || ''))));
  }
  const overlay = {
    id: 'like-goal',
    module: 'TikTok',
    name: 'Like goal',
    path: '/overlay/likes',
    description:
      'Simple text: how many likes until the next like goal on the Computer Control page, live. Works in OBS and TikTok LIVE Studio (Link source). ' +
      'Change it in the link: ?text=*{left}* likes until {name} · ?size=64 · ?color=ffffff · ?accent=fe2c55 · ?align=left · ?rule=<rule name>.',
    width: 1000,
    height: 160,
  };
  return { control, mount, overlay };
}
