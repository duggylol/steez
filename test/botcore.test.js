// Chat-bot core fixes: the ${eval} sandbox, the !cmd eval guard, reply emotes, the overlay socket,
// SteezBot message splitting, loyalty bonuses from alerts, and stopping EventSub.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STEEZ_BOT_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tbcore-'));
process.env.ANTHROPIC_API_KEY = '';
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...a) => realSetInterval(...a).unref();

const express = (await import('express')).default;
const { default: WebSocket } = await import('ws');
const { bot } = await import('../src/main/bot/core/bot.js');
const { db } = await import('../src/main/bot/store.js');
const { render } = await import('../src/main/bot/core/variables.js');
const { createRelay } = await import('../src/main/bot/twitch/relay.js');
const { isPrivateHost } = await import('../src/main/bot/util.js');
const { createBotRouter } = await import('../src/main/bot/web/api.js');
const { createHub } = await import('../src/main/bot/web/hub.js');

const said = [];
bot.on('bot:said', (t) => said.push(t));
const chat = async (user, text, level = 'everyone') => {
  said.length = 0;
  await bot.runAction('chat:simulate', { user, text, level });
  await new Promise((r) => setTimeout(r, 20));
  return said.join(' || ');
};

let server, base;
before(async () => {
  await bot.init();
  for (const n of ['commands', 'loyalty', 'events']) (await import(`../src/main/bot/modules/${n}.js`)).init(bot);
  db.settings.events.firstTimeChatter.enabled = false;
  db.settings.events.returningViewer.enabled = false;
  const app = express();
  app.use(createBotRouter({ key: 'window-key', openUrl: () => {} }));
  server = http.createServer(app);
  const wss = createHub({ isAuthed: (req) => new URL(req.url, 'http://x').searchParams.get('key') === 'window-key' });
  server.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req)));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('${eval} works but cannot reach the host process', async () => {
  db.settings.general.allowEval = true;
  try {
    const ctx = { user: { login: 'a', display: 'Ann' }, args: ['x', 'y'] };
    assert.equal(await render('${eval user + " " + args.length + random(3, 3) + pick(args).length}', ctx), 'Ann 231');
    for (const code of ["this.constructor.constructor('return process')().pid", "args.constructor.constructor('return typeof process')()", "random.constructor('return typeof process')()"]) {
      const out = await render(`\${eval ${code}}`, ctx);
      assert.ok(!/^\d+$/.test(out) && out !== 'object', `${code} → ${out}`);
    }
  } finally {
    db.settings.general.allowEval = false;
  }
});

test('alert variables only come from the alert, not from Object.prototype', async () => {
  assert.equal(await render('${constructor}${toString}', {}, { amount: 5 }), '${constructor}${toString}');
  assert.equal(await render('${amount}', {}, { amount: 5 }), '5');
});

test('mods cannot sneak an eval into a command with $(eval) or other spellings', async () => {
  for (const t of ['$(eval 1+1)', '${ eval 1+1}', '${EVAL 1+1}']) {
    assert.match(await chat('Moddy', `!cmd add evx ${t}`, 'moderator'), /Only the broadcaster/);
    assert.equal(db.commands.evx, undefined);
  }
  assert.match(await chat('Moddy', '!cmd add evx hello', 'moderator'), /added/);
  assert.match(await chat('Moddy', '!cmd edit evx $(eval 2)', 'moderator'), /Only the broadcaster/);
  assert.equal(db.commands.evx.response, 'hello');
  assert.match(await chat('Streamer', '!cmd edit evx $(eval 2)', 'broadcaster'), /updated/);
});

test('emotes in a reply are named from the text as Twitch sent it', async () => {
  let ctx;
  const grab = (c) => (ctx = c);
  bot.once('chat:raw', grab);
  // "@bob Kappa hi": Kappa sits at 5-9 of the text with the reply prefix.
  await bot.handleChat({ login: 'replier', text: '@bob Kappa hi', tags: { 'display-name': 'Replier', 'reply-parent-user-login': 'bob', emotes: '25:5-9', id: 'm1' } });
  assert.equal(ctx.text, 'Kappa hi');
  assert.deepEqual(ctx.emotes, [{ id: '25', name: 'Kappa', count: 1 }]);
});

test('test-chat replies mention the user instead of replying to a made-up message id', async () => {
  const style = db.settings.general.replyStyle;
  db.settings.general.replyStyle = 'reply';
  const sent = [];
  const realSay = bot.irc.say;
  bot.irc.say = (t, o) => sent.push(o?.replyTo);
  try {
    await chat('Tester', '!points');
    assert.ok(sent.length && sent.every((r) => !r), 'no reply id sent');
    assert.match(said.join(' '), /^@Tester /);
  } finally {
    bot.irc.say = realSay;
    db.settings.general.replyStyle = style;
  }
});

test('SteezBot path splits long messages instead of letting the relay cut them at 500', async () => {
  const parts = [];
  const relay = createRelay({ irc: { say: (t) => parts.push(t) } }); // relay not usable here → falls back per part
  relay.send(('word '.repeat(300)).trim());
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(parts.length >= 3, `${parts.length} parts`);
  assert.ok(parts.every((p) => p.length <= 490));
});

test('loyalty: test alerts and the single gifts of a gift bomb pay nothing extra', async () => {
  db.settings.loyalty.enabled = true;
  db.settings.loyalty.giftSubBonus = 100;
  db.settings.loyalty.followBonus = 50;
  await bot.alert({ type: 'follow', user: 'Fake', login: 'fakefollower', test: true }, { silent: true });
  assert.equal(db.users.fakefollower, undefined, 'a test alert makes no viewer');
  await bot.alert({ type: 'giftbomb', user: 'Gifter', login: 'gifter', amount: 3 }, { silent: true });
  for (let i = 0; i < 3; i++) await bot.alert({ type: 'giftsub', user: 'Gifter', login: 'gifter', recipient: `r${i}`, partOfBomb: true }, { silent: true });
  assert.equal(bot.points('gifter') - (db.settings.loyalty.startingPoints || 0), 300);
});

test('overlay sockets get the overlay settings on connect and never the rest of the settings', async () => {
  db.settings.overlay.alertDurationSeconds = 4;
  db.settings.discord.webhookUrl = 'https://discord.com/api/webhooks/1/secret';
  const ws = new WebSocket(`ws://${base}/ws`);
  const got = [];
  ws.on('message', (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.on('open', r));
  const res = await fetch(`http://${base}/api/settings`, { method: 'PUT', headers: { 'x-steez-key': 'window-key', 'Content-Type': 'application/json' }, body: JSON.stringify({ overlay: { ...db.settings.overlay, ttsRate: 1.5 } }) });
  assert.equal(res.status, 200);
  await new Promise((r) => setTimeout(r, 100));
  ws.close();
  const hello = got.find((m) => m.type === 'hello');
  assert.equal(hello?.data.settings.overlay.alertDurationSeconds, 4);
  const s = got.find((m) => m.type === 'settings');
  assert.equal(s?.data.overlay.ttsRate, 1.5);
  assert.ok(!JSON.stringify(got).includes('secret'), 'the Discord webhook never reaches an overlay');
});

test('without a channel account, EventSub is stopped instead of left running', async () => {
  let stopped = 0;
  let started = 0;
  const { stop, start } = bot.eventsub;
  bot.eventsub.stop = () => stopped++;
  bot.eventsub.start = () => started++;
  try {
    bot.state.eventsubConnected = true;
    await bot.startEventSub();
    assert.equal(stopped, 1);
    assert.equal(started, 0);
    assert.equal(bot.state.eventsubConnected, false);
  } finally {
    Object.assign(bot.eventsub, { stop, start });
  }
});

test('local addresses written as IPv6 or 0.x are blocked for ${customapi}', () => {
  for (const h of ['[::ffff:7f00:1]', '::ffff:127.0.0.1', '0.0.0.0', '0.1.2.3', '127.0.0.1', '192.168.1.1']) assert.ok(isPrivateHost(h), h);
  assert.ok(!isPrivateHost('example.com'));
});

test('an eval name pieced together from chat input or other variables never runs', async () => {
  db.settings.general.allowEval = true;
  try {
    const ctx = { user: { login: 'eve', display: 'Eve' }, args: ['(eval 1+1)', 'eval', '{eval 2+2}'] };
    for (const t of ['$${1}', '$(${2} 3+3)', '$(e${9|}val 4+4)', '${e${9|}val 5+5}', '$(eval${9|} 6+6)', '$${3}']) {
      const out = await render(t, ctx);
      assert.ok(!/^\d+$/.test(out.trim()), `${t} → ${out}`);
    }
    // the streamer's own literal eval still works, with chat input as data
    assert.equal(await render('${eval args.length}', ctx), '3');
    assert.equal(await render('${upper ${user}} ${1}', ctx), 'EVE (eval 1+1)');
  } finally {
    db.settings.general.allowEval = false;
  }
});

test('viewers called "constructor" or "__proto__" get their own record, never Object’s', async () => {
  const { getUser, findUser } = await import('../src/main/bot/store.js');
  assert.equal(findUser('constructor'), undefined);
  assert.equal(findUser('toString'), undefined);
  const u = getUser('constructor', 'Constructor');
  assert.equal(typeof u, 'object');
  assert.equal(u.login, 'constructor');
  assert.ok(Object.hasOwn(db.users, 'constructor'));
  assert.equal(findUser('constructor'), u);
  await chat('constructor', 'hello');
  assert.equal(findUser('constructor').messages, 1);
  const p = getUser('__proto__');
  assert.equal(p.login, '__proto__');
  assert.equal(Object.getPrototypeOf(db.users), Object.prototype);
  assert.ok(!Object.hasOwn(db.users, '__proto__'));
  assert.equal(await render('${count constructor} ${count __proto__} ${getcount toString}', {}), '1 0 0');
  assert.equal(Object.getPrototypeOf(db.counters), Object.prototype);
});
