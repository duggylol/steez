// Steez's own TV window: the subathon TV screen, fullscreen on a chosen screen (the TV plugged into
// the stream PC), with its sound sent only to the chosen speakers (the TV's). The TV page itself
// (subathon/public/js/tv.js, ?steeztv=1) does the routing and stays silent if those speakers are
// missing, so sounds never fall back to the streamer's headset.
import { BrowserWindow, screen, session } from 'electron';

let tv = null;

function displays() {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({
    id: d.id,
    label: `${d.label || `Screen ${i + 1}`} (${d.size.width}×${d.size.height})${d.id === primary ? ' · main' : ''}`,
    primary: d.id === primary,
  }));
}

function open({ url, displayId }) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/tv\/[A-Za-z0-9]+\?/.test(String(url || ''))) throw new Error('The TV & viewer server isn’t running.');
  const all = screen.getAllDisplays();
  const target = all.find((d) => d.id === Number(displayId)) || all.find((d) => d.id !== screen.getPrimaryDisplay().id) || screen.getPrimaryDisplay();
  if (tv && !tv.isDestroyed()) tv.close();
  const ses = session.fromPartition('persist:steez-tv');
  // Lets the page see the speakers' names, so it can pick the TV's by name.
  ses.setPermissionCheckHandler((_wc, perm) => perm === 'media' || perm === 'speaker-selection');
  tv = new BrowserWindow({
    x: target.bounds.x,
    y: target.bounds.y,
    width: target.bounds.width,
    height: target.bounds.height,
    fullscreen: true,
    frame: false,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    title: 'Steez TV',
    webPreferences: { session: ses, contextIsolation: true, sandbox: true, autoplayPolicy: 'no-user-gesture-required' },
  });
  tv.setMenu(null);
  tv.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  tv.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') tv?.close(); // Esc closes it
  });
  tv.on('closed', () => (tv = null));
  tv.loadURL(url);
  return { open: true, display: target.id };
}

export function setupTvWindow({ ipcMain }) {
  ipcMain.handle('steez:tv:displays', () => displays());
  ipcMain.handle('steez:tv:open', (_e, opts) => open(opts || {}));
  ipcMain.handle('steez:tv:close', () => {
    if (tv && !tv.isDestroyed()) tv.close();
    return { open: false };
  });
  ipcMain.handle('steez:tv:state', () => ({ open: !!(tv && !tv.isDestroyed()) }));
}
