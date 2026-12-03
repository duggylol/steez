// Live sub numbers for the festive overlays: today's subs and the total, from alerts and Twitch.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

process.env.STEEZ_BOT_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tbsubs-'));
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...a) => realSetInterval(...a).unref();
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (...a) => {
  const t = realSetTimeout(...a);
  t.unref?.();
  return t;
};

const express = (await import('express')).default;
const { bot } = await import('../src/main/bot/core/bot.js');
const { db } = await import('../src/main/bot/store.js');
const { todayKey } = await import('../src/main/bot/util.js');
const { createBotRouter } = await import('../src/main/bot/web/api.js');

const realFetch = globalThis.fetch;
let twitchTotal = 120;
globalThis.fetch = (url, opts) => {
  if (String(url).startsWith('https://api.twitch.tv/helix/subscriptions')) return Promise.resolve(new Response(JSON.stringify({ data: [], total: twitchTotal, points: 0 }), { status: 200 }));
  return realFetch(url, opts);
};

let server, base;
before(async () => {
  await bot.init();
  (await import('../src/main/bot/modules/subs.js')).init(bot);
  const app = express();
  app.use(createBotRouter({ key: 'k', openUrl: () => {} }));
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  globalThis.fetch = realFetch;
});

const alert = (a) => bot.emit('alert', a);

test('the total comes from Twitch, and only new subs add to it', async () => {
  db.auth.broadcaster = { login: 's', userId: '1', accessToken: 't', clientId: 'c', scopes: ['channel:read:subscriptions'] };
  await bot.runAction('subs:refresh');
  assert.equal(bot.subsState().total, 120);
  alert({ type: 'sub', user: 'A' });
  alert({ type: 'resub', user: 'B', months: 5 });
  assert.equal(bot.subsState().total, 121, 'a resub was already counted by Twitch');
  assert.equal(bot.subsState().today, 2, 'but it is a sub today');
});

test('a gift bomb counts once, not again for each of its gifts', () => {
  const before = bot.subsState();
  alert({ type: 'giftbomb', user: 'Big', amount: 5 });
  for (let i = 0; i < 5; i++) alert({ type: 'giftsub', user: 'Big', recipient: `r${i}`, partOfBomb: true });
  alert({ type: 'giftsub', user: 'Solo', recipient: 'x' });
  alert({ type: 'follow', user: 'F' });
  alert({ type: 'giftbomb', user: 'TestButton', amount: 10, test: true }); // the dashboard's Test button
  const now = bot.subsState();
  assert.equal(now.today - before.today, 6);
  assert.equal(now.total - before.total, 6);
});

test('today starts again at midnight and the overlay route serves the numbers', async () => {
  db.subStats.day = '2000-01-01';
  assert.equal(bot.subsState().today, 0);
  assert.equal(bot.subsState().day, todayKey());
  alert({ type: 'sub', user: 'A' });
  const s = await (await realFetch(`${base}/overlay/subs/state`)).json();
  assert.equal(s.today, 1);
  assert.ok(s.total > 120);
  assert.equal((await bot.runAction('subs:setToday', { value: 10 })).today, 10);
});

test('the festive overlay pages and their art are served', async () => {
  for (const p of ['webcam.html', 'counter.html', 'goal.html', 'subathon.html', 'countdown.html', 'giftdrop.html', 'lights.html', 'snow.html', 'list.html', 'scene.html', 'stinger.html', 'xmas.js', 'xmas.css', 'img/garland.webp', 'stingers/xmas-presents.webm']) {
    const r = await realFetch(`${base}/overlay/xmas/${p}`);
    assert.equal(r.status, 200, p);
  }
  bot.state.active.set('nightowl', Date.now());
  assert.ok((await (await realFetch(`${base}/overlay/chatters`)).json()).includes('nightowl'));
});
