// Exposes `window.steez` (shell API) and lets each feature module expose its own namespace
// from src/main/<module>/preload.cjs (e.g. window.songseek, window.hq for QueueUp).
const { contextBridge, ipcRenderer } = require('electron');
const path = require('path');

const listen = (channel) => (cb) => {
  const handler = (_e, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('steez', {
  info: () => ipcRenderer.invoke('steez:info'),
  settings: {
    get: () => ipcRenderer.invoke('steez:settings:get'),
    set: (patch) => ipcRenderer.invoke('steez:settings:set', patch),
  },
  overlays: () => ipcRenderer.invoke('steez:overlays'),
  saveOverlayFile: (id) => ipcRenderer.invoke('steez:overlays:saveFile', id),
  features: {
    list: () => ipcRenderer.invoke('steez:features:list'),
    set: (id, on) => ipcRenderer.invoke('steez:features:set', id, on),
    onChange: listen('steez:features'),
  },
  imports: () => ipcRenderer.invoke('steez:imports'),
  accounts: {
    state: () => ipcRenderer.invoke('steez:accounts:state'),
    seLogin: () => ipcRenderer.invoke('steez:accounts:se:login'),
    seToken: (token) => ipcRenderer.invoke('steez:accounts:se:token', token),
    seChannel: (name) => ipcRenderer.invoke('steez:accounts:se:channel', name),
    slLogin: () => ipcRenderer.invoke('steez:accounts:sl:login'),
    slBrowse: () => ipcRenderer.invoke('steez:accounts:sl:browse'),
    scan: (provider) => ipcRenderer.invoke('steez:accounts:scan', provider),
    csv: () => ipcRenderer.invoke('steez:accounts:csv'),
    apply: (provider, opts) => ipcRenderer.invoke('steez:accounts:apply', provider, opts),
    logout: (provider) => ipcRenderer.invoke('steez:accounts:logout', provider),
    onProgress: listen('steez:accounts:progress'),
    onState: listen('steez:accounts:state'),
  },
  twitch: {
    status: () => ipcRenderer.invoke('steez:twitch:status'),
    login: () => ipcRenderer.invoke('steez:twitch:login'),
    onStatus: listen('steez:twitch'),
  },
  update: {
    state: () => ipcRenderer.invoke('steez:update:state'),
    check: () => ipcRenderer.invoke('steez:update:check'),
    install: () => ipcRenderer.invoke('steez:update:install'),
    onState: listen('steez:update'),
  },
  chat: {
    popout: () => ipcRenderer.invoke('steez:chat:popout'),
    onTop: (on) => ipcRenderer.invoke('steez:chat:onTop', on),
  },
  open: (url) => ipcRenderer.invoke('steez:open', url),
  copy: (text) => ipcRenderer.invoke('steez:copy', text),
  openDataFolder: () => ipcRenderer.invoke('steez:openLogs'),
  data: {
    info: () => ipcRenderer.invoke('steez:data:info'),
    move: (opts) => ipcRenderer.invoke('steez:data:move', opts),
    ackMove: () => ipcRenderer.invoke('steez:data:ackMove'),
  },
  tv: {
    displays: () => ipcRenderer.invoke('steez:tv:displays'),
    open: (opts) => ipcRenderer.invoke('steez:tv:open', opts),
    close: () => ipcRenderer.invoke('steez:tv:close'),
    state: () => ipcRenderer.invoke('steez:tv:state'),
  },
  control: {
    get: () => ipcRenderer.invoke('steez:control:get'),
    save: (patch) => ipcRenderer.invoke('steez:control:save', patch),
    test: (steps) => ipcRenderer.invoke('steez:control:test', steps),
    stop: () => ipcRenderer.invoke('steez:control:stop'),
    processes: () => ipcRenderer.invoke('steez:control:processes'),
    detectGame: () => ipcRenderer.invoke('steez:control:detectGame'),
    bridgeAllow: (id) => ipcRenderer.invoke('steez:control:bridgeAllow', id),
    bridgeDeny: (id) => ipcRenderer.invoke('steez:control:bridgeDeny', id),
    bridgeForget: (id) => ipcRenderer.invoke('steez:control:bridgeForget', id),
    onStatus: listen('steez:control'),
  },
  backups: {
    list: () => ipcRenderer.invoke('steez:backups:list'),
    create: () => ipcRenderer.invoke('steez:backups:create'),
    restore: (id) => ipcRenderer.invoke('steez:backups:restore', id),
    open: () => ipcRenderer.invoke('steez:backups:open'),
    ack: () => ipcRenderer.invoke('steez:backups:ack'),
    keep: () => ipcRenderer.invoke('steez:backups:keep'),
  },
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    maximize: () => ipcRenderer.invoke('win:maximize'),
    close: () => ipcRenderer.invoke('win:close'),
    isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
    onMaximized: listen('win:maximized'),
  },
});

for (const mod of ['songseek', 'queueup']) {
  try {
    require(path.join(__dirname, mod, 'preload.cjs'))({ contextBridge, ipcRenderer, listen });
  } catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND') console.error(`[preload] ${mod}:`, e);
  }
}
