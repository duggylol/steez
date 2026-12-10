// Gift spin wheel: one spin for every N subs a single person gifts at once (a gift bomb).
// With N = 5, a 25-sub gift bomb is 5 spins; five separate single gifts don't count.
// The overlay (/overlay/wheel) gets a `wheel` message with the results already picked, slides in
// from the right, spins once per result, then hides again.
import crypto from 'node:crypto';
import { db, save } from '../store.js';
import { log } from '../logger.js';
import { broadcast } from '../web/hub.js';

export const WHEEL_COLORS = ['#ff5a5f', '#ffb400', '#2ec4b6', '#5b8cff', '#a970ff', '#ff7ab6', '#7bd88f', '#ff8c42'];
const SAMPLE = ['10 push-ups', 'Talk in an accent', 'Chat picks my next game', 'Spin again', 'Sing a song', 'No swearing for 15 min', 'Hot sauce shot', 'Wear a silly hat'];

export const WHEEL_DEFAULTS = {
  enabled: true,
  perSpin: 5, // subs gifted at once per spin
  maxSpins: 20, // per gift bomb
  spinSeconds: 5,
  sound: true,
  volume: 70,
  chat: false, // post the results in chat once the wheel stops
  chatMessage: '🎡 ${user} gifted ${amount} subs: ${results}',
  items: SAMPLE.map((text, i) => ({ id: 'w' + i, text, color: WHEEL_COLORS[i % WHEEL_COLORS.length], weight: 1 })),
};

const hex = (v, d) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : d);
const int = (v, d, min, max) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};

/** Clean a settings edit (any subset of fields) over the current settings. */
export function cleanWheel(input, cur) {
  const c = { ...WHEEL_DEFAULTS, ...(cur || {}) };
  const i = input && typeof input === 'object' ? input : {};
  const out = {
    enabled: typeof i.enabled === 'boolean' ? i.enabled : c.enabled,
    perSpin: int(i.perSpin, c.perSpin, 1, 500),
    maxSpins: int(i.maxSpins, c.maxSpins, 1, 100),
    spinSeconds: int(i.spinSeconds, c.spinSeconds, 2, 15),
    sound: typeof i.sound === 'boolean' ? i.sound : c.sound,
    volume: int(i.volume, c.volume, 0, 100),
    chat: typeof i.chat === 'boolean' ? i.chat : c.chat,
    chatMessage: typeof i.chatMessage === 'string' ? i.chatMessage.slice(0, 300) : c.chatMessage,
    items: c.items,
  };
  if (Array.isArray(i.items)) {
    out.items = i.items.slice(0, 40).map((it, k) => ({
      id: typeof it?.id === 'string' && it.id ? it.id.slice(0, 40) : crypto.randomUUID(),
      text: String(it?.text ?? '').slice(0, 80),
      color: hex(it?.color, WHEEL_COLORS[k % WHEEL_COLORS.length]),
      weight: int(it?.weight, 1, 1, 10),
    }));
  }
  return out;
}

/** Weighted pick: an item with chance 3 is three times as likely as one with chance 1. */
export function pickIndex(items, rand = Math.random) {
  const total = items.reduce((a, it) => a + (it.weight || 1), 0);
  let r = rand() * total;
  for (let k = 0; k < items.length; k++) {
    r -= items[k].weight || 1;
    if (r < 0) return k;
  }
  return items.length - 1;
}

export function init(bot) {
  db.wheel = cleanWheel(db.wheel, db.wheel);
  db.wheelHistory ||= [];
  const W = () => db.wheel;
  const usable = () => W().items.filter((it) => it.text.trim());

  /** Picks `count` results and sends them to the overlay. Returns the spin (or an error). */
  function spin({ user, amount, count, test }) {
    const items = usable();
    if (items.length < 2) return { error: 'Add at least 2 things to the wheel first.' };
    const n = Math.max(1, Math.min(count, W().maxSpins));
    const results = Array.from({ length: n }, () => pickIndex(items));
    const s = {
      id: crypto.randomUUID(),
      user: user || 'Someone',
      amount: Number(amount) || 0,
      test: !!test,
      items: items.map(({ id, text, color }) => ({ id, text, color })),
      results,
      spinSeconds: W().spinSeconds,
      sound: W().sound,
      volume: W().volume,
    };
    broadcast('wheel', s);
    const texts = results.map((k) => items[k].text);
    db.wheelHistory.unshift({ at: Date.now(), user: s.user, amount: s.amount, results: texts, test: s.test });
    db.wheelHistory.length = Math.min(db.wheelHistory.length, 50);
    save();
    // Say the results once the wheel has stopped (about spin time + 3 s per spin), never for tests.
    if (W().chat && !test && W().chatMessage.trim()) {
      const text = W()
        .chatMessage.replaceAll('${user}', s.user)
        .replaceAll('${amount}', String(s.amount))
        .replaceAll('${spins}', String(n))
        .replaceAll('${results}', texts.join(' · '));
      setTimeout(() => bot.say(text).catch?.(() => {}), (n * (W().spinSeconds + 3) + 2) * 1000).unref?.();
    }
    log.info(`Spin wheel: ${n} spin${n === 1 ? '' : 's'} for ${s.user}${test ? ' (test)' : ''}: ${texts.join(', ')}`);
    return { ok: true, spins: n, results: texts };
  }

  bot.on('alert', (a) => {
    if (!W().enabled || a.type !== 'giftbomb') return;
    const count = Math.floor((Number(a.amount) || 0) / W().perSpin);
    if (count > 0) spin({ user: a.user, amount: a.amount, count, test: !!a.test });
  });

  bot.wheelState = () => ({ items: usable().map(({ id, text, color }) => ({ id, text, color })), spinSeconds: W().spinSeconds, sound: W().sound, volume: W().volume });
  bot.action('wheel:get', () => ({ settings: W(), history: db.wheelHistory, colors: WHEEL_COLORS }));
  bot.action('wheel:save', (patch = {}) => {
    db.wheel = cleanWheel(patch, W());
    save();
    broadcast('wheel:items', bot.wheelState());
    return { settings: W() };
  });
  bot.action('wheel:test', ({ spins = 1 } = {}) => {
    const n = int(spins, 1, 1, 20);
    return spin({ user: 'Test', amount: n * W().perSpin, count: n, test: true });
  });
}
