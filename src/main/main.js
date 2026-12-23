// Steez — main process.
// Launch sequence: splash (animation + update check) → core services (bot, local server,
// feature modules) → main window fades in.
import { app, BrowserWindow, ipcMain, shell, clipboard, dialog } from 'electron';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createStore } from './store.js';
import { createFeatures, registerBotFeatures } from './features.js';
import { runBootUpdate, createBackgroundUpdater, updateLog } from './updater.js';
import { findSongSeek, findQueueUp, describeImports } from './importer.js';
import { xmasOverlays, XMAS_STINGER_DIR } from './xmasOverlays.js';
import { setupTvWindow } from './tvWindow.js';
import { resolveDataDir, missingDataDir, dataMoved, defaultDataDir, dataInfo, folderForDrive, requestMove, clearMoveResult, DATA_FOLDER_NAME } from './dataLocation.js';

const require = createRequire(import.meta.url);
// Testing: run with a throwaway profile, and optionally save screenshots of every page.
// Also finishes a data move asked for in Settings, and points Steez at the folder in use.
resolveDataDir();
// Put back a backup chosen in Settings → Backups (before anything reads the data).
const { createBackups, applyPendingRestore, takeRestoreResult } = require('./backups.cjs');
const { problems: dataProblems } = require('./safeFile.cjs');
try {
  applyPendingRestore(app.getPath('userData'));
} catch (e) {
  console.error('[restore]', e);
}
let lastRestore = takeRestoreResult(app.getPath('userData'));
let backups = null;
const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../..');
const DEV = process.env.STEEZ_DEV === '1';
const API_KEY = crypto.randomBytes(24).toString('hex'); // per-launch secret for the local API

/** Feature modules (CommonJS) living in src/main/<name>/index.cjs */
const FEATURE_MODULES = ['songseek', 'queueup', 'subathon', 'chests'];

let win = null;
let splash = null;
let booting = true;
let server = null;
let steez = null; // app settings store
let updater = null;
let twitchHub = null;
let log = console;
const overlays = [];
const quitHooks = [];
let features = null; // every on/off feature switch (see features.js)
let computerControl = null; // TikTok → keyboard/mouse actions (see control/)

const send = (channel, payload) => {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, payload);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readAppConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'app-config.json'), 'utf8'));
  } catch {
    return {};
  }
}

// The Steez Twitch application (public client, redirect http://localhost:43111). A Client ID is
// a public identifier, not a secret — it appears in every Twitch login URL.
const BUILTIN_TWITCH_CLIENT_ID = 'ozc63b300yxoa4w6vwygci39njppml';
// SteezBot relay (relay/ — Cloudflare Worker). Empty until deployed with `npm run relay:setup`.
const BUILTIN_RELAY_URL = 'https://steez-relay.steezbot.workers.dev';
const twitchClientId = () => steez?.get('twitchClientId') || readAppConfig().twitchClientId || BUILTIN_TWITCH_CLIENT_ID;

// ─── Splash ─────────────────────────────────────────────────────
function createSplash() {
  const w = new BrowserWindow({
    width: 440,
    height: 250,
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    center: true,
    backgroundColor: '#0b0c12',
    title: 'Steez',
    icon: path.join(ROOT, 'build', 'icon.png'),
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  w.removeMenu();
  w.loadFile(path.join(here, 'splash.html'));
  w.once('ready-to-show', () => {
    if (w.isDestroyed()) return;
    w.show();
    run(w, `splash.version(${JSON.stringify('v' + app.getVersion())})`);
    if (process.env.STEEZ_SNAPSHOTS) {
      setTimeout(async () => {
        if (w.isDestroyed()) return;
        fs.mkdirSync(process.env.STEEZ_SNAPSHOTS, { recursive: true });
        fs.writeFileSync(path.join(process.env.STEEZ_SNAPSHOTS, 'splash.png'), (await w.webContents.capturePage()).toPNG());
      }, 1250);
    }
  });
  return w;
}
function run(w, js) {
  if (!w || w.isDestroyed()) return Promise.resolve();
  return w.webContents.executeJavaScript(js).catch(() => {});
}
const say = (text, pct) => run(splash, `splash.set(${JSON.stringify(text)}, ${pct == null ? 'null' : pct})`);

// ─── Core services ──────────────────────────────────────────────
async function startCore() {
  const userData = app.getPath('userData');
  const appData = app.getPath('appData');
  steez = createStore(userData, 'steez', { twitchClientId: '', checkUpdatesOnLaunch: true, importsDone: {}, windowBounds: null });

  // The bot reads these on import.
  process.env.STEEZ_BOT_DATA = path.join(userData, 'bot');
  const { config } = await import('./bot/config.js');
  const botLogger = await import('./bot/logger.js');
  log = botLogger.log;
  const logFile = path.join(userData, 'steez.log');
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.writeFileSync(logFile, '');
  } catch {
    /* ignore */
  }

  // Twitch app: a custom one from Settings → app-config.json → the built-in Steez app.
  const songseek = findSongSeek(appData);
  config.clientId = twitchClientId();
  config.relayUrl = (readAppConfig().relayUrl || BUILTIN_RELAY_URL).replace(/\/$/, '');

  const { startBot, connectBot, bot } = await import('./bot/index.js');
  const { storeToken } = await import('./bot/twitch/auth.js');
  const { db, save: saveBotDb } = await import('./bot/store.js');
  const { createHub, broadcast } = await import('./bot/web/hub.js');
  const { createBotRouter } = await import('./bot/web/api.js');
  const { createServer } = await import('./server.js');
  const { createTwitchHub } = await import('./twitchHub.js');

  await startBot({ openUrl: (url) => shell.openExternal(url) });
  features = createFeatures({ onChange: (list) => send('steez:features', list), log });
  registerBotFeatures(features, { db, save: saveBotDb, bot });
  {
    // Import accounts: StreamElements / Streamlabs points, commands, timers, quotes
    const { registerAccountImport } = await import('./accounts/index.js');
    const { flush: flushBotDb } = await import('./bot/store.js');
    registerAccountImport({ ipcMain, parent: () => win, send, log, bot, db, flush: flushBotDb, dataDir: process.env.STEEZ_BOT_DATA });
  }
  {
    // Computer Control: TikTok likes, gifts and more press keys / close programs (see control/).
    const { setupComputerControl } = await import('./control/setup.js');
    computerControl = setupComputerControl({ ipcMain, send, bot, userData, log, quitHooks });
  }
  {
    // Giveaways, polls, bets, heists, raid bosses and trivia rounds that are running when Steez
    // closes are saved and picked up again on the next launch (see bot/session.js).
    const { touch } = await import('./bot/session.js');
    const { flush } = await import('./bot/store.js');
    quitHooks.push(() => {
      touch();
      flush();
    });
  }

  // Import a still-valid SongSeek Twitch login so returning users are connected immediately.
  if (!db.auth.broadcaster && !steez.get('importsDone').songseekTwitch && songseek?.data?.twitchTokens?.access_token) {
    try {
      await storeToken('broadcaster', songseek.data.twitchTokens.access_token, songseek.data.twitchClientId || config.clientId);
      log.info('Imported your Twitch login from SongSeek.');
    } catch (e) {
      log.warn('SongSeek Twitch login could not be imported:', e.message);
    }
    steez.merge({ importsDone: { ...steez.get('importsDone'), songseekTwitch: true } });
  }

  // Local server: UI + overlays + bot API + websockets.
  server = createServer({ rendererDir: path.join(ROOT, 'dist'), log });
  const keyOk = (req) => {
    try {
      return new URL(req.url, 'http://x').searchParams.get('key') === API_KEY;
    } catch {
      return false;
    }
  };
  server.addUpgrade('/ws', createHub({ isAuthed: keyOk }));
  server.router.use(createBotRouter({ key: API_KEY, openUrl: (u) => shell.openExternal(u) }));
  botLogger.setLogSink((line) => {
    broadcast('log', line, { dashboardOnly: true });
    try {
      fs.appendFileSync(logFile, `[${new Date(line.t).toISOString()}] ${line.level.toUpperCase()} ${line.msg}\n`);
    } catch {
      /* ignore */
    }
  });

  twitchHub = createTwitchHub();
  twitchHub.onStatus((s) => send('steez:twitch', s));

  overlays.push(
    { id: 'alerts', module: 'Bot', name: 'Alerts & widgets', path: '/overlay/alerts', description: 'Follows, subs, raids, achievements, shop effects, raid boss, polls, bets, hype meter.', width: 1920, height: 1080 },
    { id: 'alerts-only', module: 'Bot', name: 'Alerts only', path: '/overlay/alerts?widgets=alerts', description: 'Just the event alerts with sound and TTS.', width: 1920, height: 1080 },
    { id: 'effects', module: 'Bot', name: 'Shop effects', path: '/overlay/alerts?widgets=effects', description: 'Confetti, emote rain, TTS, shake, spotlight.', width: 1920, height: 1080 },
    { id: 'boss', module: 'Bot', name: 'Raid boss', path: '/overlay/alerts?widgets=boss', description: 'Boss HP bar and top attackers.', width: 1920, height: 1080 },
    { id: 'wheel', module: 'Bot', name: 'Gift spin wheel', path: '/overlay/wheel', description: 'Half a spin wheel slides in from the right when someone gifts 5+ subs at once (one spin per 5), spins, then hides. Edit the wheel under Spin Wheel.', width: 1920, height: 1080 },
    { id: 'jackpot', module: 'Bot', name: 'Jackpot', path: '/overlay/jackpot', description: 'The !jackpot reel: slides up when a round starts, rolls to the winner, slides away when it’s done.', width: 1280, height: 400 },
    { id: 'plinko', module: 'Bot', name: 'Plinko', path: '/overlay/plinko', description: 'The !plinko board: slides up when someone drops balls, each viewer’s balls in their own color, slides away when it’s quiet.', width: 1000, height: 1000 },
    { id: 'poll', module: 'Bot', name: 'Polls & bets', path: '/overlay/alerts?widgets=poll,bets', description: 'Live poll and betting pools.', width: 1920, height: 1080 },
    ...xmasOverlays,
  );
  computerControl.mount(server.router);
  overlays.push(computerControl.overlay);

  // Feature modules (SongSeek, QueueUp)
  const imports = { songseek, queueup: findQueueUp(appData) };
  for (const name of FEATURE_MODULES) {
    const entry = path.join(here, name, 'index.cjs');
    if (!fs.existsSync(entry)) continue;
    const prefix = `[${name}]`;
    const ctx = {
      name,
      app,
      ipcMain,
      shell,
      clipboard,
      dialog,
      BrowserWindow,
      send,
      getWindow: () => win,
      userData,
      appRoot: ROOT,
      resourcesPath: app.isPackaged ? process.resourcesPath : path.join(ROOT, 'resources'),
      isPackaged: app.isPackaged,
      createStore: (file, defaults) => createStore(userData, file, defaults),
      imports,
      importsDone: () => steez.get('importsDone') || {},
      markImported: (key) => steez.merge({ importsDone: { ...steez.get('importsDone'), [key]: Date.now() } }),
      twitch: twitchHub,
      server,
      checkKey: (req) => {
        if (req.headers['x-steez-key'] === API_KEY) return true;
        try {
          return new URL(req.url, 'http://x').searchParams.get('key') === API_KEY;
        } catch {
          return false;
        }
      },
      overlays: { register: (o) => overlays.push({ module: name, ...o }) },
      features: { register: (f) => features.register(f), changed: () => features.notify() },
      log: { info: (...a) => log.info(prefix, ...a), warn: (...a) => log.warn(prefix, ...a), error: (...a) => log.error(prefix, ...a) },
      onQuit: (fn) => quitHooks.push(fn),
    };
    try {
      const mod = require(entry);
      await mod.init(ctx);
      log.info(`${name} module loaded`);
    } catch (e) {
      log.error(`${name} module failed to load: ${e.stack || e.message}`);
    }
  }

  // Nothing runs on its own: the first time this version starts (new or existing install),
  // every feature is switched off and the streamer turns on what they want. Same when some data
  // couldn't be read at start-up (power cut): fresh defaults must not start replying or moderating.
  const lostData = dataProblems.some((p) => !p.recovered);
  if (!steez.get('featuresResetV1') || lostData) {
    await features.resetAllOff();
    steez.set('featuresResetV1', Date.now());
    steez.flush();
    log.info('All features switched off — turn on what you want from the Dashboard.');
  }

  const port = await server.listen();
  config.publicUrl = `http://127.0.0.1:${port}`;
  log.info(`Local server on http://127.0.0.1:${port}`);
  connectBot();
  const { startModPanel } = await import('./modPanel.js');
  startModPanel({ send, version: app.getVersion() });
  void bot;
}

// ─── Main window ────────────────────────────────────────────────
/** Steez's windows never navigate away (a dropped link, a stray redirect): outside pages would get window.steez. */
function keepInApp(w) {
  w.webContents.on('will-navigate', (e, url) => {
    const ours = url.startsWith(server.url('/')) || (DEV && url.startsWith('http://127.0.0.1:5173'));
    if (ours) return;
    e.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });
}

async function createWindow() {
  const b = steez.get('windowBounds');
  win = new BrowserWindow({
    width: b?.width || 1400,
    height: b?.height || 880,
    x: b?.x,
    y: b?.y,
    minWidth: 1080,
    minHeight: 680,
    frame: false,
    show: false,
    backgroundColor: '#0b0c12',
    title: 'Steez',
    icon: path.join(ROOT, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // preload requires the per-module preload files
      backgroundThrottling: false, // keeps YouTube/SoundCloud playback and timers running when minimised
    },
  });
  win.removeMenu();
  if (b?.maximized) win.maximize();
  win.on('maximize', () => send('win:maximized', true));
  win.on('unmaximize', () => send('win:maximized', false));
  const saveBounds = () => {
    if (!win || win.isDestroyed()) return;
    steez.set('windowBounds', { ...win.getNormalBounds(), maximized: win.isMaximized() });
  };
  win.on('close', saveBounds);
  win.on('closed', () => chatWin && !chatWin.isDestroyed() && chatWin.close()); // the chat pop-out goes with Steez
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  const ready = new Promise((r) => win.once('ready-to-show', r));
  keepInApp(win);
  await win.loadURL(DEV ? 'http://127.0.0.1:5173' : server.url('/'));
  await ready;
}

// ─── Twitch Chat pop-out window ─────────────────────────────────
let chatWin = null;
async function openChatPopout() {
  if (chatWin && !chatWin.isDestroyed()) {
    if (chatWin.isMinimized()) chatWin.restore();
    return chatWin.focus();
  }
  const b = steez.get('chatPopoutBounds');
  chatWin = new BrowserWindow({
    width: b?.width || 440,
    height: b?.height || 820,
    x: b?.x,
    y: b?.y,
    minWidth: 300,
    minHeight: 300,
    backgroundColor: '#0e0e10',
    title: 'Twitch Chat · Steez',
    icon: path.join(ROOT, 'build', 'icon.png'),
    alwaysOnTop: !!b?.onTop,
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  chatWin.removeMenu();
  const save = () => chatWin && !chatWin.isDestroyed() && steez.set('chatPopoutBounds', { ...chatWin.getNormalBounds(), onTop: chatWin.isAlwaysOnTop() });
  chatWin.on('close', save);
  chatWin.on('closed', () => (chatWin = null));
  chatWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  keepInApp(chatWin);
  await chatWin.loadURL(DEV ? 'http://127.0.0.1:5173/?popout=chat' : server.url('/?popout=chat'));
}

// ─── IPC (shell-level) ──────────────────────────────────────────
function registerIpc() {
  ipcMain.handle('steez:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    dev: DEV,
    packaged: app.isPackaged,
    apiKey: API_KEY,
    port: server?.port,
    baseUrl: server ? server.url('') : null,
  }));
  ipcMain.handle('steez:settings:get', () => ({ ...steez.all(), builtinTwitchApp: BUILTIN_TWITCH_CLIENT_ID }));
  ipcMain.handle('steez:settings:set', async (_e, patch) => {
    steez.merge(patch || {});
    if ('twitchClientId' in (patch || {})) {
      const { config } = await import('./bot/config.js');
      config.clientId = twitchClientId();
    }
    return { ...steez.all(), builtinTwitchApp: BUILTIN_TWITCH_CLIENT_ID };
  });
  ipcMain.handle('steez:overlays', () => ({
    baseUrl: server ? server.url('') : '',
    // Some overlays live on another server (the subathon TV screen) and resolve their URL now.
    list: overlays.map((o) => (typeof o.url === 'function' ? { ...o, url: o.url() || '' } : o)),
  }));
  // Stinger videos: OBS needs a real file on disk, so copy it out of the app to VideosSteez Stingers.
  ipcMain.handle('steez:overlays:saveFile', (e, id) => {
    const o = overlays.find((x) => x.id === id && x.file);
    if (!o) throw new Error('No video for that overlay.');
    const dir = path.join(app.getPath('videos'), 'Steez Stingers');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, o.file);
    fs.writeFileSync(dest, fs.readFileSync(path.join(here, ...XMAS_STINGER_DIR, o.file)));
    shell.showItemInFolder(dest);
    return dest;
  });
  ipcMain.handle('steez:imports', () => describeImports(app.getPath('appData')));
  ipcMain.handle('steez:features:list', () => (features ? features.list() : []));
  ipcMain.handle('steez:features:set', (_e, id, on) => features.set(String(id), !!on));
  ipcMain.handle('steez:twitch:status', () => twitchHub?.status());
  ipcMain.handle('steez:twitch:login', async () => {
    await twitchHub.login();
    return twitchHub.status();
  });
  ipcMain.handle('steez:update:state', () => updater?.state);
  ipcMain.handle('steez:update:check', () => updater?.check());
  ipcMain.handle('steez:update:install', () => {
    // Only shut things down when there really is an update to install.
    if (updater?.state?.status !== 'ready') return false;
    if (!updater.canInstall()) {
      dialog.showErrorBox('Not enough free space', 'Steez needs about 1 GB free on the drive it is installed on to update. Free up some space, then try again.');
      return false;
    }
    for (const fn of quitHooks) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
    return updater?.install();
  });
  ipcMain.handle('steez:open', (_e, url) => {
    if (/^https?:\/\//i.test(String(url))) shell.openExternal(String(url));
  });
  ipcMain.handle('steez:copy', (_e, text) => {
    clipboard.writeText(String(text ?? ''));
    return true;
  });
  ipcMain.handle('steez:openLogs', () => shell.openPath(app.getPath('userData')));
  ipcMain.handle('steez:data:info', () => dataInfo());
  setupTvWindow({ ipcMain }); // the subathon TV screen in its own window, sound only on the TV
  ipcMain.handle('steez:backups:list', () => {
    const seen = new Set();
    const problems = dataProblems.filter((p) => !seen.has(p.file) && seen.add(p.file)).map(({ name, recovered }) => ({ name, recovered }));
    const list = backups?.list() || createBackups({ dir: app.getPath('userData') }).list();
    const hold = (backups || createBackups({ dir: app.getPath('userData') })).hold();
    return { backups: list.map(({ hash, ...b }) => b), problems, hold, paused: !!backups?.paused, lastRestore };
  });
  // "Keep my current data": the streamer doesn't want a backup back; automatic backups resume.
  ipcMain.handle('steez:backups:keep', () => (backups || createBackups({ dir: app.getPath('userData') })).clearHold());
  ipcMain.handle('steez:backups:ack', () => (lastRestore = null));
  ipcMain.handle('steez:backups:create', () => {
    const b = backups || createBackups({ dir: app.getPath('userData') });
    return b.snapshot('manual', { force: true });
  });
  ipcMain.handle('steez:backups:open', () => {
    const dir = path.join(app.getPath('userData'), 'backups');
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });
  // Restoring happens on the next start, before anything reads the data.
  ipcMain.handle('steez:backups:restore', (_e, id) => {
    (backups || createBackups({ dir: app.getPath('userData') })).requestRestore(String(id));
    setTimeout(() => {
      app.relaunch();
      app.quit();
    }, 400);
    return true;
  });
  ipcMain.handle('steez:data:ackMove', () => clearMoveResult());
  // Move everything Steez saved to another drive or folder. Checks it now, does it on the next start.
  ipcMain.handle('steez:data:move', async (e, opts = {}) => {
    let to = opts.drive ? folderForDrive(opts.drive) : opts.folder;
    if (opts.choose) {
      const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
        title: 'Choose where Steez keeps its data',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (r.canceled || !r.filePaths[0]) return { canceled: true };
      to = r.filePaths[0];
      const empty = !fs.readdirSync(to).length;
      if (!empty && path.basename(to).toLowerCase() !== DATA_FOLDER_NAME.toLowerCase()) to = path.join(to, DATA_FOLDER_NAME);
    }
    const move = requestMove(to);
    if (opts.dryRun) {
      // Only checking: put things back as they were.
      fs.rmSync(path.join(defaultDataDir(), 'data-move.json'), { force: true });
      return { ...move, dryRun: true };
    }
    setTimeout(() => {
      app.relaunch();
      app.quit();
    }, 400);
    return move;
  });
  ipcMain.handle('steez:chat:popout', () => openChatPopout());
  ipcMain.handle('steez:chat:onTop', (e, on) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w || w === win) return false;
    w.setAlwaysOnTop(!!on);
    steez.set('chatPopoutBounds', { ...w.getNormalBounds(), onTop: !!on });
    return w.isAlwaysOnTop();
  });
  ipcMain.handle('steez:chat:isPopout', (e) => BrowserWindow.fromWebContents(e.sender) === chatWin);
  ipcMain.handle('win:minimize', () => win?.minimize());
  ipcMain.handle('win:maximize', () => (win?.isMaximized() ? win.unmaximize() : win?.maximize()));
  ipcMain.handle('win:close', () => win?.close());
  ipcMain.handle('win:isMaximized', () => !!win?.isMaximized());
}

// ─── Lifecycle ──────────────────────────────────────────────────
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.setAppUserModelId('gg.steez.app');

  app.whenReady().then(async () => {
    // The data was moved to a drive that isn't there (unplugged?): don't start over with empty data.
    if (missingDataDir()) {
      const pick = dialog.showMessageBoxSync({
        type: 'warning',
        title: 'Steez',
        message: "Steez can't find your data",
        detail: `Your Steez data is in ${missingDataDir()}, but that drive or folder isn't available right now. Connect the drive, then click Try again.`,
        buttons: ['Try again', 'Quit'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (pick !== 0) return app.exit(0);
      app.relaunch();
      return app.exit(0);
    }
    registerIpc();
    splash = createSplash();
    const minimum = sleep(process.env.STEEZ_SNAPSHOTS ? 3000 : 1600); // let the intro animation finish
    try {
      const settingsPeek = createStore(app.getPath('userData'), 'steez', { checkUpdatesOnLaunch: true });
      const r = await runBootUpdate({ say, enabled: settingsPeek.get('checkUpdatesOnLaunch') !== false });
      updateLog(`boot update result: ${r.reason}`);
    } catch (e) {
      updateLog('boot update threw, continuing: ' + (e?.message || e));
    }
    try {
      say('Starting', null);
      await startCore();
      // Automatic backups. None this session if some data couldn't be read (keeps the good ones).
      backups = createBackups({ dir: app.getPath('userData'), log: log || console });
      const lost = dataProblems.filter((p) => !p.recovered);
      if (lost.length) backups.pause({ names: [...new Set(lost.map((p) => p.name))] });
      backups.start();
      say('Loading interface', null);
      await createWindow();
    } catch (e) {
      console.error('[startup]', e);
      dialog.showErrorBox('Steez failed to start', String(e?.stack || e));
    }
    await minimum;
    await run(splash, 'splash.out()');
    await sleep(260);
    if (splash && !splash.isDestroyed()) splash.destroy();
    splash = null;
    win?.show();
    booting = false;
    updater = createBackgroundUpdater({ onState: (s) => send('steez:update', s) });
    setTimeout(() => updater.check(), 60_000);
    if (process.env.STEEZ_SNAPSHOTS) snapshotPages(process.env.STEEZ_SNAPSHOTS);
    // OBS file sources may still point at the now-playing page in the old default folder: keep it fresh there.
    if (dataMoved()) {
      try {
        fs.copyFileSync(path.join(app.getPath('userData'), 'songseek-overlay.html'), path.join(defaultDataDir(), 'songseek-overlay.html'));
      } catch {
        /* SongSeek off */
      }
    }
  });

  /** Dev/test helper: screenshot each page into `dir`, then quit. */
  async function snapshotPages(dir) {
    fs.mkdirSync(dir, { recursive: true });
    const routes = (process.env.STEEZ_SNAPSHOT_ROUTES || 'home,music,queue,gifts,commands,moderation,loyalty,games,overlays,settings').split(',');
    win.setSize(1400, 880);
    for (const spec of routes) {
      // "page@Tab label" opens a page, then clicks the tab/button with that label.
      // "page~settings.path" opens a page and scrolls to that setting.
      const [page, scrollTo] = spec.split('~');
      const [r, click] = page.split('@');
      await win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(r)}`);
      await sleep(1500);
      if (click) {
        await win.webContents.executeJavaScript(
          `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(click)})?.click()`,
        );
        await sleep(2500);
      }
      if (scrollTo) {
        await win.webContents.executeJavaScript(`document.querySelector('[data-path=${JSON.stringify(scrollTo)}]')?.scrollIntoView({ block: 'start' })`);
        await sleep(500);
      }
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(dir, `${spec.replace(/[^\w-]+/g, '_')}.png`), img.toPNG());
    }
    app.quit();
  }

  app.on('before-quit', () => {
    for (const fn of quitHooks) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
    try {
      steez?.flush();
    } catch {
      /* ignore */
    }
    try {
      backups?.snapshot('quit');
    } catch {
      /* ignore */
    }
    server?.close();
  });
  app.on('window-all-closed', () => {
    if (booting) return;
    app.quit();
  });
}
