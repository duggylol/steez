// Computer Control: TikTok events → key presses, clicks and closing programs (fake keyboard).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createControl } = require('../src/main/control/engine.cjs');
const { parseKeys } = require('../src/main/control/input.cjs');

function setup({ rules = [], settings = {}, fg = 'Game.exe' } = {}) {
  const sent = [];
  const closed = [];
  let clock = 1_000_000;
  const input = {
    status: 'ready',
    keyDown: async (k) => sent.push(`down ${k[0]}`),
    keyUp: async (k) => sent.push(`up ${k[0]}`),
    typeText: async (t) => sent.push(`type ${t}`),
    mouse: async (f, dx = 0, dy = 0, d = 0) => sent.push(`mouse ${f} ${dx} ${dy} ${d}`),
    foreground: async () => ({ exe: fg, title: 'Game' }),
  };
  const store = { data: { settings: { armed: true, gameExe: 'Game.exe', ...settings }, rules, gifts: [] }, save() {} };
  const c = createControl({
    store,
    input,
    closeProgram: async (exe, force) => closed.push([exe, force]),
    openTarget: async () => {},
    now: () => clock,
    sleep: async () => {},
  });
  const idle = async () => {
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  };
  return { c, sent, closed, idle, tick: (ms) => (clock += ms), store };
}
const rule = (trigger, steps, extra = {}) => ({ id: Math.random().toString(36).slice(2), name: 'r', enabled: true, trigger, steps, cooldownSeconds: 0, onlyInGame: true, ...extra });
const ESC = parseKeys('esc')[0][0];
const G = parseKeys('g')[0][0];

test('every 1,000 likes presses Esc once per thousand (and catches up on big jumps)', async () => {
  const { c, sent, idle } = setup({ rules: [rule({ type: 'likes', every: 1000 }, [{ type: 'key', keys: 'esc' }])] });
  c.handle({ type: 'likes', count: 15, total: 900 });
  await idle();
  assert.equal(sent.length, 0);
  c.handle({ type: 'likes', count: 150, total: 1050 });
  await idle();
  assert.deepEqual(sent, [`down ${ESC}`, `up ${ESC}`]);
  c.handle({ type: 'likes', count: 2000, total: 3100 });
  await idle();
  assert.equal(sent.filter((s) => s.startsWith('down')).length, 3, '2,000 and 3,000 too');
});

test('a Rose combo drops the weapon once per new Rose, not again for the same combo', async () => {
  const { c, sent, idle } = setup({ rules: [rule({ type: 'gift', gift: 'rose', perGift: true }, [{ type: 'key', keys: 'g' }])] });
  const rose = (n, end = false) => ({ type: 'gift', login: 'bob', giftId: '5655', giftName: 'Rose', giftType: 1, diamonds: 1, repeatCount: n, repeatEnd: end });
  c.handle(rose(1));
  c.handle(rose(3));
  c.handle(rose(3, true));
  await idle();
  assert.equal(sent.filter((s) => s === `down ${G}`).length, 3);
  c.handle({ ...rose(1), giftName: 'Galaxy', giftId: '1' });
  await idle();
  assert.equal(sent.filter((s) => s === `down ${G}`).length, 3, 'other gifts do nothing');
});

test('nothing happens when it is turned off, or when the game is not in front', async () => {
  const off = setup({ rules: [rule({ type: 'follow' }, [{ type: 'key', keys: 'esc' }])], settings: { armed: false } });
  off.c.handle({ type: 'follow', user: 'a' });
  await off.idle();
  assert.equal(off.sent.length, 0);
  const away = setup({ rules: [rule({ type: 'follow' }, [{ type: 'key', keys: 'esc' }])], fg: 'Discord.exe' });
  away.c.handle({ type: 'follow', user: 'a' });
  await away.idle();
  assert.equal(away.sent.length, 0);
  assert.match(away.c.state().log[0].result, /not in game \(Discord\.exe/);
});

test('cooldowns and the actions-per-minute limit hold', async () => {
  const { c, sent, idle, tick } = setup({ rules: [rule({ type: 'share' }, [{ type: 'key', keys: 'g' }], { cooldownSeconds: 10 })], settings: { maxPerMinute: 2 } });
  c.handle({ type: 'share' });
  c.handle({ type: 'share' });
  await idle();
  assert.equal(sent.filter((s) => s.startsWith('down')).length, 1, 'second is in cooldown');
  assert.ok(c.state().log.some((l) => /cooldown/.test(l.result)));
  tick(11000);
  c.handle({ type: 'share' });
  tick(11000);
  c.handle({ type: 'share' });
  await idle();
  assert.equal(sent.filter((s) => s.startsWith('down')).length, 2, 'only 2 per minute');
  assert.ok(c.state().log.some((l) => /too many/.test(l.result)));
});

test('chat commands, coins, and closing the game', async () => {
  const { c, sent, closed, idle } = setup({
    rules: [
      rule({ type: 'chat', command: '!jump' }, [{ type: 'key', keys: 'space' }]),
      rule({ type: 'coins', minCoins: 1000 }, [{ type: 'close', exe: '', force: true }], { onlyInGame: false }),
    ],
  });
  c.handle({ type: 'chat', user: 'v', text: '!JUMP please' });
  c.handle({ type: 'chat', user: 'v', text: 'jump' });
  c.handle({ type: 'gift', login: 'w', giftName: 'Rose', diamonds: 1, repeatCount: 1 });
  c.handle({ type: 'gift', login: 'w', giftName: 'Galaxy', diamonds: 1000, repeatCount: 1 });
  await idle();
  assert.equal(sent.filter((s) => s.startsWith('down')).length, 1);
  assert.deepEqual(closed, [['Game.exe', true]], 'empty exe = your game');
});

test('combos hold keys together and release in reverse; stop turns everything off', async () => {
  const { c, sent, idle } = setup({ rules: [rule({ type: 'follow' }, [{ type: 'key', keys: 'alt+f4' }])] });
  c.handle({ type: 'follow' });
  await idle();
  const [alt, f4] = parseKeys('alt+f4').map((k) => k[0]);
  assert.deepEqual(sent, [`down ${alt}`, `down ${f4}`, `up ${f4}`, `up ${alt}`]);
  await c.stop();
  assert.equal(c.state().settings.armed, false);
  c.handle({ type: 'follow' });
  await idle();
  assert.equal(sent.length, 4);
});

test('the Test button runs steps even while turned off; bad keys say which key', async () => {
  const { c, sent } = setup({ settings: { armed: false } });
  assert.deepEqual(await c.test([{ type: 'type', text: 'gg' }, { type: 'click', button: 'right' }]), { ok: true });
  assert.deepEqual(sent, ['type gg', 'mouse 8 0 0 0', 'mouse 16 0 0 0']);
  const bad = await c.test([{ type: 'key', keys: 'ctrl+banana' }]);
  assert.match(bad.error, /Unknown key "banana"/);
});

test('gifts seen are remembered for the picker, even while off', () => {
  const { c } = setup({ settings: { armed: false } });
  c.handle({ type: 'gift', login: 'a', giftName: 'Galaxy', diamonds: 1000, repeatCount: 1 });
  c.handle({ type: 'gift', login: 'a', giftName: 'Rose', diamonds: 1, repeatCount: 1 });
  assert.deepEqual(c.state().gifts.map((g) => g.name), ['Rose', 'Galaxy']);
});

test('the like-goal overlay shows likes left to the closest goal, and counts while off too', async () => {
  const { c } = setup({
    settings: { armed: false },
    rules: [rule({ type: 'likes', every: 1000 }, [{ type: 'key', keys: 'esc' }], { name: 'Pause' }), rule({ type: 'likes', every: 5000, once: true }, [{ type: 'key', keys: 'g' }], { name: 'Big one' })],
  });
  assert.deepEqual(c.nextLikeGoal(), { likes: 0, armed: false, goal: 1000, left: 1000, name: 'Pause' });
  c.handle({ type: 'likes', count: 30, total: 1234 });
  assert.equal(c.nextLikeGoal().left, 766);
  assert.equal(c.nextLikeGoal('big one').left, 5000 - 1234);
  c.handle({ type: 'likes', count: 30, total: 6000 });
  assert.equal(c.nextLikeGoal('big one').goal, null, 'a once-per-LIVE goal that is done shows nothing');
  c.newLive();
  assert.equal(c.nextLikeGoal().likes, 0);
});

test('a x3 gift on a rule with a cooldown still runs once (the queued run is started)', async () => {
  const { c, sent, idle } = setup({ rules: [rule({ type: 'gift', perGift: true }, [{ type: 'key', keys: 'g' }], { cooldownSeconds: 10 })] });
  c.handle({ type: 'gift', login: 'b', giftName: 'Rose', diamonds: 1, repeatCount: 3 });
  await idle();
  assert.equal(sent.filter((s) => s === `down ${G}`).length, 1);
  assert.equal(c.state().status.queue, 0);
});

test('like goals passed while turned off are not run in a burst when turned back on', async () => {
  const { c, sent, idle, store } = setup({ rules: [rule({ type: 'likes', every: 1000 }, [{ type: 'key', keys: 'esc' }])] });
  c.handle({ type: 'likes', count: 1000, total: 1000 });
  await idle();
  assert.equal(sent.filter((s) => s.startsWith('down')).length, 1);
  store.data.settings.armed = false;
  c.handle({ type: 'likes', count: 4000, total: 5000 });
  store.data.settings.armed = true;
  c.handle({ type: 'likes', count: 10, total: 5010 });
  await idle();
  assert.equal(sent.filter((s) => s.startsWith('down')).length, 1, '2,000-5,000 passed while off');
  c.handle({ type: 'likes', count: 1000, total: 6000 });
  await idle();
  assert.equal(sent.filter((s) => s.startsWith('down')).length, 2);
});
