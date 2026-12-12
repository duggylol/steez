// The AI runs Twitch's own features (polls, predictions, mod commands…) through the Twitch API.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STEEZ_BOT_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tbaitw-'));
const { db } = await import('../src/main/bot/store.js');
const { SCOPES } = await import('../src/main/bot/twitch/auth.js');
const { createTwitchTools } = await import('../src/main/bot/modules/aiTwitchTools.js');

// A fake Twitch API: records every call, answers like Helix does.
const calls = [];
let reply = () => ({ status: 200, body: { data: [] } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const call = { method: opts.method || 'GET', path: u.pathname.replace('/helix', ''), query: Object.fromEntries(u.searchParams), body: opts.body ? JSON.parse(opts.body) : undefined };
  calls.push(call);
  const r = (call.path === '/users' ? { status: 200, body: { data: [{ id: '42', login: call.query.login, display_name: call.query.login.toUpperCase() }] } } : null) || reply(call);
  return { ok: r.status < 300, status: r.status, json: async () => r.body };
};

const ran = [];
const bot = { runAction: (name, args) => (ran.push([name, args]), { ok: true }), state: { channel: 'streamer', botLogin: 'steezbot' } };
const tools = Object.fromEntries(createTwitchTools(bot).map((t) => [t.name, t]));
const use = (name, args) => tools[name].run(args, { user: { login: 'amod', display: 'AMod' } });

beforeEach(() => {
  calls.length = 0;
  ran.length = 0;
  reply = () => ({ status: 200, body: { data: [] } });
  db.auth.broadcaster = { userId: '1', login: 'streamer', accessToken: 't', clientId: 'c', scopes: [...SCOPES.broadcaster] };
});

test('a poll is a real Twitch poll, with everything filled in and Twitch limits respected', async () => {
  reply = (c) => ({ status: 200, body: { data: [{ id: 'p1', title: c.body.title, status: 'ACTIVE', duration: c.body.duration, choices: c.body.choices.map((x) => ({ ...x, votes: 0 })) }] } });
  const r = await use('twitch_poll', { action: 'start', question: 'Which game should we play after this one, chat? Vote now please!!', choices: ['Fortnite', 'Minecraft', 'Valorant but a really long choice name'], seconds: 5 });
  const c = calls.at(-1);
  assert.equal(c.method, 'POST');
  assert.equal(c.path, '/polls');
  assert.equal(c.body.broadcaster_id, '1');
  assert.ok(c.body.title.length <= 60);
  assert.equal(c.body.duration, 15, 'Twitch minimum is 15 seconds');
  assert.ok(c.body.choices.every((x) => x.title.length <= 25));
  assert.equal(r.choices.length, 3);
  assert.equal(ran.length, 0, 'no Steez !vote poll');
});

test("a channel that isn't Affiliate gets a Steez chat poll instead", async () => {
  reply = (c) => (c.path === '/polls' ? { status: 403, body: { message: 'The broadcaster must be a Partner or Affiliate' } } : { status: 200, body: {} });
  const r = await use('twitch_poll', { action: 'start', question: 'Pizza?', choices: ['Yes', 'No'] });
  assert.deepEqual(ran[0], ['poll:start', { question: 'Pizza?', options: ['Yes', 'No'], seconds: undefined }]);
  assert.match(r.started, /!vote/);
});

test('without the new permission it says to reconnect Twitch, and calls nothing', async () => {
  db.auth.broadcaster.scopes = db.auth.broadcaster.scopes.filter((s) => s !== 'channel:manage:predictions');
  await assert.rejects(use('twitch_prediction', { action: 'start', question: 'Win?', outcomes: ['Yes', 'No'] }), /Reconnect/);
  assert.equal(calls.length, 0);
});

test('predictions resolve by outcome number or name', async () => {
  reply = (c) =>
    c.method === 'GET'
      ? { status: 200, body: { data: [{ id: 'pr1', status: 'LOCKED', outcomes: [{ id: 'o1', title: 'Win' }, { id: 'o2', title: 'Lose' }] }] } }
      : { status: 200, body: { data: [{ id: 'pr1', status: 'RESOLVED', outcomes: [] }] } };
  await use('twitch_prediction', { action: 'resolve', winner: 'lose' });
  assert.deepEqual(calls.at(-1).body, { broadcaster_id: '1', id: 'pr1', status: 'RESOLVED', winning_outcome_id: 'o2' });
  await use('twitch_prediction', { action: 'resolve', winner: '1' });
  assert.equal(calls.at(-1).body.winning_outcome_id, 'o1');
});

test('mod commands: timeout, ban, unban, warn, clear chat — never the streamer or the bot', async () => {
  await use('twitch_moderation', { action: 'timeout', username: '@Troll', reason: 'spam' });
  assert.deepEqual(calls.at(-1).body, { data: { user_id: '42', reason: 'spam', duration: 600 } });
  await use('twitch_moderation', { action: 'ban', username: 'troll' });
  assert.equal(calls.at(-1).body.data.duration, undefined);
  await use('twitch_moderation', { action: 'unban', username: 'troll' });
  assert.equal(calls.at(-1).method, 'DELETE');
  await use('twitch_moderation', { action: 'warn', username: 'troll', reason: 'be nice' });
  assert.equal(calls.at(-1).path, '/moderation/warnings');
  await use('twitch_moderation', { action: 'clear_chat' });
  assert.equal(calls.at(-1).query.message_id, undefined);
  await assert.rejects(use('twitch_moderation', { action: 'ban', username: 'streamer' }), /Not allowed/);
  await assert.rejects(use('twitch_moderation', { action: 'timeout', username: 'SteezBot' }), /Not allowed/);
});

test('chat modes, shield mode, raids, ads, markers and roles hit the right Twitch endpoints', async () => {
  reply = (c) => ({ status: 200, body: { data: [c.path === '/chat/settings' ? { slow_mode: true, slow_mode_wait_time: 10, follower_mode: true, follower_mode_duration: 0 } : {}] } });
  const modes = await use('twitch_chat_modes', { slow_seconds: 10, followers_minutes: 0, emote_only: false });
  assert.deepEqual(calls.at(-1).body, { slow_mode: true, slow_mode_wait_time: 10, follower_mode: true, follower_mode_duration: 0, emote_mode: false });
  assert.equal(modes.slowSeconds, 10);
  await use('twitch_shield_mode', { on: true });
  assert.deepEqual([calls.at(-1).method, calls.at(-1).path, calls.at(-1).body], ['PUT', '/moderation/shield_mode', { is_active: true }]);
  await use('twitch_raid', { action: 'start', channel: 'friend' });
  assert.deepEqual(calls.at(-1).query, { from_broadcaster_id: '1', to_broadcaster_id: '42' });
  await use('twitch_ad', { seconds: 100 });
  assert.equal(calls.at(-1).body.length, 90, 'nearest allowed ad length');
  await use('twitch_marker', { description: 'clutch' });
  assert.equal(calls.at(-1).path, '/streams/markers');
  await use('twitch_roles', { action: 'vip', username: 'friend' });
  assert.deepEqual([calls.at(-1).method, calls.at(-1).path], ['POST', '/channels/vips']);
  await use('twitch_roles', { action: 'unmod', username: 'friend' });
  assert.deepEqual([calls.at(-1).method, calls.at(-1).path], ['DELETE', '/moderation/moderators']);
  assert.equal(tools.twitch_roles.level, 'broadcaster');
  assert.equal(tools.twitch_raid.level, 'broadcaster');
});
