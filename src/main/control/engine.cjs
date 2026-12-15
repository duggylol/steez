'use strict';
// Computer Control: TikTok LIVE events → keyboard, mouse and program actions on the streamer's PC.
//
// Rules pair a trigger (like goal, gift, coins, follow, share, subscribe, chat command) with a list
// of steps (press keys, type, click, move or shake the mouse, scroll, wait, close or open a
// program). Nothing runs unless the streamer has armed it; rules marked "only in game" only run
// while their game is the program in front; a global rate limit, per-rule cooldowns and a panic
// shortcut (stop) keep it in check. Rules run one at a time, in order.
const { parseKeys, MOUSE } = require('./input.cjs');

const DEFAULT_SETTINGS = { armed: false, target: 'this', gameExe: '', gameTitle: '', panicKey: 'Ctrl+Shift+End', maxPerMinute: 20 };
const TRIGGERS = ['likes', 'gift', 'coins', 'follow', 'share', 'subscribe', 'chat'];
const STEP_TYPES = ['key', 'type', 'click', 'move', 'shake', 'scroll', 'wait', 'close', 'open'];
const MAX_RULE_MS = 60000; // a rule never runs longer than this
const MAX_PER_EVENT = 10; // a x50 gift combo still runs a rule at most this many times at once

const clamp = (v, lo, hi, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const str = (v, n = 200) => String(v ?? '').slice(0, n);
const EXE = /^[\w .()&+,-]{1,100}\.exe$/i;

function cleanStep(s = {}) {
  const type = STEP_TYPES.includes(s.type) ? s.type : 'key';
  switch (type) {
    case 'key':
      return { type, keys: str(s.keys, 60).toLowerCase(), holdMs: clamp(s.holdMs, 0, 30000, 0), repeat: clamp(s.repeat, 1, 100, 1), delayMs: clamp(s.delayMs, 0, 10000, 100) };
    case 'type':
      return { type, text: str(s.text, 500) };
    case 'click':
      return { type, button: ['left', 'right', 'middle'].includes(s.button) ? s.button : 'left', holdMs: clamp(s.holdMs, 0, 30000, 0), repeat: clamp(s.repeat, 1, 100, 1), delayMs: clamp(s.delayMs, 0, 10000, 100) };
    case 'move':
      return { type, dx: clamp(s.dx, -20000, 20000, 0), dy: clamp(s.dy, -20000, 20000, 0), durationMs: clamp(s.durationMs, 0, 10000, 300) };
    case 'shake':
      return { type, durationMs: clamp(s.durationMs, 100, 15000, 1500), strength: clamp(s.strength, 1, 500, 40) };
    case 'scroll':
      return { type, amount: clamp(s.amount, -50, 50, -3) };
    case 'wait':
      return { type, ms: clamp(s.ms, 0, 30000, 500) };
    case 'close':
      return { type, exe: str(s.exe, 100), force: !!s.force };
    case 'open':
      return { type, target: str(s.target, 500) };
  }
  return { type: 'wait', ms: 0 };
}

function cleanRule(r = {}, i = 0) {
  const t = r.trigger || {};
  return {
    id: str(r.id, 64) || `rule-${Date.now()}-${i}`,
    name: str(r.name, 80) || 'Rule',
    enabled: r.enabled !== false,
    trigger: {
      type: TRIGGERS.includes(t.type) ? t.type : 'gift',
      every: clamp(t.every, 1, 100000000, 1000),
      once: !!t.once,
      gift: str(t.gift, 60),
      minCoins: clamp(t.minCoins, 0, 1000000, 0),
      perGift: t.perGift !== false,
      command: str(t.command, 60),
    },
    cooldownSeconds: clamp(r.cooldownSeconds, 0, 86400, 10),
    onlyInGame: r.onlyInGame !== false,
    steps: (Array.isArray(r.steps) ? r.steps : []).slice(0, 50).map(cleanStep),
  };
}

function cleanSettings(s = {}, cur = DEFAULT_SETTINGS) {
  const n = { ...DEFAULT_SETTINGS, ...cur, ...s };
  return {
    armed: !!n.armed,
    target: n.target === 'bridge' ? 'bridge' : 'this', // where keys are pressed: this PC, or the game PC (Steez Control Bridge)
    gameExe: EXE.test(n.gameExe || '') ? n.gameExe : '',
    gameTitle: str(n.gameTitle, 100),
    panicKey: str(n.panicKey, 40) || DEFAULT_SETTINGS.panicKey,
    maxPerMinute: clamp(n.maxPerMinute, 1, 600, 20),
  };
}

/** One short sentence for the log, e.g. "Rose x3 from @bob". */
function describe(ev) {
  const who = ev.user ? ` from @${ev.user}` : '';
  switch (ev.type) {
    case 'likes':
      return `${Number(ev.total || 0).toLocaleString('en-US')} likes`;
    case 'gift':
      return `${ev.giftName}${ev.count > 1 ? ` x${ev.count}` : ''}${who}`;
    case 'chat':
      return `"${str(ev.text, 40)}"${who}`;
    default:
      return `${ev.type}${who}`;
  }
}

/**
 * @param {object} o
 * @param {object} o.store      createStore(...) for 'control' ({ settings, rules, gifts })
 * @param {object} o.input      InputHelper (or a fake in tests)
 * @param {Function} o.closeProgram  (exe, force) => Promise
 * @param {Function} o.openTarget    (target) => Promise
 * @param {Function} [o.onChange]    called with the public state on every change
 */
function createControl({ store, input, closeProgram, openTarget, onChange = () => {}, log = console, now = () => Date.now(), sleep: sleepFn }) {
  const data = store.data;
  data.settings = cleanSettings(data.settings);
  data.rules = (Array.isArray(data.rules) ? data.rules : []).map(cleanRule);
  data.gifts = Array.isArray(data.gifts) ? data.gifts : [];

  const runLog = [];
  const lastRun = new Map(); // rule id → ms
  const recent = []; // times rules started (rate limit)
  const queue = [];
  const streaks = new Map(); // login|giftId → last repeatCount seen
  const likeFired = new Map(); // rule id → milestones already fired this LIVE
  let likeTotal = 0;
  let running = '';
  let runningId = '';
  let gen = 0; // bumps on stop: running steps notice and quit
  let tiktok = 'idle';
  const held = new Set(); // keys/buttons currently held down (released on stop)

  const sleep =
    sleepFn ||
    ((ms, g) =>
      new Promise((resolve) => {
        const t = setTimeout(resolve, ms);
        t.unref?.();
      }).then(() => {
        if (g !== gen) throw new Error('stopped');
      }));

  function state() {
    return {
      settings: data.settings,
      rules: data.rules,
      status: { helper: input.status, helperError: input.error || '', tiktok, likeTotal, queue: queue.length, running, runningId },
      log: runLog,
      gifts: data.gifts,
    };
  }
  const changed = () => onChange(state());
  function note(rule, trigger, result) {
    runLog.unshift({ at: now(), rule: rule?.name || 'Test', trigger, result });
    runLog.length = Math.min(runLog.length, 50);
    changed();
  }

  // ─── Running steps ───────────────────────────────────────────
  const BUTTONS = { left: ['leftdown', 'leftup'], right: ['rightdown', 'rightup'], middle: ['middledown', 'middleup'] };
  async function runSteps(steps, g) {
    const started = now();
    const check = () => {
      if (g !== gen) throw new Error('stopped');
      if (now() - started > MAX_RULE_MS) throw new Error('took longer than 60 seconds');
    };
    for (const s of steps) {
      check();
      if (s.type === 'key') {
        const keys = parseKeys(s.keys);
        for (let i = 0; i < s.repeat; i++) {
          check();
          for (const k of keys) {
            await input.keyDown(k);
            held.add(`k${k[0]}:${k[1] ? 1 : 0}`);
          }
          await sleep(Math.max(30, s.holdMs), g).finally(async () => {
            for (const k of [...keys].reverse()) {
              await input.keyUp(k).catch(() => {});
              held.delete(`k${k[0]}:${k[1] ? 1 : 0}`);
            }
          });
          if (i < s.repeat - 1) await sleep(s.delayMs, g);
        }
      } else if (s.type === 'type') {
        await input.typeText(s.text);
      } else if (s.type === 'click') {
        const [down, up] = BUTTONS[s.button];
        for (let i = 0; i < s.repeat; i++) {
          check();
          await input.mouse(MOUSE[down]);
          held.add(`m${s.button}`);
          await sleep(Math.max(20, s.holdMs), g).finally(async () => {
            await input.mouse(MOUSE[up]).catch(() => {});
            held.delete(`m${s.button}`);
          });
          if (i < s.repeat - 1) await sleep(s.delayMs, g);
        }
      } else if (s.type === 'move') {
        const n = Math.max(1, Math.round(s.durationMs / 10));
        let sx = 0;
        let sy = 0;
        for (let i = 1; i <= n; i++) {
          check();
          const x = Math.round((s.dx * i) / n) - sx;
          const y = Math.round((s.dy * i) / n) - sy;
          sx += x;
          sy += y;
          if (x || y) await input.mouse(MOUSE.move, x, y);
          if (n > 1) await sleep(10, g);
        }
      } else if (s.type === 'shake') {
        const end = now() + s.durationMs;
        let ox = 0;
        let oy = 0;
        while (now() < end) {
          check();
          const x = Math.round((Math.random() * 2 - 1) * s.strength);
          const y = Math.round((Math.random() * 2 - 1) * s.strength);
          await input.mouse(MOUSE.move, x - ox, y - oy);
          ox = x;
          oy = y;
          await sleep(16, g);
        }
        if (ox || oy) await input.mouse(MOUSE.move, -ox, -oy); // end where it started
      } else if (s.type === 'scroll') {
        await input.mouse(MOUSE.wheel, 0, 0, Math.round(s.amount * 120));
      } else if (s.type === 'wait') {
        await sleep(s.ms, g);
      } else if (s.type === 'close') {
        const exe = s.exe || data.settings.gameExe;
        if (!EXE.test(exe || '')) throw new Error('No program to close: pick your game first.');
        await closeProgram(exe, s.force);
      } else if (s.type === 'open') {
        if (!s.target) throw new Error('Nothing to open.');
        await openTarget(s.target);
      }
    }
  }

  async function releaseHeld() {
    for (const h of [...held]) {
      try {
        if (h.startsWith('k')) {
          const [scan, ext] = h.slice(1).split(':');
          await input.keyUp([Number(scan), ext === '1']);
        } else {
          await input.mouse(MOUSE[`${h.slice(1)}up`]);
        }
      } catch {
        /* ignore */
      }
      held.delete(h);
    }
  }

  // ─── Queue ────────────────────────────────────────────────────
  let pumping = false;
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length) {
        const job = queue.shift();
        const g = gen;
        const { rule, trigger } = job;
        if (!data.settings.armed) {
          note(rule, trigger, 'skipped: turned off');
          continue;
        }
        if (rule.onlyInGame) {
          const game = data.settings.gameExe;
          let fg = '';
          try {
            fg = (await input.foreground()).exe;
          } catch {
            /* treat as not in game */
          }
          if (!game || fg.toLowerCase() !== game.toLowerCase()) {
            note(rule, trigger, game ? `skipped: not in game (${fg || 'unknown'} in front)` : 'skipped: no game picked');
            continue;
          }
        }
        running = rule.name;
        runningId = rule.id;
        changed();
        try {
          await runSteps(rule.steps, g);
          note(rule, trigger, 'done');
        } catch (e) {
          await releaseHeld();
          note(rule, trigger, e.message === 'stopped' ? 'stopped' : `error: ${e.message}`);
        } finally {
          running = '';
          runningId = '';
        }
      }
    } finally {
      pumping = false;
      changed();
    }
  }

  /** A trigger matched: apply cooldown and the rate limit, then queue it. */
  function fire(rule, ev, times = 1) {
    const trigger = describe(ev);
    for (let i = 0; i < Math.min(times, MAX_PER_EVENT); i++) {
      const t = now();
      const last = lastRun.get(rule.id) || 0;
      // `break`, not `return`: runs already queued by this event (a x3 gift) must still start.
      if (rule.cooldownSeconds && t - last < rule.cooldownSeconds * 1000) {
        if (i === 0) note(rule, trigger, 'skipped: cooldown');
        break;
      }
      while (recent.length && t - recent[0] > 60000) recent.shift();
      if (recent.length >= data.settings.maxPerMinute) {
        note(rule, trigger, 'skipped: too many actions this minute');
        break;
      }
      recent.push(t);
      lastRun.set(rule.id, t);
      queue.push({ rule, trigger });
    }
    changed();
    pump();
  }

  // ─── TikTok events ───────────────────────────────────────────
  function handle(ev) {
    if (ev?.type === 'gift') rememberGift(ev); // for the gift picker, even while off
    if (!ev || !data.settings.armed) {
      if (ev?.type === 'likes') {
        likeTotal = Math.max(likeTotal, Number(ev.total) || likeTotal + (Number(ev.count) || 0));
        // Like goals passed while off are skipped, not run in a burst once it's turned back on.
        likeFired.clear();
      }
      return;
    }
    const rules = data.rules.filter((r) => r.enabled && r.steps.length);
    if (ev.type === 'likes') {
      const prev = likeTotal;
      likeTotal = Number(ev.total) > 0 ? Math.max(prev, Number(ev.total)) : prev + (Number(ev.count) || 0);
      for (const r of rules.filter((x) => x.trigger.type === 'likes')) {
        const N = r.trigger.every;
        if (r.trigger.once) {
          if (prev < N && likeTotal >= N && !likeFired.get(r.id)) {
            likeFired.set(r.id, 1);
            fire(r, { type: 'likes', total: N });
          }
        } else {
          const milestones = Math.floor(likeTotal / N);
          const done = likeFired.get(r.id) ?? Math.floor(prev / N);
          if (milestones > done) {
            likeFired.set(r.id, milestones);
            fire(r, { type: 'likes', total: milestones * N }, milestones - done);
          } else if (!likeFired.has(r.id)) likeFired.set(r.id, done);
        }
      }
      changed();
      return;
    }
    if (ev.type === 'gift') {
      // Combo gifts arrive several times with a growing count: act on what's new each time.
      const key = `${ev.login}|${ev.giftId || ev.giftName}`;
      let count = Math.max(1, Number(ev.repeatCount) || 1);
      if (Number(ev.giftType) === 1) {
        const last = streaks.get(key) || 0;
        const delta = count >= last ? count - last : count;
        if (ev.repeatEnd) streaks.delete(key);
        else streaks.set(key, count);
        count = delta;
      }
      if (count <= 0) return;
      const e2 = { type: 'gift', user: ev.login, giftName: ev.giftName, count };
      for (const r of rules) {
        const t = r.trigger;
        if (t.type === 'gift') {
          if (t.gift && t.gift.toLowerCase() !== String(ev.giftName || '').toLowerCase()) continue;
          if (t.minCoins && (Number(ev.diamonds) || 0) < t.minCoins) continue;
        } else if (t.type === 'coins') {
          if ((Number(ev.diamonds) || 0) < Math.max(1, t.minCoins)) continue;
        } else continue;
        fire(r, e2, t.perGift ? count : 1);
      }
      return;
    }
    if (ev.type === 'chat') {
      const text = String(ev.text || '').trim().toLowerCase();
      for (const r of rules.filter((x) => x.trigger.type === 'chat' && x.trigger.command)) {
        const cmd = r.trigger.command.trim().toLowerCase();
        if (text === cmd || text.startsWith(cmd + ' ')) fire(r, ev);
      }
      return;
    }
    for (const r of rules.filter((x) => x.trigger.type === ev.type)) fire(r, ev);
  }

  function rememberGift(ev) {
    if (!ev.giftName) return;
    const i = data.gifts.findIndex((g) => g.name.toLowerCase() === ev.giftName.toLowerCase());
    if (i >= 0) return;
    data.gifts.push({ name: ev.giftName, diamonds: Number(ev.diamonds) || 0, image: ev.giftImage || '' });
    data.gifts.sort((a, b) => a.diamonds - b.diamonds || a.name.localeCompare(b.name));
    data.gifts.length = Math.min(data.gifts.length, 300);
    store.save();
  }

  /**
   * The next like goal, for the overlay: the closest milestone of the enabled like rules
   * (or of the rule named `only`). null when there is none.
   */
  function nextLikeGoal(only = '') {
    let best = null;
    for (const r of data.rules) {
      if (!r.enabled || r.trigger.type !== 'likes') continue;
      if (only && r.name.toLowerCase() !== String(only).toLowerCase()) continue;
      const N = r.trigger.every;
      const goal = r.trigger.once ? (likeTotal < N ? N : null) : (Math.floor(likeTotal / N) + 1) * N;
      if (goal != null && (!best || goal < best.goal)) best = { goal, left: goal - likeTotal, name: r.name };
    }
    return { likes: likeTotal, armed: data.settings.armed, ...(best || { goal: null, left: null, name: '' }) };
  }

  /** A new LIVE started: like goals count from zero again. */
  function newLive() {
    likeTotal = 0;
    likeFired.clear();
    streaks.clear();
    changed();
  }

  return {
    state,
    handle,
    nextLikeGoal,
    newLive,
    setTikTok(st) {
      tiktok = st || 'idle';
      changed();
    },
    save(patch = {}) {
      if (patch.settings) data.settings = cleanSettings(patch.settings, data.settings);
      if (Array.isArray(patch.rules)) data.rules = patch.rules.slice(0, 200).map(cleanRule);
      store.save();
      changed();
      return state();
    },
    /** Run steps now (after the page's countdown), even when turned off. */
    async test(steps) {
      const g = gen;
      const clean = (Array.isArray(steps) ? steps : []).slice(0, 50).map(cleanStep);
      running = 'Test';
      changed();
      try {
        await runSteps(clean, g);
        note(null, 'Test button', 'done');
        return { ok: true };
      } catch (e) {
        await releaseHeld();
        note(null, 'Test button', e.message === 'stopped' ? 'stopped' : `error: ${e.message}`);
        return { ok: false, error: e.message };
      } finally {
        running = '';
        changed();
      }
    },
    /** Panic: turn off, drop everything queued, stop what's running, let go of held keys. */
    async stop() {
      gen++;
      queue.length = 0;
      data.settings.armed = false;
      store.save();
      await releaseHeld();
      note(null, 'Stop', 'everything stopped and turned off');
      return state();
    },
  };
}

module.exports = { createControl, cleanRule, cleanStep, cleanSettings, DEFAULT_SETTINGS, TRIGGERS, STEP_TYPES };
