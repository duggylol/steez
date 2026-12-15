'use strict';
// The stream PC's side of the Steez Control Bridge (native/control-bridge): for two-PC setups, the
// game PC runs SteezControlBridge.exe and Computer Control presses keys there instead of here.
//
// The bridge finds Steez with a UDP broadcast (port 43124), connects to the WebSocket here (port
// 43125, /control/bridge) and waits until the streamer clicks Allow. Pairing hands it a token (it
// proves the game PC to Steez) and a server key (Steez proves itself to the game PC on every
// connection, so nobody else on the network can drive the game PC). After that, `input` below is a
// drop-in for the same-PC InputHelper: same commands, sent over the network, answered by the bridge.
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const http = require('node:http');
const os = require('node:os');
const { WebSocketServer } = require('ws');
const { InputHelper } = require('./input.cjs');

const DISCOVERY_PORT = Number(process.env.STEEZ_CONTROL_DISCOVERY_PORT) || 43124;
const BRIDGE_PORT = Number(process.env.STEEZ_CONTROL_BRIDGE_PORT) || 43125;
const BRIDGE_HOST = process.env.STEEZ_CONTROL_BRIDGE_HOST || '0.0.0.0';
const REPLY_MS = 5000;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const hmac = (key, text) => crypto.createHmac('sha256', key).update(String(text)).digest('hex');
const lanAddresses = () =>
  Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) // no unconnected adapters
    .map((a) => a.address);

/** Computer Control commands, sent to the game PC: the same interface as InputHelper. */
class RemoteInput extends InputHelper {
  constructor(link) {
    super();
    this.link = link;
    this.seq = 0;
    this.waiting = new Map(); // id → { resolve, reject, timer }
  }
  get status() {
    return this.link.ws ? 'ready' : 'waiting';
  }
  set status(_v) {
    /* decided by the connection */
  }
  get error() {
    return this.link.ws ? '' : 'Your game PC isn’t connected (Steez Control Bridge).';
  }
  set error(_v) {
    /* decided by the connection */
  }
  start() {}
  close() {}
  ready() {
    return this.link.ws ? Promise.resolve() : Promise.reject(new Error(this.error));
  }
  send(cmd) {
    const ws = this.link.ws;
    if (!ws) return Promise.reject(new Error(this.error));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error('Your game PC didn’t answer in time.'));
      }, REPLY_MS);
      timer.unref?.();
      this.waiting.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ id, cmd }));
      } catch (e) {
        clearTimeout(timer);
        this.waiting.delete(id);
        reject(e);
      }
    });
  }
  /** A reply from the bridge: "ok …" or "err …". */
  answer(m) {
    const w = this.waiting.get(m.id);
    if (!w) return;
    clearTimeout(w.timer);
    this.waiting.delete(m.id);
    const r = String(m.r || '');
    if (r.startsWith('ok')) w.resolve(r.slice(3));
    else w.reject(new Error(r.replace(/^err\s*/, '') || 'failed'));
  }
  /** The bridge went away: everything waiting fails now. */
  dropAll() {
    for (const [id, w] of this.waiting) {
      clearTimeout(w.timer);
      w.reject(new Error('Your game PC disconnected.'));
      this.waiting.delete(id);
    }
  }
  closeProgram(exe, force) {
    return this.send(`close ${force ? 1 : 0} ${exe}`);
  }
  openTarget(target) {
    return this.send(`open ${String(target).replace(/[\r\n]/g, ' ')}`);
  }
}

/**
 * @param {object} o
 * @param {object} o.store  the 'control' store; pairings live in store.data.bridges
 * @param {Function} [o.onChange]
 */
function createControlBridge({ store, log = console, onChange = () => {}, onPanic = () => {}, panicKey = () => 'Ctrl+Shift+End' }) {
  store.data.bridges = Array.isArray(store.data.bridges) ? store.data.bridges : [];
  const link = { ws: null, info: null };
  const input = new RemoteInput(link);
  const pending = new Map(); // id → { id, name, ip, ws, nonce, at }
  let server = null;
  let udp = null;
  let port = 0;
  let error = '';
  const changed = () => onChange();

  function info() {
    return {
      listening: !!server && !!port,
      port,
      error,
      addresses: lanAddresses(),
      name: os.hostname(),
      connected: link.info,
      pending: [...pending.values()].map((p) => ({ id: p.id, name: p.name, ip: p.ip, at: p.at })),
      paired: store.data.bridges.map((b) => ({ id: b.id, name: b.name, pairedAt: b.pairedAt })),
    };
  }

  function welcome(ws, conn, known) {
    if (link.ws && link.ws !== ws) {
      try {
        link.ws.close(4000, 'Another game PC connected');
      } catch {
        /* ignore */
      }
      input.dropAll();
    }
    link.ws = ws;
    link.info = { id: conn.id, name: conn.name, ip: conn.ip, since: Date.now() };
    ws.send(JSON.stringify({ type: 'welcome', name: os.hostname(), proof: hmac(known.serverKey, conn.nonce), panicKey: panicKey() }));
    log.info?.(`Computer Control: game PC ${conn.name} (${conn.ip}) connected`);
    changed();
  }

  function onSocket(ws, req) {
    const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    let conn = null;
    const helloTimer = setTimeout(() => !conn && ws.terminate(), 10000);
    ws.on('message', (raw) => {
      let m;
      try {
        m = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!conn) {
        if (m.type !== 'hello' || typeof m.id !== 'string' || !/^[a-z0-9-]{8,64}$/i.test(m.id) || typeof m.nonce !== 'string' || m.nonce.length > 128) return ws.terminate();
        clearTimeout(helloTimer);
        conn = { id: m.id, name: String(m.name || 'Game PC').replace(/[^\w .-]/g, '').slice(0, 40) || 'Game PC', ip, nonce: m.nonce };
        const known = store.data.bridges.find((b) => b.id === conn.id);
        if (known && typeof m.token === 'string' && sha(m.token) === known.tokenHash) return welcome(ws, conn, known);
        // Not allowed yet: the streamer decides on the Computer Control page.
        if (pending.size >= 5) {
          const oldest = [...pending.values()].sort((a, b) => a.at - b.at)[0];
          pending.delete(oldest.id);
          try {
            oldest.ws.close();
          } catch {
            /* ignore */
          }
        }
        pending.set(conn.id, { ...conn, ws, at: Date.now() });
        ws.send(JSON.stringify({ type: 'pending', name: os.hostname() }));
        changed();
        return;
      }
      if (ws !== link.ws) return;
      if (typeof m.id === 'number') input.answer(m);
      else if (m.type === 'panic') onPanic(); // the panic shortcut, pressed on the game PC
    });
    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (conn && pending.get(conn.id)?.ws === ws) pending.delete(conn.id);
      if (ws === link.ws) {
        link.ws = null;
        link.info = null;
        input.dropAll();
        log.info?.(`Computer Control: game PC ${conn?.name} disconnected`);
      }
      changed();
    });
    ws.on('error', () => {});
  }

  function start() {
    if (server) return;
    error = '';
    const srv = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
    srv.on('upgrade', (req, socket, head) => {
      if (!String(req.url || '').startsWith('/control/bridge')) return socket.destroy();
      wss.handleUpgrade(req, socket, head, (ws) => onSocket(ws, req));
    });
    let tries = 0;
    const listen = (p) =>
      srv.listen(p, BRIDGE_HOST, () => {
        port = srv.address().port;
        changed();
      });
    srv.on('error', (e) => {
      if (e.code === 'EADDRINUSE' && tries++ < 5) return listen(BRIDGE_PORT + tries * 2);
      error = 'The game PC connection could not start: ' + e.message;
      changed();
    });
    listen(BRIDGE_PORT);
    server = srv;

    // Answer "where is Steez?" from the game PC.
    const u = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    u.on('message', (msg, rinfo) => {
      try {
        const m = JSON.parse(String(msg));
        if (m.steez !== 'control?' || !port) return;
        u.send(Buffer.from(JSON.stringify({ steez: 'control', name: os.hostname(), port })), rinfo.port, rinfo.address);
      } catch {
        /* not for us */
      }
    });
    u.on('error', (e) => {
      error = 'Steez can’t listen for the game PC (' + e.message + '). The game PC can still connect by address.';
      changed();
    });
    u.bind(DISCOVERY_PORT, BRIDGE_HOST === '0.0.0.0' ? undefined : BRIDGE_HOST);
    udp = u;
    changed();
  }

  function stop() {
    for (const p of pending.values()) {
      try {
        p.ws.close();
      } catch {
        /* ignore */
      }
    }
    pending.clear();
    try {
      link.ws?.close(1001, 'Steez stopped the game PC connection');
    } catch {
      /* ignore */
    }
    link.ws = null;
    link.info = null;
    input.dropAll();
    try {
      udp?.close();
    } catch {
      /* ignore */
    }
    udp = null;
    try {
      server?.close();
    } catch {
      /* ignore */
    }
    server = null;
    port = 0;
    changed();
  }

  return {
    input,
    info,
    /** Tell the game PC the panic shortcut changed. */
    setPanicKey(key) {
      try {
        link.ws?.send(JSON.stringify({ type: 'panicKey', key }));
      } catch {
        /* ignore */
      }
    },
    start,
    stop,
    /** The streamer allowed a waiting game PC: pair it and let it in. */
    allow(id) {
      const p = pending.get(String(id));
      if (!p) throw new Error('That game PC isn’t waiting any more.');
      pending.delete(p.id);
      const token = crypto.randomBytes(24).toString('hex');
      const serverKey = crypto.randomBytes(24).toString('hex');
      const entry = { id: p.id, name: p.name, tokenHash: sha(token), serverKey, pairedAt: Date.now() };
      store.data.bridges = [...store.data.bridges.filter((b) => b.id !== p.id), entry];
      store.save();
      p.ws.send(JSON.stringify({ type: 'paired', token, serverKey, name: os.hostname() }));
      welcome(p.ws, p, entry);
    },
    deny(id) {
      const p = pending.get(String(id));
      if (!p) return;
      pending.delete(p.id);
      try {
        p.ws.send(JSON.stringify({ type: 'denied' }));
        p.ws.close();
      } catch {
        /* ignore */
      }
      changed();
    },
    /** Forget a paired game PC: it has to be allowed again. */
    forget(id) {
      store.data.bridges = store.data.bridges.filter((b) => b.id !== String(id));
      store.save();
      if (link.info?.id === String(id)) {
        try {
          link.ws.close(4001, 'Removed in Steez');
        } catch {
          /* ignore */
        }
      }
      changed();
    },
  };
}

module.exports = { createControlBridge, RemoteInput, DISCOVERY_PORT, BRIDGE_PORT };
