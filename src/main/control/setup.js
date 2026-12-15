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
const { createControlBridge } = require('./bridge.cjs');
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
  const local = new InputHelper({ log });
  const store = createStore(userData, 'control', { settings: {}, rules: [], gifts: [], bridges: [] });
  let control = null;
  let panicError = ''; // the stop shortcut couldn't be registered: the page must not promise it works
  const fullState = () => ({ ...control.state(), bridge: bridge.info(), panicError });
  const push = () => control && send('steez:control', fullState());
  // Two-PC setups: the game PC runs Steez Control Bridge and the keys are pressed there.
  const bridge = createControlBridge({
    store,
    log,
    onChange: push,
    onPanic: () => control?.stop(),
    panicKey: () => store.data.settings?.panicKey || 'Ctrl+Shift+End',
  });
  const onBridge = () => store.data.settings?.target === 'bridge';
  const pick = () => (onBridge() ? bridge.input : local);
  const input = {
    get status() {
      return pick().status;
    },
    get error() {
      return pick().error;
    },
    start: () => pick().start(),
    keyDown: (k) => pick().keyDown(k),
    keyUp: (k) => pick().keyUp(k),
    typeText: (t) => pick().typeText(t),
    mouse: (...a) => pick().mouse(...a),
    foreground: () => pick().foreground(),
    processes: () => pick().processes(),
  };
  control = createControl({
    store,
    input,
    closeProgram: (exe, force) => (onBridge() ? bridge.input.closeProgram(exe, force) : closeProgram(exe, force)),
    openTarget: (t) => (onBridge() ? bridge.input.openTarget(t) : openTarget(t)),
    log,
    onChange: push,
  });
  local.on('status', push);
  // The network listener for the game PC only runs when "Another PC" is chosen.
  const syncBridge = () => (onBridge() ? bridge.start() : bridge.stop());
  syncBridge();
  // Only start the same-PC helper when it can be needed (rules exist, or the page asks).
  if (store.data.rules.length && !onBridge()) local.start();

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
    bridge.setPanicKey(key);
    if (key === panic) return;
    if (panic) globalShortcut.unregister(panic);
    panic = '';
    panicError = '';
    try {
      if (key && globalShortcut.register(key, () => control.stop())) panic = key;
      else {
        panicError = `${key} doesn't work as the stop shortcut: another app is using it. Pick another one under Safety.`;
        log.warn?.(`Computer Control: couldn't use ${key} as the stop shortcut (another app may have it).`);
      }
    } catch (e) {
      panicError = `${key} isn't a shortcut Windows accepts. Pick another one under Safety.`;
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
    return fullState();
  });
  ipcMain.handle('steez:control:save', (_e, patch) => {
    const s = control.save(patch || {});
    registerPanic();
    syncBridge();
    if (s.rules.length || s.settings.armed) input.start();
    return fullState();
  });
  ipcMain.handle('steez:control:test', (_e, steps) => withHelper(() => control.test(steps)));
  ipcMain.handle('steez:control:stop', async () => (await control.stop(), fullState()));
  ipcMain.handle('steez:control:bridgeAllow', (_e, id) => (bridge.allow(id), fullState()));
  ipcMain.handle('steez:control:bridgeDeny', (_e, id) => (bridge.deny(id), fullState()));
  ipcMain.handle('steez:control:bridgeForget', (_e, id) => (bridge.forget(id), fullState()));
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
    local.close();
    bridge.stop();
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
