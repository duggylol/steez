'use strict';
// Free Cloudflare "quick tunnel" so the TV and viewer pages (and Ko-fi webhooks) work from
// anywhere — no port forwarding, works even when the home network blocks the TV.
// Same idea as step 5 of the standalone app's "Fix TV Connection" tool, but run from Steez.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function findCloudflared() {
  const env = process.env;
  const dirs = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const names = process.platform === 'win32' ? ['cloudflared.exe'] : ['cloudflared'];
  for (const d of dirs) for (const n of names) {
    const p = path.join(d, n);
    if (fs.existsSync(p)) return p;
  }
  if (process.platform === 'win32') {
    const extra = [
      env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'cloudflared', 'cloudflared.exe'),
      env.ProgramFiles && path.join(env.ProgramFiles, 'cloudflared', 'cloudflared.exe'),
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'),
    ].filter(Boolean);
    for (const p of extra) if (fs.existsSync(p)) return p;
    // winget installs into Packages\Cloudflare.cloudflared_*\cloudflared.exe without a PATH update for running apps
    try {
      const pk = env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
      if (pk && fs.existsSync(pk)) {
        for (const d of fs.readdirSync(pk)) {
          if (!/^Cloudflare\.cloudflared/i.test(d)) continue;
          const p = path.join(pk, d, 'cloudflared.exe');
          if (fs.existsSync(p)) return p;
        }
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

// Is the tunnel really answering? Asks Cloudflare's DNS directly instead of Windows' DNS cache:
// a quick-tunnel name looked up a few seconds too early is remembered as "doesn't exist" by
// Windows for up to 15 minutes, which used to make the link look broken.
const dns = require('dns');
const https = require('https');
const resolver = new dns.promises.Resolver({ timeout: 4000, tries: 2 });
try {
  resolver.setServers(['1.1.1.1', '1.0.0.1', '8.8.8.8']);
} catch {
  /* keep the defaults */
}
async function probeTunnel(url, timeoutMs = 8000) {
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  let addrs = [];
  try {
    addrs = await resolver.resolve4(host);
  } catch {
    return false;
  }
  if (!addrs.length) return false;
  return new Promise((resolve) => {
    const lookup = (h, o, cb) => {
      if (typeof o === 'function') cb = o;
      if (o && o.all) cb(null, addrs.map((address) => ({ address, family: 4 })));
      else cb(null, addrs[0], 4);
    };
    const req = https.get({ host, servername: host, path: '/api/public', timeout: timeoutMs, lookup, headers: { 'cache-control': 'no-cache' } }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

/**
 * createTunnel({ getPort, onChange, log }) → { state(), start(), stop() }
 * state: { state: 'off'|'installing'|'starting'|'up'|'error', url, detail, installed }
 *
 * Keeps the tunnel working by itself while it's wanted:
 *  - the address is only reported ('up') once it answers from the internet;
 *  - if cloudflared stops, it starts again (5 s, then longer waits, up to a minute);
 *  - every 45 s it checks the address still answers, and starts a fresh tunnel after 3 misses.
 * Tests can pass { findExe, spawnFn, probe, timing } to run without Cloudflare.
 */
function createTunnel({ getPort, onChange, log, findExe = findCloudflared, spawnFn = spawn, probe = probeTunnel, timing = {} }) {
  const T = { verifyEvery: 2000, verifyFor: 60000, healthEvery: 45000, healthMisses: 3, backoff: [5000, 15000, 30000, 60000], ...timing };
  let proc = null;
  let wanted = false;
  let failures = 0; // restarts in a row without a healthy tunnel
  let upSince = 0;
  const timers = new Set();
  const later = (ms, fn) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    t.unref?.();
    timers.add(t);
    return t;
  };
  const clearTimers = () => {
    for (const t of timers) clearTimeout(t);
    timers.clear();
  };
  let st = { state: 'off', url: '', detail: '', installed: !!findExe() };
  const set = (patch) => {
    st = { ...st, ...patch };
    try {
      onChange?.(st);
    } catch {
      /* ignore */
    }
  };

  function install() {
    return new Promise((resolve) => {
      if (process.platform !== 'win32') return resolve(false);
      set({ state: 'installing', detail: 'Installing cloudflared with winget (one time)…' });
      let out = '';
      const p = spawn('winget', ['install', '--id', 'Cloudflare.cloudflared', '-e', '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity'], { windowsHide: true });
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('error', () => resolve(false));
      p.on('close', () => {
        log?.info?.('winget cloudflared: ' + out.trim().split(/\r?\n/).slice(-1)[0]);
        resolve(!!findExe());
      });
    });
  }

  /** Kill the current cloudflared; its close handler starts a new one while the tunnel is wanted. */
  function recycle(why) {
    log?.warn?.('Tunnel: ' + why);
    set({ state: 'starting', url: '', detail: why + ' Starting a fresh tunnel…' });
    const p = proc;
    if (p) {
      try {
        p.kill();
      } catch {
        /* ignore */
      }
    } else if (wanted) launch();
  }

  function health(url, misses = 0) {
    later(T.healthEvery, async () => {
      if (!wanted || st.url !== url || st.state !== 'up') return;
      const ok = await probe(url);
      if (!wanted || st.url !== url) return;
      if (ok) {
        if (Date.now() - upSince > 120000) failures = 0;
        return health(url, 0);
      }
      if (misses + 1 >= T.healthMisses) return recycle('The tunnel stopped answering.');
      health(url, misses + 1);
    });
  }

  function verify(p, url, started = Date.now()) {
    later(T.verifyEvery, async () => {
      if (!wanted || proc !== p) return;
      if (await probe(url)) {
        if (!wanted || proc !== p) return;
        upSince = Date.now();
        set({ state: 'up', url, detail: 'This address changes every time the tunnel starts. Steez keeps your viewer link pointed at it.' });
        return health(url);
      }
      if (Date.now() - started > T.verifyFor) return recycle('The new tunnel never answered.');
      verify(p, url, started);
    });
  }

  async function launch() {
    if (proc || !wanted) return;
    const port = getPort();
    if (!port) {
      wanted = false;
      set({ state: 'error', url: '', detail: 'Turn on the TV & viewer server first.' });
      return;
    }
    let exe = findExe();
    if (!exe) {
      const ok = await install();
      exe = ok ? findExe() : null;
      if (!exe) {
        wanted = false;
        set({ state: 'error', installed: false, detail: 'Could not install cloudflared. Install "App Installer" from the Microsoft Store (for winget), or get cloudflared from developers.cloudflare.com, then try again.' });
        return;
      }
    }
    if (!wanted || proc) return;
    set({ state: 'starting', installed: true, url: '', detail: failures ? 'Reconnecting the tunnel…' : 'Starting the tunnel (5–15 seconds)…' });
    const p = spawnFn(exe, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], { windowsHide: true });
    proc = p;
    let found = '';
    const onData = (buf) => {
      const text = String(buf);
      const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(text);
      if (m && !found && proc === p) {
        found = m[0].toLowerCase();
        set({ detail: 'Checking the tunnel works from the internet…' });
        verify(p, found);
      } else if (/ ERR /.test(text) && st.state !== 'up') set({ detail: text.trim().split(/\r?\n/).pop().slice(0, 200) });
    };
    p.stdout?.on('data', onData);
    p.stderr?.on('data', onData);
    const ended = (why) => {
      if (proc !== p) return;
      proc = null;
      if (!wanted) return set({ state: 'off', url: '', detail: '' });
      // Still wanted: start again after a short wait (longer each time it keeps failing).
      const wait = T.backoff[Math.min(failures, T.backoff.length - 1)];
      failures++;
      set({ state: 'starting', url: '', detail: `${why} Trying again in ${Math.round(wait / 1000)} s…` });
      later(wait, () => launch());
    };
    p.on('error', (e) => ended('The tunnel could not start (' + e.message + ').'));
    p.on('close', (code) => ended(code ? `The tunnel stopped (code ${code}).` : 'The tunnel stopped.'));
  }

  async function start() {
    if (wanted && (proc || st.state === 'starting' || st.state === 'installing')) return st;
    wanted = true;
    failures = 0;
    await launch();
    return st;
  }

  function stop() {
    wanted = false;
    clearTimers();
    const p = proc;
    proc = null;
    if (p) {
      try {
        p.kill();
      } catch {
        /* ignore */
      }
    }
    set({ state: 'off', url: '', detail: '' });
    return st;
  }

  return { state: () => st, start, stop };
}

module.exports = { createTunnel, findCloudflared, probeTunnel };
