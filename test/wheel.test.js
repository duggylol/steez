// Gift spin wheel: one spin per 5 subs one person gifts at once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

process.env.STEEZ_BOT_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tbwheel-'));
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (...a) => {
  const t = realSetTimeout(...a);
  t.unref?.();
  return t;
};

const express = (await import('express')).default;
const { bot } = await import('../src/main/bot/core/bot.js');
const { db } = await import('../src/main/bot/store.js');
const wheel = await import('../src/main/bot/modules/wheel.js');
const { createBotRouter } = await import('../src/main/bot/web/api.js');

let server, base;
const said = [];
before(async () => {
  await bot.init();
  bot.say = async (t) => said.push(t);
  wheel.init(bot);
  const app = express();
  app.use(createBotRouter({ key: 'k', openUrl: () => {} }));
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const spinsLogged = () => db.wheelHistory.length;
const last = () => db.wheelHistory[0];

test('one spin for every 5 subs one person gifts at once', () => {
  const before = spinsLogged();
  bot.emit('alert', { type: 'giftbomb', user: 'Big', amount: 25 });
  assert.equal(spinsLogged(), before + 1);
  assert.equal(last().results.length, 5, '25 gifted = 5 spins');
  bot.emit('alert', { type: 'giftbomb', user: 'Mid', amount: 9 });
  assert.equal(last().results.length, 1, '9 gifted = 1 spin');
  const n = spinsLogged();
  bot.emit('alert', { type: 'giftbomb', user: 'Small', amount: 4 });
  for (let i = 0; i < 5; i++) bot.emit('alert', { type: 'giftsub', user: 'p' + i, amount: 1 });
  bot.emit('alert', { type: 'sub', user: 'x' });
  assert.equal(spinsLogged(), n, 'fewer than 5 at once, or single gifts from different people, never spin');
});

test('settings: subs per spin, a cap on spins, and switching it off', async () => {
  await bot.runAction('wheel:save', { perSpin: 10, maxSpins: 3 });
  bot.emit('alert', { type: 'giftbomb', user: 'Huge', amount: 100 });
  assert.equal(last().results.length, 3, '10 spins earned, capped at 3');
  await bot.runAction('wheel:save', { enabled: false });
  const n = spinsLogged();
  bot.emit('alert', { type: 'giftbomb', user: 'Off', amount: 50 });
  assert.equal(spinsLogged(), n);
  await bot.runAction('wheel:save', { enabled: true, perSpin: 5, maxSpins: 20 });
});

test('your own items, with chances; results come from the wheel', async () => {
  const r = await bot.runAction('wheel:save', { items: [{ text: 'Push-ups', color: '#FF0000', weight: 3 }, { text: 'Sing', color: 'bad', weight: 99 }, { text: '   ' }] });
  assert.equal(r.settings.items[0].color, '#ff0000');
  assert.equal(r.settings.items[1].weight, 10, 'chance is capped');
  const t = await bot.runAction('wheel:test', { spins: 4 });
  assert.equal(t.results.length, 4);
  assert.ok(t.results.every((x) => x === 'Push-ups' || x === 'Sing'), 'blank lines are left off the wheel');
  await bot.runAction('wheel:save', { items: [{ text: 'Only one' }] });
  assert.match((await bot.runAction('wheel:test', {})).error, /at least 2/);
  await bot.runAction('wheel:save', { items: wheel.WHEEL_DEFAULTS.items });
});

test('weighted picks follow the chances', () => {
  const items = [{ weight: 1 }, { weight: 3 }];
  assert.equal(wheel.pickIndex(items, () => 0.2), 0);
  assert.equal(wheel.pickIndex(items, () => 0.3), 1);
  assert.equal(wheel.pickIndex(items, () => 0.999), 1);
});

test('results go to chat only when turned on, and never for tests', async () => {
  await bot.runAction('wheel:save', { chat: true, spinSeconds: 2 });
  said.length = 0;
  await bot.runAction('wheel:test', { spins: 1 });
  bot.emit('alert', { type: 'giftbomb', user: 'Tester', amount: 5, test: true });
  await new Promise((r) => realSetTimeout(r, 50));
  assert.equal(said.length, 0);
  await bot.runAction('wheel:save', { chat: false, spinSeconds: 5 });
});

test('the overlay page and its state are served', async () => {
  const page = await fetch(`${base}/overlay/wheel`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /AudioContext/);
  const st = await (await fetch(`${base}/overlay/wheel/state`)).json();
  assert.ok(st.items.length >= 2);
});
