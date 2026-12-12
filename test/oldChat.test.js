// Old chat from public chat-log sites (src/main/bot/oldChat.js), with a fake network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oldChat } from '../src/main/bot/oldChat.js';

const msg = (text, name = 'Viewer', ts = '2021-03-04T05:06:07Z') => ({ text, displayName: name, timestamp: ts });
function fakeSites(routes) {
  const asked = [];
  const fetchFn = async (url) => {
    asked.push(url);
    const hit = Object.entries(routes).find(([k]) => url.includes(k));
    if (!hit) return { status: 404, ok: false, json: async () => ({}) };
    const [, body] = hit;
    return { status: 200, ok: true, json: async () => (typeof body === 'function' ? body(url) : body) };
  };
  return { fetchFn, asked };
}

test("searches a viewer's old messages and formats them as chat lines", async () => {
  const { fetchFn, asked } = fakeSites({ '/user/bob/search': { messages: [msg('remember the pizza raid', 'Bob')] } });
  const r = await oldChat({ channel: 'MyChannel', user: '@Bob', contains: 'pizza raid' }, { fetchFn });
  assert.equal(r.found, 1);
  assert.equal(r.messages[0], '2021-03-04 05:06 Bob: remember the pizza raid');
  assert.match(asked[0], /^https:\/\/logs\.zonian\.dev\/channel\/mychannel\/user\/bob\/search\?q=pizza%20raid&json&limit=40&reverse$/);
});

test('falls back to the second site when the first does not log the channel', async () => {
  const { fetchFn, asked } = fakeSites({ 'logs.ivr.fi/list?channel=mychannel&user=bob': { availableLogs: [{ year: '2020', month: '1' }] }, 'logs.ivr.fi/channel/mychannel/user/bob/2020/1': { messages: [msg('hi')] } });
  const r = await oldChat({ channel: 'mychannel', user: 'bob' }, { fetchFn });
  assert.equal(r.source, 'logs.ivr.fi');
  assert.match(r.chattedIn, /1 months, from 2020-01 to 2020-01/);
  assert.ok(asked.some((u) => u.startsWith('https://logs.zonian.dev/list')), 'tried zonian first');
});

test('a whole day, filtered by words; an unlogged channel says so plainly', async () => {
  const { fetchFn } = fakeSites({ '/channel/mychannel/2022/5/6': { messages: [msg('gg ez'), msg('what a clutch'), msg('CLUTCH king')] } });
  const r = await oldChat({ channel: 'mychannel', year: 2022, month: 5, day: 6, contains: 'clutch' }, { fetchFn });
  assert.equal(r.found, 2);
  assert.equal(r.day, '2022-05-06');
  const none = await oldChat({ channel: 'tinychannel' }, fakeSites({}));
  assert.equal(none.found, 0);
  assert.match(none.note, /No public chat-log site/);
});

test('bad names are refused before anything is sent', async () => {
  const { fetchFn, asked } = fakeSites({});
  await assert.rejects(oldChat({ channel: 'ok', user: 'not a name!' }, { fetchFn }), /not a Twitch username/);
  await assert.rejects(oldChat({ channel: '' }, { fetchFn }), /Connect your Twitch channel/);
  assert.equal(asked.length, 0);
});
