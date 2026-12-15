// The extra AI tools (aiSteezTools.js): shape of every tool, unique names that don't clash with
// aiTools.js, and argument mapping of a handful of tools against a fake bot with a runAction spy.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STEEZ_BOT_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tbsteez-'));
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...a) => realSetInterval(...a).unref();

const { db } = await import('../src/main/bot/store.js');
const { createSteezTools } = await import('../src/main/bot/modules/aiSteezTools.js');

const LEVELS = { everyone: 0, regular: 1, subscriber: 2, vip: 3, moderator: 4, broadcaster: 5 };
const calls = [];
const overlays = [];
const emitted = [];
const chestCalls = [];
const actions = new Map();
let wheel = { enabled: true, perSpin: 5, maxSpins: 20, spinSeconds: 5, sound: true, volume: 70, chat: false, items: [{ id: 'a', text: 'Push-ups', weight: 1 }, { id: 'b', text: 'Sing', weight: 1 }, { id: 'c', text: 'Hat', weight: 1 }] };

const bot = {
  state: { live: false, channel: 'streamer', botLogin: 'steezbot', ircConnected: true, stream: null },
  prefix: '!',
  currency: 'points',
  builtins: new Map([
    ['chests', { name: 'chests', level: 'everyone', handler: (ctx) => (chestCalls.push(ctx), true) }],
    ['addpoints', { name: 'addpoints', level: 'moderator', handler: () => {} }],
  ]),
  action(name, fn) {
    actions.set(name, fn);
  },
  async runAction(name, args = {}) {
    calls.push([name, args]);
    const fn = actions.get(name);
    return fn ? fn(args) : { ok: true };
  },
  cooldown: () => 0,
  hasLevel: (u, l) => (LEVELS[u?.level] ?? 0) >= (LEVELS[l] ?? 0),
  overlay: (t, d) => overlays.push([t, d]),
  emit: (...a) => emitted.push(a),
  sessionSummary: () => null,
  rankOf: () => ({ name: 'Viewer', hours: 3, next: null }),
};
bot.action('wheel:get', () => ({ settings: wheel }));
bot.action('wheel:save', (patch) => ((wheel = { ...wheel, ...patch }), { settings: wheel }));
bot.action('wheel:test', ({ spins }) => ({ ok: true, spins, results: Array(spins).fill('Sing') }));
bot.action('alerts:recent', () => [{ type: 'raid', user: 'Pal', amount: 12, t: Date.now() - 60000 }]);
bot.action('queueup:state', () => ({ open: true, party: [{ id: 'p1', login: 'alice', display: 'Alice' }], queue: [{ id: 'q1', login: 'bob', display: 'Bob' }] }));
bot.action('subathon:event', (ev) => ({ added: 60, media: [], type: ev.type }));
bot.action('jackpot:cancel', () => true);
bot.action('subs:state', () => ({ total: 40, today: 2, checkedAt: Date.now() }));

const mod = { user: { login: 'moddy', display: 'Moddy', level: 'moderator' } };
const streamer = { user: { login: 'streamer', display: 'Streamer', level: 'broadcaster' } };
const viewer = { user: { login: 'viewer1', display: 'Viewer1', level: 'everyone' } };

let TOOLS;
const tool = (name) => TOOLS.find((t) => t.name === name) || assert.fail(`no tool ${name}`);
const last = () => calls[calls.length - 1];

before(() => {
  TOOLS = createSteezTools(bot);
});

test('every tool has the right shape', () => {
  assert.ok(TOOLS.length >= 20 && TOOLS.length <= 40, `tool count ${TOOLS.length}`);
  for (const t of TOOLS) {
    assert.match(t.name, /^[a-z0-9_]{1,64}$/, t.name);
    assert.equal(typeof t.description, 'string', t.name);
    assert.ok(t.description.length > 20, t.name);
    assert.ok(['everyone', 'songs', 'moderator'].includes(t.level), `${t.name} level`);
    assert.equal(typeof t.category, 'string', t.name);
    assert.ok(t.category.length, t.name);
    assert.equal(typeof t.run, 'function', t.name);
    assert.equal(t.input?.type, 'object', t.name);
    assert.equal(t.input.additionalProperties, false, t.name);
    assert.ok(Array.isArray(t.input.required), t.name);
    for (const r of t.input.required) assert.ok(r in t.input.properties, `${t.name} requires unknown ${r}`);
    assert.doesNotThrow(() => JSON.stringify(t.input), t.name);
  }
});

test('names are unique and do not clash with aiTools.js', () => {
  const names = TOOLS.map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
  const src = fs.readFileSync(new URL('../src/main/bot/modules/aiTools.js', import.meta.url), 'utf8');
  const existing = new Set([...src.matchAll(/name:\s*'([a-z0-9_]+)'/g)].map((m) => m[1]));
  existing.add('chat_history'); // memory tool in ai.js
  assert.ok(existing.has('queue_song'), 'parsed aiTools names');
  for (const n of names) assert.ok(!existing.has(n), `${n} already exists in aiTools.js`);
});

test('read-only lookups are open to everyone, changes need moderator', () => {
  const open = TOOLS.filter((t) => t.level === 'everyone').map((t) => t.name);
  for (const n of ['manage_quote', 'manage_command', 'manage_timer', 'manage_shop', 'game_settings', 'spin_wheel', 'alerts']) assert.ok(!open.includes(n), n);
});

test('timers: add, fire maps to timer:fire, delete', async () => {
  const t = tool('manage_timer');
  const { added } = await t.run({ action: 'add', name: 'Discord', messages: ['Join the Discord!'], interval_minutes: 5000 }, mod);
  assert.equal(added.intervalMinutes, 1440); // clamped
  await t.run({ action: 'fire', timer: 'discord' }, mod);
  assert.deepEqual(last(), ['timer:fire', { id: added.id }]);
  await assert.rejects(async () => t.run({ action: 'add', name: 'Bad', messages: ['${eval 1+1}'] }, mod), /eval/);
  await assert.rejects(async () => t.run({ action: 'fire', timer: 'nope' }, mod), /No timer/);
  assert.deepEqual(await t.run({ action: 'delete', timer: 'Discord' }, mod), { deleted: 'Discord' });
});

test('wheel: spin clamps and maps to wheel:test; add_item saves items', async () => {
  const r = await tool('spin_wheel').run({ spins: 99 }, mod);
  assert.deepEqual(last(), ['wheel:test', { spins: 20 }]);
  assert.equal(r.results.length, 20);
  await tool('manage_wheel').run({ action: 'add_item', text: 'Spin again', weight: 3 }, mod);
  const [name, patch] = last();
  assert.equal(name, 'wheel:save');
  assert.equal(patch.items.length, 4);
  assert.deepEqual(patch.items[3], { text: 'Spin again', weight: 3 });
  await tool('manage_wheel').run({ action: 'settings', subs_per_spin: 10 }, mod);
  assert.deepEqual(last(), ['wheel:save', { perSpin: 10 }]);
});

test('games, alerts, queue and subathon map their arguments', async () => {
  await tool('game_control').run({ action: 'set_secret_word', word: 'pineapple', reward: 250 }, mod);
  assert.deepEqual(last(), ['secretword:set', { word: 'pineapple', reward: 250 }]);
  assert.deepEqual(await tool('game_control').run({ action: 'jackpot_cancel' }, mod), { ok: true, refunded: true });

  await tool('alerts').run({ action: 'test', type: 'raid' }, mod);
  assert.deepEqual(last(), ['alert:test', { type: 'raid' }]);
  await assert.rejects(async () => tool('alerts').run({ action: 'test', type: 'nope' }, mod), /Type must be/);
  await tool('alerts').run({ action: 'replay', number: 1 }, mod);
  assert.equal(overlays.at(-1)[0], 'alert');
  assert.equal(overlays.at(-1)[1].replay, true);

  const q = await tool('queue_remove_viewer').run({ username: '@Bob' }, mod);
  assert.deepEqual(last(), ['queueup:remove', { id: 'q1' }]);
  assert.deepEqual(q, { removed: 'Bob', from: 'queue' });
  await assert.rejects(async () => tool('queue_remove_viewer').run({ username: 'carol' }, mod), /not in the queue/);

  const s = await tool('subathon_add_event').run({ type: 'donation', user: 'Gran', amount: 12.345 }, mod);
  const [n, ev] = last();
  assert.equal(n, 'subathon:event');
  assert.equal(ev.type, 'donation');
  assert.equal(ev.amount, 12.35);
  assert.equal(s.addedSeconds, 60);

  const sub = await tool('stats_lookup').run({ what: 'sub_count' }, viewer);
  assert.equal(sub.total, 40);
});

test('commands: edit, refuse eval, protect built-in levels', async () => {
  db.commands.socials = { response: 'old', level: 'everyone', cooldown: 5 };
  const t = tool('manage_command');
  await t.run({ action: 'edit', name: '!socials', response: 'twitter.com/x' }, mod);
  assert.equal(db.commands.socials.response, 'twitter.com/x');
  await assert.rejects(async () => t.run({ action: 'edit', name: 'socials', response: '${eval process.exit()}' }, mod), /eval/);
  await assert.rejects(async () => t.run({ action: 'set_level', name: 'addpoints', level: 'everyone' }, mod), /Only the streamer/);
  await t.run({ action: 'set_cooldown', name: 'socials', seconds: 999999 }, mod);
  assert.equal(db.commands.socials.cooldown, 86400);
  await t.run({ action: 'disable', name: 'addpoints' }, mod);
  assert.equal(db.builtins.addpoints.enabled, false);
  await assert.rejects(async () => t.run({ action: 'delete', name: 'addpoints' }, mod), /built-in/);
  assert.deepEqual(await t.run({ action: 'delete', name: 'socials' }, mod), { deleted: '!socials' });
  await assert.rejects(async () => t.run({ action: 'show', name: 'socials' }, mod), /doesn't exist/);
});

test('quotes, counters, settings patches and redemptions validate input', async () => {
  const { added } = await tool('manage_quote').run({ action: 'add', text: '"I meant to do that"' }, mod);
  const got = await tool('get_quote').run({ id: added }, viewer);
  assert.equal(got.quote.text, 'I meant to do that');

  assert.equal((await tool('counter').run({ name: 'deaths', action: 'add', value: 3 }, mod)).value, 3);
  assert.equal((await tool('counter').run({ name: 'deaths', action: 'get' }, mod)).value, 3);

  const gs = tool('game_settings');
  await assert.rejects(async () => gs.run({ game: 'slots', changes: { nope: 1 } }, mod), /Unknown setting/);
  await assert.rejects(async () => gs.run({ game: 'slots', changes: { enabled: 'yes' } }, mod), /true or false/);
  await assert.rejects(async () => gs.run({ game: 'slots', changes: { symbols: 'x' } }, mod), /list or group/);
  const r = await gs.run({ game: 'plinko', changes: { minBet: -5, risk: 'high' } }, mod);
  assert.deepEqual(r.changed, { minBet: 0, risk: 'high' });
  assert.equal(db.settings.games.plinko.risk, 'high');
  assert.ok('enabled' in (await gs.run({ game: 'boss' }, mod)).settings);

  const red = tool('manage_redemptions');
  await assert.rejects(async () => red.run({ action: 'add', reward: 'Free pts', command: 'addpoints' }, mod), /isn't a custom command/);
  await red.run({ action: 'add', reward: 'Confetti!', effect: 'confetti', points: 50 }, mod);
  assert.ok(db.settings.redemptions.some((x) => x.reward === 'Confetti!' && x.effect === 'confetti' && x.points === 50));
});

test('chests runs the !chests command; steez_settings hides secrets', async () => {
  assert.deepEqual(await tool('fortnite_chests').run({}, viewer), { posted: true });
  assert.equal(chestCalls.length, 1);
  db.settings.clips.discordWebhookUrl = 'https://discord.com/api/webhooks/secret';
  const s = await tool('steez_settings').run({ section: 'clips' }, mod);
  assert.ok(!JSON.stringify(s).includes('secret'));
  assert.ok(!tool('steez_settings').input.properties.section.enum.includes('discord'));
});

test('every read-only lookup runs on a fresh database and returns small JSON', async () => {
  db.users.viewer1 = { login: 'viewer1', display: 'Viewer1', points: 500, watchMinutes: 180, messages: 42, firstSeen: Date.now() - 864e5, lastSeen: Date.now(), achievements: { first_words: Date.now() } };
  const reads = [
    ['get_quote', {}],
    ['list_commands', { search: 'hug' }],
    ['shop_items', {}],
    ['achievements_info', {}],
    ['achievements_info', { username: 'viewer1' }],
    ['casino_info', {}],
    ['games_status', {}],
    ['viewer_profile', {}],
    ...['session', 'recent_streams', 'top_chatters', 'points_leaderboard', 'watch_leaderboard', 'sub_count', 'gambling_pnl', 'hype_moments', 'clips'].map((what) => ['stats_lookup', { what }]),
    ['steez_settings', { section: 'games' }],
    ['manage_timer', { action: 'list' }],
    ['alerts', { action: 'recent' }],
    ['viewer_lists', { list: 'ignored', action: 'list' }],
    ['moderation_filters', { action: 'settings', filter: 'caps' }],
    ['loyalty_settings', {}],
  ];
  bot.action('pnl:report', () => ({ players: 0, plays: 0, net: 0, games: [], winners: [], losers: [] }));
  for (const [name, args] of reads) {
    const out = await tool(name).run(args, viewer);
    const json = JSON.stringify(out);
    assert.ok(json && json.length < 4000, `${name} ${JSON.stringify(args)} → ${json?.length}`);
  }
});

test('eval stays out however it is spelled; "__proto__" is never a command', async () => {
  db.commands.socials2 = { response: 'old', level: 'everyone', cooldown: 5 };
  const t = tool('manage_command');
  for (const response of ['$(eval process.exit())', '${ eval 1}', '$(e${9|}val 1)', '$(${1} 1)', 'hi $${1}'])
    await assert.rejects(async () => t.run({ action: 'edit', name: 'socials2', response }, mod), /eval/, response);
  await t.run({ action: 'edit', name: 'socials2', response: 'hi ${user}, $5 tip? ${touser|${user}}' }, mod);
  assert.equal(db.commands.socials2.response, 'hi ${user}, $5 tip? ${touser|${user}}');
  await assert.rejects(async () => t.run({ action: 'edit', name: '__proto__', response: 'x' }, mod), /doesn't exist/);
  await assert.rejects(async () => t.run({ action: 'set_level', name: 'constructor', level: 'everyone' }, mod), /doesn't exist/);
  assert.equal({}.response, undefined);
  await assert.rejects(async () => tool('manage_redemptions').run({ action: 'add', reward: 'Proto', command: 'constructor' }, mod), /isn't a custom command/);
});
