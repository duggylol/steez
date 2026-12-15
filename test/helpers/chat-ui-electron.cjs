// Runs inside Electron (started by test/chat-ui.test.js): serves the real Twitch Chat page, built
// from src/renderer/views/chat, as an OBS dock against a fake Steez (dock API + /ws), then drives it.
// Prints one JSON line with the results and exits 0 (all good) or 1.
//   argv: <built harness dir>   env: CHAT_UI_SHOT=<png path> to also save a screenshot with the card open
const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');

const DIR = process.argv.filter((a) => !a.startsWith('-')).at(-1);
const SHOT = process.env.CHAT_UI_SHOT || '';
const KEY = 'testkey';
const svg = (body, w = 28, h = 28) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`)}`;
const now = Date.now();
const user = (login, display, color, badges = []) => ({ login, display, color, id: `id-${login}`, badges });
const items = [
  { n: 1, id: 'm1', t: now - 60000, kind: 'chat', cat: 'chat', user: user('mrkeater929', 'mrkeater929', '#1E90FF', [['subscriber', '0']]), text: 'hello chat catJAM', emotes: [] },
  { n: 2, id: 'm2', t: now - 50000, kind: 'chat', cat: 'chat', user: user('troll', 'Troll', '#FF0000'), text: 'bad words here', emotes: [] },
  { n: 3, id: 'm3', t: now - 40000, kind: 'chat', cat: 'chat', user: user('troll', 'Troll', '#FF0000'), text: 'even worse words', emotes: [] },
  { n: 4, id: 'm4', t: now - 30000, kind: 'chat', cat: 'chat', user: user('viewer2', 'Viewer2', '#9ACD32'), text: '@mrkeater929 welcome!', emotes: [] },
  { n: 5, id: 'm5', t: now - 20000, kind: 'chat', cat: 'chat', user: user('mrkeater929', 'mrkeater929', '#1E90FF', [['subscriber', '0']]), text: '1', emotes: [] },
];
const assets = {
  channel: { id: '1', login: 'streamer' },
  badges: { 'subscriber/0': [svg('<rect width="18" height="18" rx="4" fill="#9147ff"/><path d="M9 3l2 4 4 .6-3 3 .7 4.4L9 13l-3.7 2 .7-4.4-3-3L7 7z" fill="#fff"/>', 18, 18), '', 'Subscriber'], 'moderator/1': [svg('<rect width="18" height="18" rx="4" fill="#00ad03"/>', 18, 18), '', 'Moderator'] },
  emotes: { catJAM: [svg('<circle cx="14" cy="14" r="12" fill="#ffb31a"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="12" r="2"/>'), '', 28, 28, false, '7tv'] },
  counts: { '7tv': 1, bttv: 0, ffz: 0 },
};
const day = 86400000;
const card = (login) => ({
  login,
  id: `id-${login}`,
  display: login,
  color: '#1E90FF',
  avatar: svg('<defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="#9147ff"/><stop offset="1" stop-color="#ff75e6"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/><text x="32" y="42" font-size="30" text-anchor="middle" fill="#fff" font-family="Arial" font-weight="700">M</text>', 64, 64),
  banner: svg('<defs><linearGradient id="b" x2="1"><stop offset="0" stop-color="#0e6"/><stop offset="1" stop-color="#36f"/></linearGradient></defs><rect width="370" height="120" fill="url(#b)"/>', 370, 120),
  createdAt: '2026-11-20T15:00:00Z',
  badges: [['subscriber', '0']],
  isBroadcaster: false,
  banned: false,
  follow: { since: '2026-11-20T16:00:00Z' },
  sub: { tier: 'Tier 1', months: 1 },
  messages: { count: 1234, more: true, list: Array.from({ length: 24 }, (_, i) => ({ id: `h${i}`, t: now - (24 - i) * 3 * 60000 - (i < 4 ? 2 * day : 0), text: i % 5 === 0 ? 'catJAM catJAM' : i % 3 === 0 ? `message number ${i} @viewer2 gg` : String(i), emotes: [] })) },
  warnings: [{ t: now - 3 * day, type: 'warn', reason: 'Keep it friendly', by: 'You (Twitch Chat)' }],
  timeouts: [{ t: now - 2 * day, type: 'timeout', seconds: 600, reason: 'Timeout 10m', by: 'Spam filter: links', message: 'buy followers at…' }],
  bans: [],
  notes: [{ id: 'n1', t: now - day, by: 'streamer', text: 'Regular since the first stream, plays Minecraft with us.' }],
});

const got = { mod: [], note: [] };
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (o, status = 200) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(JSON.stringify(o)));
  if (url.pathname.startsWith('/dockapi/chat/')) {
    if (req.headers['x-dock-key'] !== KEY) return json({ error: 'bad key' }, 401);
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const b = body ? JSON.parse(body) : {};
      const what = url.pathname.slice('/dockapi/chat/'.length);
      if (what === 'recent') return json({ result: { items, assets } });
      if (what === 'user') return json({ result: card(b.login) });
      if (what === 'mod') {
        got.mod.push(b);
        if (b.act === 'warn') return json({ error: 'Twitch says: test refusal' }, 400);
        return json({ result: true });
      }
      if (what === 'note') return got.note.push(b), json({ result: [] });
      json({ result: null });
    });
    return;
  }
  const file = path.join(DIR, decodeURIComponent(url.pathname === '/' ? '/harness.html' : url.pathname));
  if (!file.startsWith(DIR) || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
const wss = new WebSocketServer({ noServer: true });
const sockets = new Set();
server.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => (sockets.add(ws), ws.on('close', () => sockets.delete(ws)))));
const send = (type, data) => sockets.forEach((ws) => ws.send(JSON.stringify({ type, data })));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function within(ms, p, what) {
  let t;
  return Promise.race([p.finally(() => clearTimeout(t)), new Promise((_, rej) => (t = setTimeout(() => rej(new Error(`${what}: no answer within ${ms} ms (page frozen?)`)), ms)))]);
}

async function run() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const win = new BrowserWindow({ width: 1180, height: 760, show: false, backgroundColor: '#0e0e10', webPreferences: { backgroundThrottling: false } });
  const js = (code, what = 'page', ms = 4000) => within(ms, win.webContents.executeJavaScript(code), what);
  const until = async (code, what, ms = 8000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await js(code, what);
      if (v) return v;
      if (Date.now() > end) throw new Error(`${what}: timed out`);
      await sleep(60);
    }
  };
  await win.loadURL(`http://127.0.0.1:${port}/harness.html?dock=${KEY}`);
  const out = {};
  await until(`document.querySelectorAll('.tc-pane .tc-ln').length >= 5`, 'chat lines render');
  const tWait = Date.now();
  while (!sockets.size && Date.now() - tWait < 5000) await sleep(50);
  if (!sockets.size) throw new Error('the dock never opened its socket');

  // ─── markDeleted regression: by id (twice) and by login must return promptly ──
  const t0 = Date.now();
  send('chatfeed:del', { id: 'm2' });
  send('chatfeed:del', { id: 'm2' });
  send('chatfeed:del', { login: 'troll' });
  send('chatfeed:del', { login: 'troll' });
  await until(`document.querySelectorAll('.tc-pane .tc-ln.tc-del').length >= 2`, 'lines marked deleted');
  out.deleteMs = Date.now() - t0;
  out.deleted = await js(`[...document.querySelectorAll('.tc-pane .tc-ln.tc-del .tc-body')].map((b) => b.textContent)`, 'read deleted');
  out.kept = await js(`document.querySelectorAll('.tc-pane .tc-ln:not(.tc-del)').length`, 'read kept');
  // the page still takes new lines afterwards
  send('chatfeed', { n: 6, id: 'm6', t: Date.now(), kind: 'chat', cat: 'chat', user: user('viewer2', 'Viewer2', '#9ACD32'), text: 'still alive', emotes: [] });
  await until(`[...document.querySelectorAll('.tc-pane .tc-body')].some((b) => b.textContent === 'still alive')`, 'new line after deletes');

  // ─── Viewer card ──
  const clickName = (sel) => `(() => { const n = document.querySelector(${JSON.stringify(sel)}); const r = n.getBoundingClientRect(); n.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + 5, clientY: r.top + 5 })); return true; })()`;
  await js(clickName('.tc-pane .tc-name[data-login="mrkeater929"]'), 'click name');
  await until(`document.querySelector('.tc-card .tc-card-tab b')?.textContent === '1000+'`, 'card loads');
  out.card = await js(
    `(() => { const c = document.querySelector('.tc-card'); return {
      cards: document.querySelectorAll('.tc-card').length,
      name: c.querySelector('.tc-card-name').textContent,
      rows: [...c.querySelectorAll('.tc-card-row')].map((r) => r.textContent),
      tabs: [...c.querySelectorAll('.tc-card-tab')].map((t) => t.textContent),
      chips: [...c.querySelectorAll('.tc-chip')].map((t) => t.textContent).join(' '),
      lines: c.querySelectorAll('.tc-card-ln').length,
      emotes: c.querySelectorAll('.tc-card-ln .tc-emote').length,
      lastLine: [...c.querySelectorAll('.tc-card-ln')].at(-1).textContent,
    }; })()`,
    'read card',
  );
  // ban needs two clicks on the same button
  await js(`document.querySelector('.tc-card .tc-cbtn.danger').click(), true`, 'ban once');
  await sleep(150);
  out.modAfterOneClick = got.mod.length;
  out.armed = await js(`document.querySelector('.tc-card .tc-cbtn.danger').classList.contains('armed')`, 'armed');
  await js(`document.querySelector('.tc-card .tc-cbtn.danger').click(), true`, 'ban twice');
  await until(`!document.querySelector('.tc-card.busy')`, 'ban done');
  await sleep(150);
  out.modAfterTwoClicks = got.mod.map((m) => m.act);
  // timeout chip
  await js(`[...document.querySelectorAll('.tc-card .tc-chip')].find((c) => c.textContent === '10m').click(), true`, 'timeout');
  await sleep(300);
  out.timeout = got.mod.at(-1);
  // warn: inline reason, refusal shown inline in the card
  await js(`document.querySelector('.tc-card .tc-cbtn[title^="Warn"]').click(), true`, 'warn open');
  await js(`(() => { const i = document.querySelector('.tc-card-warn input'); i.value = 'be nice'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`, 'warn send');
  await until(`document.querySelector('.tc-card-msg.err')?.textContent.includes('test refusal')`, 'warn error inline');
  out.warnError = await js(`document.querySelector('.tc-card-msg.err').textContent`, 'read error');
  // comments tab
  await js(`[...document.querySelectorAll('.tc-card .tc-card-tab')].find((t) => t.textContent.includes('Comments')).click(), true`, 'comments tab');
  out.notes = await js(`document.querySelectorAll('.tc-card .tc-card-entry').length`, 'notes');
  // mention opens the other viewer's card (one card at a time), Esc closes it
  await js(clickName('.tc-pane .tc-mention[data-login="mrkeater929"]'), 'click mention');
  await sleep(100);
  out.cardsAfterMention = await js(`document.querySelectorAll('.tc-card').length`, 'count');
  await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), true`, 'esc');
  out.cardsAfterEsc = await js(`document.querySelectorAll('.tc-card').length`, 'count');

  if (SHOT) {
    await js(clickName('.tc-pane .tc-name[data-login="mrkeater929"]'), 'click name again');
    await until(`document.querySelector('.tc-card .tc-card-tab b')?.textContent === '1000+'`, 'card for screenshot');
    await sleep(400);
    out.shotCard = await js(`(() => { const c = document.querySelector('.tc-card'); if (!c) return null; const r = c.getBoundingClientRect(); return [r.left, r.top, r.width, r.height, getComputedStyle(c).opacity, innerWidth, innerHeight]; })()`, 'card rect');
    const img = await win.webContents.capturePage();
    fs.writeFileSync(SHOT, img.toPNG());
    out.shot = SHOT;
    // a narrow OBS dock: the card spans the width
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), true`, 'esc');
    win.setContentSize(360, 720);
    await sleep(300);
    await js(clickName('.tc-pane .tc-name[data-login="mrkeater929"]'), 'click name narrow');
    await until(`document.querySelector('.tc-card.wide .tc-card-tab b')?.textContent === '1000+'`, 'wide card');
    await sleep(300);
    out.narrowCard = await js(`(() => { const c = document.querySelector('.tc-card'); const r = c.getBoundingClientRect(); return [r.left, r.top, r.width, r.height, innerWidth, innerHeight, getComputedStyle(c).display]; })()`, 'narrow rect');
    win.webContents.invalidate();
    await sleep(500);
    const narrow = SHOT.replace(/\.png$/i, '') + '-narrow.png';
    fs.writeFileSync(narrow, (await win.webContents.capturePage()).toPNG());
    out.shotNarrow = narrow;
  }
  return out;
}

app.whenReady().then(async () => {
  let ok = false;
  let res;
  try {
    res = await run();
    ok = true;
  } catch (e) {
    res = { error: e.message };
  }
  process.stdout.write(`CHAT_UI_RESULT ${JSON.stringify({ ok, ...res })}\n`);
  server.close();
  app.exit(ok ? 0 : 1);
});
setTimeout(() => {
  process.stdout.write(`CHAT_UI_RESULT ${JSON.stringify({ ok: false, error: 'the whole run took too long (page frozen?)' })}\n`);
  app.exit(1);
}, 60000).unref();
