// More AI tools: the rest of Steez (timers, quotes, commands, shop, achievements, casino, the spin
// wheel, games, alerts, hype, stats, subathon events, the queue, Fortnite chests, settings).
// Same shape as aiTools.js: { name, level, category, description, input, run(args, ctx) }.
// level 'everyone' = harmless read-only lookups; 'moderator' = changes something (follows the AI
// "control level" setting). Every run() validates its input and returns a small JSON-able result.
import { db, save, findUser } from '../store.js';
import { normLogin, fmtDuration } from '../util.js';
import { viewerPnl } from '../pnl.js';
import { ACHIEVEMENTS } from './achievements.js';

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const num = (description, extra = {}) => ({ type: 'number', description, ...extra });
const bool = (description) => ({ type: 'boolean', description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const strList = (description, extra = {}) => ({ type: 'array', items: { type: 'string' }, description, ...extra });
const changesOf = (description) => ({
  type: 'object',
  description,
  additionalProperties: { anyOf: [{ type: 'number' }, { type: 'boolean' }, { type: 'string' }] },
});

const LEVEL_NAMES = ['everyone', 'regular', 'subscriber', 'vip', 'moderator', 'broadcaster'];
const EFFECTS = ['confetti', 'emoterain', 'tts', 'shake', 'spotlight'];
const ALERT_TYPES = ['follow', 'sub', 'resub', 'giftsub', 'giftbomb', 'cheer', 'raid', 'redemption'];
const EVENT_KEYS = ['follow', 'sub', 'resub', 'giftsub', 'giftbomb', 'cheer', 'raid', 'firstTimeChatter', 'returningViewer', 'firstOfStream', 'adBreak', 'streamOnline'];
const GAMES = ['gamble', 'slots', 'duel', 'heist', 'roulette', 'fishing', 'jackpot', 'plinko', 'checkin', 'boss', 'trivia'];
const FILTERS = ['links', 'caps', 'symbols', 'emotes', 'length', 'repetition', 'zalgo', 'bannedWords', 'spamBots'];
const MAX = 10;

// ─── Small validation helpers ─────────────────────────────────
function number(v, name, lo, hi) {
  const n = Number(v);
  if (v === undefined || v === null || v === '' || !Number.isFinite(n)) throw new Error(`${name} must be a number.`);
  return Math.min(hi, Math.max(lo, n));
}
const int = (v, name, lo, hi) => Math.round(number(v, name, lo, hi));
function text(v, name, max = 450) {
  const s = String(v ?? '').trim();
  if (!s) throw new Error(`${name} is missing.`);
  if (s.length > max) throw new Error(`${name} is too long (max ${max} characters).`);
  return s;
}
// ${eval …} / $(eval …) run code. Also refuse a variable name built from another variable
// ("$(e${9|}val …)", "$(${1} …)") and "$" right before a variable ("$${1}" with "(eval …)" typed in chat).
const EVAL = /\$[{(]\s*eval|\$[{(]\s*[^\s|{}()]*\$|\$\$[{(]/i;
export function noEval(s) {
  if (EVAL.test(String(s))) throw new Error('${eval} is not allowed from the AI.');
  return s;
}
const short = (s, n = 100) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const cleanName = (s) => normLogin(s).replace(/^!/, '');
const when = (t) => (t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') : null);
const ago = (t) => (t ? `${fmtDuration(Date.now() - t, 2)} ago` : null);
const hours = (u) => Math.round((u.watchMinutes || 0) / 6) / 10;

const FLOAT_KEYS = new Set(['doubleMultiplier', 'tripleMultiplier', 'jackpotMultiplier', 'subscriberMultiplier', 'threshold', 'ttsRate']);
/**
 * Apply scalar changes (numbers, booleans, strings) to a settings object. Only keys that already
 * exist with the same type can change; lists and nested objects are refused (they have their own tools).
 * rules: { limits: { key: [lo, hi] }, enums: { key: [...] }, skip: RegExp, maxText }
 */
function patchScalars(target, changes, rules = {}) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length) throw new Error('Nothing to change.');
  const next = {};
  for (const [key, value] of Object.entries(changes)) {
    if (!(key in target)) throw new Error(`Unknown setting "${key}". Settings: ${scalarKeys(target, rules.skip).join(', ')}`);
    if (rules.skip?.test(key)) throw new Error(`"${key}" can't be changed by the AI.`);
    const cur = target[key];
    if (typeof cur === 'boolean') {
      if (typeof value !== 'boolean') throw new Error(`"${key}" must be true or false.`);
      next[key] = value;
    } else if (typeof cur === 'number') {
      const [lo, hi] = rules.limits?.[key] || [0, 1e9];
      const n = number(value, `"${key}"`, lo, hi);
      next[key] = FLOAT_KEYS.has(key) ? Math.round(n * 100) / 100 : Math.round(n);
    } else if (typeof cur === 'string') {
      const s = String(value ?? '').trim();
      if (rules.enums?.[key] && !rules.enums[key].includes(s)) throw new Error(`"${key}" must be one of: ${rules.enums[key].join(', ')}.`);
      if (s.length > (rules.maxText || 450)) throw new Error(`"${key}" is too long.`);
      next[key] = noEval(s);
    } else throw new Error(`"${key}" is a list or group and can't be changed here.`);
  }
  Object.assign(target, next);
  return next;
}
const scalarKeys = (o, skip) => Object.keys(o || {}).filter((k) => ['boolean', 'number', 'string'].includes(typeof o[k]) && !skip?.test(k));
const scalars = (o, skip) => Object.fromEntries(scalarKeys(o, skip).map((k) => [k, typeof o[k] === 'string' ? short(o[k], 160) : o[k]]));

export function createSteezTools(bot) {
  const run = (name, args) => bot.runAction(name, args);
  const settingsChanged = () => {
    save();
    bot.overlay?.('settings', db.settings);
  };
  const ignored = () =>
    new Set([...(db.settings.general.ignoredUsers || []).map(normLogin), bot.state?.channel, bot.state?.botLogin, bot.relay?.info?.login].filter(Boolean));
  const viewers = () => Object.values(db.users || {}).filter((u) => !ignored().has(u.login));
  const needUser = (username) => {
    const u = findUser(normLogin(username));
    if (!u) throw new Error(`No record of ${normLogin(username) || 'that viewer'} yet.`);
    return u;
  };
  const isBroadcaster = (ctx) => ctx?.user?.level === 'broadcaster' || !!ctx?.user?.isBroadcaster;

  const TOOLS = [
    // ─── Quotes ──────────────────────────────────────────────
    {
      name: 'get_quote',
      level: 'everyone',
      category: 'quotes',
      description: 'Look up a quote from the channel quote book: by number, by search words, or a random one when neither is given.',
      input: obj({ id: num('Quote number', { minimum: 1 }), search: str('Words to search for in the quote text or game') }),
      run: ({ id, search } = {}) => {
        const all = db.quotes || [];
        if (!all.length) throw new Error('There are no quotes yet.');
        let hits = all;
        if (id != null) hits = all.filter((q) => q.id === int(id, 'id', 1, 1e9));
        else if (search) {
          const s = String(search).toLowerCase().trim();
          hits = all.filter((q) => q.text.toLowerCase().includes(s) || (q.game || '').toLowerCase().includes(s));
        }
        if (!hits.length) throw new Error(id != null ? `Quote #${id} doesn't exist.` : 'No matching quote.');
        const q = hits[Math.floor(Math.random() * hits.length)];
        return { quote: { id: q.id, text: q.text, game: q.game || null, date: q.date ? when(q.date).slice(0, 10) : null }, matches: hits.length, total: all.length };
      },
    },
    {
      name: 'manage_quote',
      level: 'moderator',
      category: 'quotes',
      description: 'Add a new quote, change the text of a quote, or delete one quote by number. Only when explicitly asked.',
      input: obj(
        {
          action: str('What to do', { enum: ['add', 'edit', 'delete'] }),
          id: num('Quote number (edit, delete)', { minimum: 1 }),
          text: str('Quote text (add, edit)', { maxLength: 400 }),
          game: str('Game it was said in (add, optional; defaults to the current category)'),
        },
        ['action'],
      ),
      run: ({ action, id, text: t, game }, ctx) => {
        db.quotes ||= [];
        db.meta ||= { quoteSeq: 0 };
        if (action === 'add') {
          const body = text(t, 'Quote text', 400).replace(/^"|"$/g, '');
          const qid = ++db.meta.quoteSeq;
          db.quotes.push({ id: qid, text: body, game: game ? short(game, 80) : bot.state?.stream?.game || '', date: Date.now(), addedBy: ctx?.user?.login || 'ai' });
          save();
          return { added: qid, text: body };
        }
        const n = int(id, 'Quote number', 1, 1e9);
        const i = db.quotes.findIndex((q) => q.id === n);
        if (i < 0) throw new Error(`Quote #${n} doesn't exist.`);
        if (action === 'edit') {
          db.quotes[i].text = text(t, 'Quote text', 400);
          save();
          return { edited: n, text: db.quotes[i].text };
        }
        if (action === 'delete') {
          db.quotes.splice(i, 1);
          save();
          return { deleted: n };
        }
        throw new Error('Unknown action.');
      },
    },

    // ─── Commands & counters ─────────────────────────────────
    {
      name: 'list_commands',
      level: 'everyone',
      category: 'commands',
      description: "List the chat commands the person asking can use (custom and built-in). With search, also shows what matching custom commands reply.",
      input: obj({ search: str('Part of a command name to look for') }),
      run: ({ search } = {}, ctx) => {
        const q = cleanName(search || '');
        const can = (lvl) => (ctx?.user && bot.hasLevel ? bot.hasLevel(ctx.user, lvl || 'everyone') : (lvl || 'everyone') === 'everyone');
        const custom = Object.entries(db.commands || {}).filter(([n, c]) => c.enabled !== false && !c.hidden && can(c.level) && (!q || n.includes(q)));
        const builtin = [...(bot.builtins?.keys?.() || [])].filter((n) => {
          const def = { ...bot.builtins.get(n), ...(db.builtins?.[n] || {}) };
          return def.enabled !== false && can(def.level) && (!q || n.includes(q));
        });
        const p = bot.prefix || '!';
        const out = { prefix: p, custom: custom.slice(0, 50).map(([n]) => p + n), builtin: builtin.slice(0, 50).map((n) => p + n), totalCustom: custom.length, totalBuiltin: builtin.length };
        if (q) out.replies = custom.slice(0, MAX).map(([n, c]) => ({ command: p + n, reply: short(c.response, 160) }));
        return out;
      },
    },
    {
      name: 'manage_command',
      level: 'moderator',
      category: 'commands',
      description:
        'Change ONE existing chat command: show its details, change a custom command\'s reply, turn a custom or built-in command on/off, delete a custom command, set its cooldown, permission level or points cost, add/remove an alias, or rename it. To create a new command use add_command. Only when explicitly asked.',
      input: obj(
        {
          action: str('What to do', { enum: ['show', 'edit', 'enable', 'disable', 'delete', 'set_cooldown', 'set_level', 'set_cost', 'add_alias', 'remove_alias', 'rename'] }),
          name: str('Command name, with or without !'),
          response: str('New reply text (edit)', { maxLength: 450 }),
          seconds: num('Global cooldown in seconds (set_cooldown)', { minimum: 0, maximum: 86400 }),
          user_seconds: num('Per-viewer cooldown in seconds (set_cooldown, optional)', { minimum: 0, maximum: 86400 }),
          level: str('Who can use it (set_level)', { enum: LEVEL_NAMES }),
          cost: num('Points it costs to use (set_cost, 0 = free)', { minimum: 0, maximum: 10000000 }),
          alias: str('Alias name (add_alias, remove_alias)'),
          new_name: str('New name (rename)'),
        },
        ['action', 'name'],
      ),
      run: (a, ctx) => {
        const n = cleanName(a.name);
        if (!/^\S{1,40}$/.test(n)) throw new Error('Give a command name.');
        const custom = Object.hasOwn(db.commands || {}, n) ? db.commands[n] : undefined; // never "__proto__"
        const builtin = bot.builtins?.get?.(n);
        if (!custom && !builtin) throw new Error(`!${n} doesn't exist.`);
        db.builtins ||= {};
        const over = () => (db.builtins[n] ||= {});
        const customOnly = () => {
          if (!custom) throw new Error(`!${n} is a built-in command; that can only be changed in the Steez app.`);
        };
        switch (a.action) {
          case 'show':
            if (custom)
              return { command: `!${n}`, type: 'custom', reply: short(custom.response, 300), level: custom.level || 'everyone', cooldown: custom.cooldown || 0, userCooldown: custom.userCooldown || 0, cost: custom.cost || 0, aliases: custom.aliases || [], enabled: custom.enabled !== false, uses: custom.uses || 0 };
            {
              const d = { ...builtin, ...(db.builtins[n] || {}) };
              return { command: `!${n}`, type: 'builtin', description: d.description || '', usage: d.usage || '', level: d.level || 'everyone', cooldown: d.cooldown || 0, userCooldown: d.userCooldown || 0, enabled: d.enabled !== false };
            }
          case 'edit':
            customOnly();
            custom.response = noEval(text(a.response, 'Reply', 450));
            break;
          case 'enable':
          case 'disable':
            if (custom) custom.enabled = a.action === 'enable';
            else if (a.action === 'disable' && n === 'cmd') throw new Error('!cmd can only be turned off in the Steez app.');
            else over().enabled = a.action === 'enable';
            break;
          case 'delete':
            customOnly();
            delete db.commands[n];
            save();
            return { deleted: `!${n}` };
          case 'set_cooldown': {
            const t = custom || over();
            t.cooldown = int(a.seconds, 'seconds', 0, 86400);
            if (a.user_seconds != null) t.userCooldown = int(a.user_seconds, 'user_seconds', 0, 86400);
            break;
          }
          case 'set_level': {
            if (!LEVEL_NAMES.includes(a.level)) throw new Error(`Level must be one of: ${LEVEL_NAMES.join(', ')}.`);
            // Never let a built-in mod/streamer command open up to lower levels unless the streamer asks.
            if (builtin && !custom && LEVEL_NAMES.indexOf(a.level) < LEVEL_NAMES.indexOf(builtin.level || 'everyone') && !isBroadcaster(ctx))
              throw new Error(`Only the streamer can open !${n} up to ${a.level}.`);
            (custom || over()).level = a.level;
            break;
          }
          case 'set_cost':
            (custom || over()).cost = int(a.cost, 'cost', 0, 1e7);
            break;
          case 'add_alias':
          case 'remove_alias': {
            customOnly();
            const al = cleanName(a.alias);
            if (!/^\w{1,30}$/.test(al)) throw new Error('Give an alias (letters, numbers, _).');
            if (a.action === 'add_alias') {
              if (db.commands[al] || bot.builtins?.has?.(al)) throw new Error(`!${al} is already a command.`);
              custom.aliases = [...new Set([...(custom.aliases || []), al])];
            } else custom.aliases = (custom.aliases || []).filter((x) => x !== al);
            break;
          }
          case 'rename': {
            customOnly();
            const to = cleanName(a.new_name);
            if (!/^\w{1,30}$/.test(to)) throw new Error('New names are letters, numbers and _.');
            if (db.commands[to] || bot.builtins?.has?.(to)) throw new Error(`!${to} already exists.`);
            db.commands[to] = custom;
            delete db.commands[n];
            save();
            return { renamed: `!${n}`, to: `!${to}` };
          }
          default:
            throw new Error('Unknown action.');
        }
        save();
        return { ok: true, command: `!${n}`, action: a.action };
      },
    },
    {
      name: 'counter',
      level: 'moderator',
      category: 'commands',
      description: 'Read or change a named counter used by commands (like the death counter "deaths"): get it, set it, add to it (negative to subtract) or reset it to 0. Change it only when explicitly asked.',
      input: obj(
        {
          name: str('Counter name, e.g. deaths'),
          action: str('What to do', { enum: ['get', 'set', 'add', 'reset'] }),
          value: num('New value (set) or amount to add (add)'),
        },
        ['name', 'action'],
      ),
      run: ({ name, action, value }) => {
        const n = String(name || '').trim().toLowerCase();
        if (!/^[\w+-]{1,30}$/.test(n)) throw new Error('Counter names are letters, numbers, _, + and -.');
        db.counters ||= {};
        const cur = Number(db.counters[n]) || 0;
        if (action === 'get') return { counter: n, value: cur, exists: n in db.counters };
        const next = action === 'reset' ? 0 : action === 'set' ? int(value, 'value', -1e9, 1e9) : action === 'add' ? cur + int(value, 'value', -1e6, 1e6) : null;
        if (next === null) throw new Error('Unknown action.');
        db.counters[n] = next;
        save();
        return { counter: n, value: next, was: cur };
      },
    },

    // ─── Timers ──────────────────────────────────────────────
    {
      name: 'manage_timer',
      level: 'moderator',
      category: 'timers',
      description:
        'Timed chat messages: list them, add one, edit one, turn one on or off, delete one, or post one right now (fire). Messages can use variables like ${currency}. Change things only when explicitly asked.',
      input: obj(
        {
          action: str('What to do', { enum: ['list', 'add', 'edit', 'enable', 'disable', 'delete', 'fire'] }),
          timer: str('Name or id of the timer (all actions except list/add)'),
          name: str('Name (add, or new name for edit)'),
          messages: strList('Messages it rotates through (add, edit)', { minItems: 1, maxItems: 10 }),
          interval_minutes: num('Minutes between posts, 1-1440 (add, edit)', { minimum: 1, maximum: 1440 }),
          min_lines: num('Chat lines needed since the last post, 0-500 (add, edit)', { minimum: 0, maximum: 500 }),
          online_only: bool('Only post while live (add, edit)'),
          random: bool('Pick messages at random instead of in order (add, edit)'),
          announce: bool('Post as a highlighted announcement (add, edit)'),
        },
        ['action'],
      ),
      run: async (a) => {
        db.timers ||= [];
        const view = (t) => ({ id: t.id, name: t.name, enabled: !!t.enabled, intervalMinutes: t.intervalMinutes, minLines: t.minLines, onlineOnly: t.onlineOnly !== false, messages: (t.messages || []).length, first: short((t.messages || [])[0], 80) });
        if (a.action === 'list') return { timers: db.timers.slice(0, MAX).map(view), total: db.timers.length };
        const apply = (t) => {
          if (a.name != null) t.name = text(a.name, 'Name', 60);
          if (a.messages != null) {
            if (!Array.isArray(a.messages)) throw new Error('messages must be a list.');
            const msgs = a.messages.map((m) => noEval(String(m || '').trim())).filter(Boolean).slice(0, 10);
            if (!msgs.length) throw new Error('A timer needs at least one message.');
            if (msgs.some((m) => m.length > 450)) throw new Error('Each message is at most 450 characters.');
            t.messages = msgs;
          }
          if (a.interval_minutes != null) t.intervalMinutes = int(a.interval_minutes, 'interval_minutes', 1, 1440);
          if (a.min_lines != null) t.minLines = int(a.min_lines, 'min_lines', 0, 500);
          for (const [k, key] of [['online_only', 'onlineOnly'], ['random', 'random'], ['announce', 'announce']]) if (typeof a[k] === 'boolean') t[key] = a[k];
        };
        if (a.action === 'add') {
          if (!a.name) throw new Error('Give the timer a name.');
          if (!a.messages?.length) throw new Error('Give the timer at least one message.');
          const t = { id: Math.random().toString(36).slice(2, 10), name: '', enabled: true, intervalMinutes: 15, minLines: 5, onlineOnly: true, random: false, announce: false, messages: [] };
          apply(t);
          db.timers.push(t);
          save();
          return { added: view(t) };
        }
        const key = String(a.timer || '').trim().toLowerCase();
        if (!key) throw new Error('Which timer? Give its name.');
        const t = db.timers.find((x) => String(x.id).toLowerCase() === key) || db.timers.find((x) => String(x.name || '').toLowerCase() === key) || db.timers.find((x) => String(x.name || '').toLowerCase().includes(key));
        if (!t) throw new Error(`No timer called "${a.timer}". Timers: ${db.timers.map((x) => x.name).slice(0, MAX).join(', ') || 'none'}`);
        if (a.action === 'fire') {
          await run('timer:fire', { id: t.id });
          return { posted: t.name };
        }
        if (a.action === 'delete') {
          db.timers.splice(db.timers.indexOf(t), 1);
          save();
          return { deleted: t.name };
        }
        if (a.action === 'enable' || a.action === 'disable') t.enabled = a.action === 'enable';
        else if (a.action === 'edit') apply(t);
        else throw new Error('Unknown action.');
        save();
        return { timer: view(t) };
      },
    },

    // ─── Shop & redemptions ──────────────────────────────────
    {
      name: 'shop_items',
      level: 'everyone',
      category: 'shop',
      description: 'What viewers can buy with points in the on-stream shop (!redeem <item>) and what each costs.',
      input: obj({}),
      run: () => {
        const S = db.settings.shop;
        return { enabled: !!S.enabled, currency: bot.currency, items: (S.items || []).slice(0, 15).map((i) => ({ name: i.name, cost: i.cost, description: short(i.description, 100) })) };
      },
    },
    {
      name: 'manage_shop',
      level: 'moderator',
      category: 'shop',
      description:
        'Change the points shop: turn it on/off, add an item, edit an item (cost, effect, description, cooldown, name), remove one item, or play an on-stream effect for free right now (trigger_effect, e.g. confetti). Only when explicitly asked.',
      input: obj(
        {
          action: str('What to do', { enum: ['enable', 'disable', 'add_item', 'edit_item', 'remove_item', 'trigger_effect'] }),
          item: str('Item name (add_item, edit_item, remove_item)'),
          cost: num('Price in points (add_item, edit_item)', { minimum: 0, maximum: 10000000 }),
          effect: str('On-stream effect', { enum: EFFECTS }),
          description: str('What the item does (add_item, edit_item)', { maxLength: 150 }),
          cooldown_seconds: num('Cooldown between purchases (add_item, edit_item)', { minimum: 0, maximum: 86400 }),
          new_name: str('New item name (edit_item)'),
          text: str('Text for a tts/spotlight effect (trigger_effect)', { maxLength: 200 }),
        },
        ['action'],
      ),
      run: async (a) => {
        const S = db.settings.shop;
        S.items ||= [];
        const itemName = (v) => {
          const n = String(v || '').trim().toLowerCase();
          if (!/^\S{1,30}$/.test(n)) throw new Error('Item names are one word, up to 30 characters.');
          return n;
        };
        const find = () => {
          const n = itemName(a.item);
          const it = S.items.find((i) => i.name.toLowerCase() === n);
          if (!it) throw new Error(`No shop item "${n}". Items: ${S.items.map((i) => i.name).join(', ') || 'none'}`);
          return it;
        };
        const fill = (it) => {
          if (a.cost != null) it.cost = int(a.cost, 'cost', 0, 1e7);
          if (a.effect != null) {
            if (!EFFECTS.includes(a.effect)) throw new Error(`Effect must be one of: ${EFFECTS.join(', ')}.`);
            it.effect = a.effect;
          }
          if (a.description != null) it.description = short(String(a.description).trim(), 150);
          if (a.cooldown_seconds != null) it.cooldownSeconds = int(a.cooldown_seconds, 'cooldown_seconds', 0, 86400);
        };
        switch (a.action) {
          case 'enable':
          case 'disable':
            S.enabled = a.action === 'enable';
            settingsChanged();
            return { shop: S.enabled ? 'on' : 'off' };
          case 'add_item': {
            const n = itemName(a.item);
            if (S.items.some((i) => i.name.toLowerCase() === n)) throw new Error(`"${n}" is already in the shop; use edit_item.`);
            if (S.items.length >= 30) throw new Error('The shop is full (30 items).');
            if (a.cost == null || !a.effect) throw new Error('A new item needs a cost and an effect.');
            const it = { name: n, cost: 0, effect: 'confetti', description: '' };
            fill(it);
            S.items.push(it);
            settingsChanged();
            return { added: it };
          }
          case 'edit_item': {
            const it = find();
            if (a.new_name) {
              const to = itemName(a.new_name);
              if (to !== it.name.toLowerCase() && S.items.some((i) => i.name.toLowerCase() === to)) throw new Error(`"${to}" already exists.`);
              it.name = to;
            }
            fill(it);
            settingsChanged();
            return { item: it };
          }
          case 'remove_item': {
            const it = find();
            S.items.splice(S.items.indexOf(it), 1);
            settingsChanged();
            return { removed: it.name };
          }
          case 'trigger_effect': {
            if (!EFFECTS.includes(a.effect)) throw new Error(`Effect must be one of: ${EFFECTS.join(', ')}.`);
            if (bot.cooldown?.('ai:effect', 5) > 0) throw new Error('One effect every 5 seconds.');
            await run('effect:test', { effect: a.effect, text: a.text ? short(a.text, 200) : undefined });
            return { played: a.effect };
          }
          default:
            throw new Error('Unknown action.');
        }
      },
    },
    {
      name: 'manage_redemptions',
      level: 'moderator',
      category: 'shop',
      description:
        "What the bot does when a viewer redeems a Twitch channel-points reward: list them, add one, edit one, or remove one. Each links a reward title to a chat reply, an on-stream effect, bonus points and/or a custom command. Change things only when explicitly asked.",
      input: obj(
        {
          action: str('What to do', { enum: ['list', 'add', 'edit', 'remove'] }),
          reward: str('Exact Twitch reward title'),
          response: str('Chat reply; can use ${user} and ${input} (empty to clear)', { maxLength: 450 }),
          effect: str('On-stream effect, or "" for none', { enum: [...EFFECTS, ''] }),
          command: str('Custom command to run, or "" for none'),
          points: num('Bonus points given to the viewer', { minimum: 0, maximum: 100000 }),
        },
        ['action'],
      ),
      run: (a, ctx) => {
        db.settings.redemptions ||= [];
        const R = db.settings.redemptions;
        const view = (r) => ({ reward: r.reward, response: short(r.response, 120), effect: r.effect || null, command: r.command || null, points: r.points || 0 });
        if (a.action === 'list') return { redemptions: R.slice(0, 15).map(view), total: R.length };
        const title = text(a.reward, 'Reward title', 100);
        const existing = R.find((r) => String(r.reward || '').toLowerCase() === title.toLowerCase());
        const fill = (r) => {
          if (a.response != null) r.response = noEval(String(a.response).trim().slice(0, 450));
          if (a.effect != null) {
            if (a.effect && !EFFECTS.includes(a.effect)) throw new Error(`Effect must be one of: ${EFFECTS.join(', ')}.`);
            r.effect = a.effect;
          }
          if (a.command != null) {
            const c = cleanName(a.command);
            // Redemptions run commands with streamer rights, so the AI may only link custom commands
            // (built-ins only when the streamer asks).
            if (c && !Object.hasOwn(db.commands || {}, c) && !(isBroadcaster(ctx) && bot.builtins?.has?.(c))) throw new Error(`!${c} isn't a custom command.`);
            r.command = c;
          }
          if (a.points != null) r.points = int(a.points, 'points', 0, 100000);
        };
        if (a.action === 'add') {
          if (existing) throw new Error(`"${title}" already has a redemption; use edit.`);
          if (R.length >= 50) throw new Error('Too many redemptions (50).');
          const r = { reward: title, response: '', effect: '', command: '' };
          fill(r);
          if (!r.response && !r.effect && !r.command && !r.points) throw new Error('Give it a response, effect, command or points.');
          R.push(r);
          settingsChanged();
          return { added: view(r) };
        }
        if (!existing) throw new Error(`No redemption for "${title}". Rewards: ${R.map((r) => r.reward).slice(0, MAX).join(', ') || 'none'}`);
        if (a.action === 'edit') {
          fill(existing);
          settingsChanged();
          return { redemption: view(existing) };
        }
        if (a.action === 'remove') {
          R.splice(R.indexOf(existing), 1);
          settingsChanged();
          return { removed: existing.reward };
        }
        throw new Error('Unknown action.');
      },
    },

    // ─── Achievements ────────────────────────────────────────
    {
      name: 'achievements_info',
      level: 'everyone',
      category: 'achievements',
      description: "The viewer achievements: with a username, which ones that viewer has unlocked (newest first); without, the full list and how to get each.",
      input: obj({ username: str('Viewer username (optional)') }),
      run: ({ username } = {}) => {
        if (!username) return { enabled: db.settings.achievements?.enabled !== false, rewardPoints: db.settings.achievements?.rewardPoints || 0, achievements: ACHIEVEMENTS.map((x) => `${x.icon} ${x.name}: ${x.desc}`) };
        const u = needUser(username);
        const got = Object.entries(u.achievements || {})
          .map(([id, t]) => [ACHIEVEMENTS.find((x) => x.id === id), t])
          .filter(([x]) => x)
          .sort((p, q) => q[1] - p[1]);
        return { user: u.display, unlocked: got.length, total: ACHIEVEMENTS.length, latest: got.slice(0, MAX).map(([x, t]) => ({ name: `${x.icon} ${x.name}`, when: when(t)?.slice(0, 10) })) };
      },
    },
    {
      name: 'manage_achievements',
      level: 'moderator',
      category: 'achievements',
      description: 'Change achievement settings (on/off, announce in chat, bonus points per unlock) or grant one achievement to a viewer. Only when explicitly asked.',
      input: obj(
        {
          action: str('What to do', { enum: ['settings', 'grant'] }),
          enabled: bool('Achievements on/off (settings)'),
          announce: bool('Announce unlocks in chat (settings)'),
          reward_points: num('Points given per unlock (settings)', { minimum: 0, maximum: 1000000 }),
          username: str('Viewer (grant)'),
          achievement: str('Achievement name or id (grant)'),
        },
        ['action'],
      ),
      run: (a) => {
        const C = db.settings.achievements;
        if (a.action === 'settings') {
          const changes = {};
          if (typeof a.enabled === 'boolean') changes.enabled = a.enabled;
          if (typeof a.announce === 'boolean') changes.announce = a.announce;
          if (a.reward_points != null) changes.rewardPoints = a.reward_points;
          patchScalars(C, changes, { limits: { rewardPoints: [0, 1e6] } });
          settingsChanged();
          return { settings: scalars(C) };
        }
        if (a.action === 'grant') {
          if (C.enabled === false) throw new Error('Achievements are turned off.');
          const u = needUser(a.username);
          const k = String(a.achievement || '').trim().toLowerCase();
          const x = ACHIEVEMENTS.find((y) => y.id === k || y.name.toLowerCase() === k) || ACHIEVEMENTS.find((y) => y.name.toLowerCase().includes(k) && k.length > 2);
          if (!x) throw new Error(`No achievement "${a.achievement}".`);
          if (u.achievements?.[x.id]) return { user: u.display, achievement: x.name, alreadyHad: true };
          bot.emit?.('achievement:unlock', u.login, x.id);
          return { user: u.display, achievement: `${x.icon} ${x.name}`, granted: !!u.achievements?.[x.id] };
        }
        throw new Error('Unknown action.');
      },
    },

    // ─── Casino ──────────────────────────────────────────────
    {
      name: 'casino_info',
      level: 'everyone',
      category: 'casino',
      description: 'The web points casino: whether it is on, the link viewers use, and the most played games.',
      input: obj({}),
      run: async () => {
        const s = await run('casino:status');
        let games = [];
        try {
          const st = await run('casino:stats');
          games = (st?.games || [])
            .filter((g) => g.plays)
            .sort((x, y) => y.plays - x.plays)
            .slice(0, 5)
            .map((g) => ({ game: g.name, plays: g.plays, players: g.players }));
        } catch {}
        return { enabled: !!s?.enabled, link: s?.enabled ? s.link : null, topGames: games, minBet: db.settings.casino?.minBet, currency: bot.currency };
      },
    },
    {
      name: 'casino_settings',
      level: 'moderator',
      category: 'casino',
      description: 'Change the web casino: turn it on/off, its title, return percent (80-100), min/max bet, when wins are shown/announced, and switch single games on or off. Only when explicitly asked.',
      input: obj({
        enabled: bool('Casino on/off'),
        title: str('Casino page title', { maxLength: 60 }),
        return_percent: num('Average return to players, 80-100', { minimum: 80, maximum: 100 }),
        min_bet: num('Minimum bet', { minimum: 1, maximum: 10000000 }),
        max_bet: num('Maximum bet (0 = no limit)', { minimum: 0, maximum: 1000000000 }),
        feed_from: num('Show wins of at least this multiplier in the feed', { minimum: 0, maximum: 1000000 }),
        announce_from: num('Announce wins of at least this multiplier in chat', { minimum: 0, maximum: 1000000 }),
        games: { type: 'object', description: 'Games to switch on (true) or off (false), e.g. {"crash": false}', additionalProperties: { type: 'boolean' } },
      }),
      run: (a) => {
        const C = db.settings.casino;
        const changes = {};
        for (const [k, key] of [['enabled', 'enabled'], ['title', 'title'], ['return_percent', 'returnPercent'], ['min_bet', 'minBet'], ['max_bet', 'maxBet'], ['feed_from', 'feedFrom'], ['announce_from', 'announceFrom']])
          if (a[k] != null) changes[key] = a[k];
        const g = a.games && typeof a.games === 'object' ? Object.entries(a.games) : [];
        for (const [id, on] of g) {
          if (!(id in (C.games || {}))) throw new Error(`No casino game "${id}". Games: ${Object.keys(C.games || {}).join(', ')}`);
          if (typeof on !== 'boolean') throw new Error(`games.${id} must be true or false.`);
        }
        if (!Object.keys(changes).length && !g.length) throw new Error('Nothing to change.');
        if (Object.keys(changes).length) patchScalars(C, changes, { limits: { returnPercent: [80, 100], minBet: [1, 1e7] }, maxText: 60 });
        for (const [id, on] of g) C.games[id] = on;
        settingsChanged();
        return { settings: scalars(C), gamesOff: Object.entries(C.games || {}).filter(([, on]) => !on).map(([id]) => id) };
      },
    },

    // ─── Spin wheel ──────────────────────────────────────────
    {
      name: 'spin_wheel',
      level: 'moderator',
      category: 'wheel',
      description: 'Spin the gift-sub spin wheel on stream now (a test spin: shown on the wheel overlay, not posted in chat) and return what it landed on. Only when explicitly asked.',
      input: obj({ spins: num('How many spins, 1-20 (default 1)', { minimum: 1, maximum: 20 }) }),
      run: async ({ spins } = {}) => {
        if (bot.cooldown?.('ai:wheel', 10) > 0) throw new Error('The wheel was just spun; wait a few seconds.');
        const r = await run('wheel:test', { spins: spins == null ? 1 : int(spins, 'spins', 1, 20) });
        if (r?.error) throw new Error(r.error);
        return { spins: r?.spins, results: (r?.results || []).slice(0, 20) };
      },
    },
    {
      name: 'manage_wheel',
      level: 'moderator',
      category: 'wheel',
      description:
        'The gift-sub spin wheel (one spin per N subs gifted at once): list its slices and settings, add/edit/remove a slice (text, chance weight 1-10, colour), or change settings (on/off, subs per spin, max spins, spin time, sound, volume, post results in chat). Change things only when explicitly asked.',
      input: obj(
        {
          action: str('What to do', { enum: ['list', 'add_item', 'edit_item', 'remove_item', 'settings'] }),
          item: str('Slice text to edit/remove'),
          text: str('Slice text (add_item) or new text (edit_item)', { maxLength: 80 }),
          weight: num('Chance weight 1-10 (add_item, edit_item)', { minimum: 1, maximum: 10 }),
          color: str('Colour as #rrggbb (add_item, edit_item)'),
          enabled: bool('Wheel on/off (settings)'),
          subs_per_spin: num('Subs gifted at once per spin (settings)', { minimum: 1, maximum: 500 }),
          max_spins: num('Max spins per gift bomb (settings)', { minimum: 1, maximum: 100 }),
          spin_seconds: num('Seconds per spin (settings)', { minimum: 2, maximum: 15 }),
          sound: bool('Spin sound on/off (settings)'),
          volume: num('Sound volume 0-100 (settings)', { minimum: 0, maximum: 100 }),
          chat: bool('Post results in chat (settings)'),
        },
        ['action'],
      ),
      run: async (a) => {
        const cur = (await run('wheel:get'))?.settings;
        if (!cur) throw new Error('The spin wheel is not available.');
        const items = (cur.items || []).map((i) => ({ ...i }));
        const view = (s) => ({ enabled: s.enabled, perSpin: s.perSpin, maxSpins: s.maxSpins, spinSeconds: s.spinSeconds, sound: s.sound, volume: s.volume, chat: s.chat, items: (s.items || []).slice(0, 40).map((i) => ({ text: i.text, weight: i.weight })) });
        if (a.action === 'list') return view(cur);
        const color = (c) => {
          if (c == null) return undefined;
          if (!/^#[0-9a-f]{6}$/i.test(c)) throw new Error('Colour must look like #ff5a5f.');
          return c.toLowerCase();
        };
        const find = () => {
          const k = String(a.item || '').trim().toLowerCase();
          const it = items.find((i) => i.text.toLowerCase() === k) || (k.length > 2 && items.find((i) => i.text.toLowerCase().includes(k)));
          if (!it) throw new Error(`No wheel slice "${a.item}". Slices: ${items.map((i) => i.text).slice(0, MAX).join(', ')}`);
          return it;
        };
        let patch;
        if (a.action === 'add_item') {
          if (items.length >= 40) throw new Error('The wheel is full (40 slices).');
          items.push({ text: text(a.text, 'Slice text', 80), weight: a.weight == null ? 1 : int(a.weight, 'weight', 1, 10), ...(a.color ? { color: color(a.color) } : {}) });
          patch = { items };
        } else if (a.action === 'edit_item') {
          const it = find();
          if (a.text != null) it.text = text(a.text, 'Slice text', 80);
          if (a.weight != null) it.weight = int(a.weight, 'weight', 1, 10);
          if (a.color != null) it.color = color(a.color);
          patch = { items };
        } else if (a.action === 'remove_item') {
          const it = find();
          if (items.filter((i) => i.text.trim()).length <= 2) throw new Error('The wheel needs at least 2 slices.');
          items.splice(items.indexOf(it), 1);
          patch = { items };
        } else if (a.action === 'settings') {
          patch = {};
          for (const [k, key] of [['enabled', 'enabled'], ['subs_per_spin', 'perSpin'], ['max_spins', 'maxSpins'], ['spin_seconds', 'spinSeconds'], ['sound', 'sound'], ['volume', 'volume'], ['chat', 'chat']])
            if (a[k] != null) patch[key] = a[k];
          if (!Object.keys(patch).length) throw new Error('Nothing to change.');
        } else throw new Error('Unknown action.');
        const out = await run('wheel:save', patch);
        return view(out?.settings || cur);
      },
    },

    // ─── Games ───────────────────────────────────────────────
    {
      name: 'games_status',
      level: 'everyone',
      category: 'games',
      description: 'What is running in chat right now: the poll, bets/prediction, giveaway, raid boss, jackpot round, and whether a secret word is set (never reveal the word).',
      input: obj({}),
      run: () => {
        const poll = bot.pollState?.();
        const bets = bot.betState?.();
        const raffle = bot.raffleState?.();
        const boss = bot.bossState?.();
        const jp = bot.jackpotState?.();
        const r = raffle?.raffle;
        return {
          poll: poll ? { question: poll.question, open: poll.open, votes: poll.total, options: (poll.options || []).slice(0, 6).map((o) => ({ text: o.text, votes: o.votes })) } : null,
          bets: bets ? { question: bets.question, open: bets.open, options: (bets.options || []).slice(0, 6).map((o) => ({ text: o.text, pool: o.pool, bettors: o.bettors })) } : null,
          giveaway: r ? { title: r.title, keyword: r.keyword, open: r.open, entrants: (r.entries || []).length, tickets: r.totalTickets, ticketCost: r.ticketCost } : null,
          lastGiveawayWinner: raffle?.lastWinner?.display || raffle?.lastWinner?.user || (typeof raffle?.lastWinner === 'string' ? raffle.lastWinner : null),
          raidBoss: boss ? { name: boss.name, hp: boss.hp, maxHp: boss.maxHp, attackers: boss.attackers, top: boss.top } : null,
          jackpot: jp && jp.phase ? { phase: jp.phase, pot: jp.pot, players: (jp.players || []).length } : null,
          secretWordSet: !!db.settings.games?.secretWord?.word,
        };
      },
    },
    {
      name: 'game_control',
      level: 'moderator',
      category: 'games',
      description:
        'Control running chat games: make the raid boss flee, cancel the open jackpot round (refunds everyone), or set/clear the secret word (the first viewer to say it wins the reward). Never repeat the secret word in chat. Only when explicitly asked.',
      input: obj(
        {
          action: str('What to do', { enum: ['boss_flee', 'jackpot_cancel', 'set_secret_word', 'clear_secret_word'] }),
          word: str('The secret word (set_secret_word)'),
          reward: num('Points for finding it (set_secret_word, optional)', { minimum: 1, maximum: 1000000 }),
        },
        ['action'],
      ),
      run: async ({ action, word, reward }) => {
        if (action === 'boss_flee') {
          if (!bot.bossState?.()) throw new Error('There is no raid boss right now.');
          await run('boss:flee');
          return { ok: true };
        }
        if (action === 'jackpot_cancel') {
          const ok = await run('jackpot:cancel');
          if (!ok) throw new Error('No jackpot round is open.');
          return { ok: true, refunded: true };
        }
        if (action === 'set_secret_word') {
          const w = text(word, 'Secret word', 40);
          await run('secretword:set', { word: w, reward: reward == null ? undefined : int(reward, 'reward', 1, 1e6) });
          return { ok: true, reward: db.settings.games?.secretWord?.reward };
        }
        if (action === 'clear_secret_word') {
          await run('secretword:set', { word: '' });
          return { ok: true };
        }
        throw new Error('Unknown action.');
      },
    },
    {
      name: 'game_settings',
      level: 'moderator',
      category: 'games',
      description:
        'See or change the settings of one chat game (gamble, slots, duel, heist, roulette, fishing, jackpot, plinko, checkin, boss = raid boss, trivia): e.g. {"enabled": false} or {"minBet": 50, "cooldownSeconds": 60}. Without changes it returns the current settings and their names. Change only when explicitly asked.',
      input: obj({ game: str('Which game', { enum: GAMES }), changes: changesOf('Setting name → new value. Omit to just read the settings.') }, ['game']),
      run: ({ game, changes }) => {
        if (!GAMES.includes(game)) throw new Error(`Game must be one of: ${GAMES.join(', ')}.`);
        const G = db.settings.games?.[game];
        if (!G) throw new Error(`No settings for ${game}.`);
        if (!changes || !Object.keys(changes).length) return { game, settings: scalars(G) };
        const changed = patchScalars(G, changes, {
          limits: { returnPercent: [80, 100], loseUpTo: [1, 100], jackpotFrom: [1, 100], chambers: [2, 12], rows: [8, 16], doubleMultiplier: [0, 1000], tripleMultiplier: [0, 1000], jackpotMultiplier: [0, 10000] },
          enums: { risk: ['low', 'medium', 'high'], rows: ['8', '9', '10', '11', '12', '13', '14', '15', '16'], difficulty: ['mix', 'easy', 'medium', 'hard'], jackpotSymbol: G.symbols || [] },
          maxText: 100,
        });
        settingsChanged();
        return { game, changed };
      },
    },

    // ─── Alerts & events ─────────────────────────────────────
    {
      name: 'alerts',
      level: 'moderator',
      category: 'alerts',
      description:
        'Stream alerts: list the most recent ones (follows, subs, cheers, raids…), play a test alert of a type on the overlay, or replay a recent alert on the overlay (no chat message, no points). Only test/replay when explicitly asked.',
      input: obj(
        {
          action: str('What to do', { enum: ['recent', 'test', 'replay'] }),
          type: str('Alert type (test)', { enum: ALERT_TYPES }),
          number: num('Which recent alert to replay, 1 = newest (replay)', { minimum: 1, maximum: 100 }),
        },
        ['action'],
      ),
      run: async ({ action, type, number: n }) => {
        const list = (await run('alerts:recent')) || [];
        const view = (x, i) => ({ number: i + 1, type: x.type, user: x.user, amount: x.amount ?? null, test: !!x.test, when: ago(x.t) });
        if (action === 'recent') return { alerts: list.slice(0, MAX).map(view), total: list.length };
        if (bot.cooldown?.('ai:alert', 5) > 0) throw new Error('One alert every 5 seconds.');
        if (action === 'test') {
          if (!ALERT_TYPES.includes(type)) throw new Error(`Type must be one of: ${ALERT_TYPES.join(', ')}.`);
          await run('alert:test', { type });
          return { tested: type };
        }
        if (action === 'replay') {
          const i = n == null ? 0 : int(n, 'number', 1, 100) - 1;
          const x = list[i];
          if (!x) throw new Error('There is no such recent alert.');
          bot.overlay?.('alert', { ...x, t: Date.now(), replay: true });
          return { replayed: view(x, i) };
        }
        throw new Error('Unknown action.');
      },
    },
    {
      name: 'alert_settings',
      level: 'moderator',
      category: 'alerts',
      description:
        'See or change how the bot reacts to an event in chat (follow, sub, resub, giftsub, giftbomb, cheer, raid, firstTimeChatter, returningViewer, firstOfStream, adBreak, streamOnline), e.g. {"enabled": true, "message": "Thanks ${user}!"}, or the alert overlay (event "overlay": alertDurationSeconds, alertSound, ttsAlertMessages…). Without changes it returns the current settings. Change only when explicitly asked.',
      input: obj({ event: str('Which event', { enum: [...EVENT_KEYS, 'overlay'] }), changes: changesOf('Setting name → new value. Omit to just read.') }, ['event']),
      run: ({ event, changes }) => {
        const target = event === 'overlay' ? db.settings.overlay : EVENT_KEYS.includes(event) ? db.settings.events?.[event] : null;
        if (!target) throw new Error(`Event must be one of: ${[...EVENT_KEYS, 'overlay'].join(', ')}.`);
        if (!changes || !Object.keys(changes).length) return { event, settings: scalars(target) };
        const changed = patchScalars(target, changes, { limits: { alertDurationSeconds: [1, 60], ttsRate: [0.5, 2], days: [1, 3650] } });
        settingsChanged();
        return { event, changed };
      },
    },

    // ─── Hype & clips ────────────────────────────────────────
    {
      name: 'stream_marker',
      level: 'moderator',
      category: 'hype',
      description: 'Save a marker at this moment of the stream (with an optional note) so the streamer can find it in the VOD later. Use when someone asks to mark or bookmark a moment.',
      input: obj({ note: str('What happened', { maxLength: 200 }) }),
      run: ({ note } = {}, ctx) => {
        const now = Date.now();
        const started = bot.state?.stream?.startedAt ? new Date(bot.state.stream.startedAt).getTime() : now;
        db.hypeMoments ||= [];
        db.hypeMoments.unshift({ t: now, offset: fmtDuration(now - started, 3), offsetSeconds: Math.floor((now - started) / 1000), manual: true, note: short(String(note || '').trim(), 200), by: ctx?.user?.display || 'AI', top: [], sample: [] });
        db.hypeMoments.length = Math.min(db.hypeMoments.length, 300);
        save();
        return { marker: db.hypeMoments[0].offset, live: !!bot.state?.live };
      },
    },
    {
      name: 'hype_settings',
      level: 'moderator',
      category: 'hype',
      description:
        'See or change the hype detector (section "hype": enabled, threshold, minMessagesPerMinute, cooldownMinutes, autoClip, announce, announceMessage) or the !clip settings (section "clips": cooldownSeconds, message). Without changes it returns the current settings. Change only when explicitly asked.',
      input: obj({ section: str('Which settings', { enum: ['hype', 'clips'] }), changes: changesOf('Setting name → new value. Omit to just read.') }, ['section']),
      run: ({ section, changes }) => {
        const target = section === 'hype' ? db.settings.hype : section === 'clips' ? db.settings.clips : null;
        if (!target) throw new Error('Section must be hype or clips.');
        const skip = /discord/i;
        if (!changes || !Object.keys(changes).length) return { section, settings: scalars(target, skip) };
        const changed = patchScalars(target, changes, { skip, limits: { threshold: [1.1, 20], cooldownMinutes: [0, 240], cooldownSeconds: [0, 3600] } });
        settingsChanged();
        return { section, changed };
      },
    },

    // ─── Points / loyalty ────────────────────────────────────
    {
      name: 'loyalty_settings',
      level: 'moderator',
      category: 'points',
      description:
        'See or change the loyalty points settings: currencyName, pointsPerInterval, intervalMinutes, activeChatterBonus, subscriberMultiplier, offlinePoints, followBonus, subBonus, giftSubBonus, cheerBonusPer100Bits, raidBonus, startingPoints, enabled. Without changes it returns them. Change only when explicitly asked.',
      input: obj({ changes: changesOf('Setting name → new value. Omit to just read.') }),
      run: ({ changes } = {}) => {
        const L = db.settings.loyalty;
        if (!changes || !Object.keys(changes).length) return { settings: scalars(L) };
        const changed = patchScalars(L, changes, { limits: { intervalMinutes: [1, 120], subscriberMultiplier: [1, 100] }, maxText: 30 });
        settingsChanged();
        return { changed };
      },
    },

    // ─── Stats ───────────────────────────────────────────────
    {
      name: 'stats_lookup',
      level: 'everyone',
      category: 'stats',
      description:
        'Channel stats: "session" (this stream so far: duration, peak/avg viewers, messages, follows, subs, bits), "recent_streams", "top_chatters" (this stream and all time), "points_leaderboard", "watch_leaderboard", "sub_count", "gambling_pnl" (who is up/down from gambling), "hype_moments" or "clips".',
      input: obj(
        {
          what: str('Which stats', { enum: ['session', 'recent_streams', 'top_chatters', 'points_leaderboard', 'watch_leaderboard', 'sub_count', 'gambling_pnl', 'hype_moments', 'clips'] }),
          limit: num('How many entries, 1-10 (default 5)', { minimum: 1, maximum: 10 }),
        },
        ['what'],
      ),
      run: async ({ what, limit }) => {
        const n = limit == null ? 5 : int(limit, 'limit', 1, MAX);
        const streamView = (s) => ({ date: when(s.start)?.slice(0, 10), title: short(s.title, 80), duration: fmtDuration(s.duration || 0, 2), peakViewers: s.peakViewers, avgViewers: s.avgViewers, messages: s.messages, chatters: s.uniqueChatters, follows: s.follows, subs: (s.subs || 0) + (s.gifts || 0), bits: s.bits });
        switch (what) {
          case 'session': {
            const s = bot.sessionSummary?.();
            if (!s) {
              const last = (db.streams || [])[0];
              return { live: !!bot.state?.live, session: null, lastStream: last ? streamView(last) : null };
            }
            return { live: !!bot.state?.live, session: { ...streamView(s), raids: (s.raids || []).length, hypeMoments: s.hypeMoments, games: (s.games || []).slice(0, 5) } };
          }
          case 'recent_streams':
            return { streams: (db.streams || []).slice(0, n).map(streamView), total: (db.streams || []).length };
          case 'top_chatters': {
            const s = bot.sessionSummary?.();
            const all = viewers()
              .sort((x, y) => (y.messages || 0) - (x.messages || 0))
              .slice(0, n)
              .map((u) => ({ user: u.display, messages: u.messages || 0 }));
            return { thisStream: s ? (s.topChatters || []).slice(0, n).map((t) => ({ user: t.user, messages: t.n })) : null, allTime: all };
          }
          case 'points_leaderboard':
            return { currency: bot.currency, top: viewers().sort((x, y) => (y.points || 0) - (x.points || 0)).slice(0, n).map((u, i) => ({ rank: i + 1, user: u.display, points: u.points || 0 })) };
          case 'watch_leaderboard':
            return { top: viewers().sort((x, y) => (y.watchMinutes || 0) - (x.watchMinutes || 0)).slice(0, n).map((u, i) => ({ rank: i + 1, user: u.display, hours: hours(u) })) };
          case 'sub_count': {
            const s = await run('subs:state');
            return { total: s?.total ?? null, today: s?.today ?? 0, checked: ago(s?.checkedAt) };
          }
          case 'gambling_pnl': {
            const r = await run('pnl:report');
            const p = (x) => ({ user: x.user, net: x.net, plays: x.plays });
            return { currency: bot.currency, players: r?.players || 0, plays: r?.plays || 0, net: r?.net || 0, mostUp: (r?.winners || []).slice(0, n).map(p), mostDown: (r?.losers || []).slice(0, n).map(p), games: (r?.games || []).filter((g) => g.plays).slice(0, MAX).map((g) => ({ game: g.label, plays: g.plays, net: g.net })) };
          }
          case 'hype_moments':
            return { moments: (db.hypeMoments || []).slice(0, n).map((m) => ({ when: when(m.t), offset: m.offset, marker: !!m.manual, note: m.note ? short(m.note, 100) : undefined, score: m.score, top: (m.top || []).slice(0, 5), clip: m.clip || null })) };
          case 'clips':
            return { clips: (db.clips || []).slice(0, n).map((c) => ({ url: c.url, by: c.by, when: when(c.t), title: short(c.title, 80) })) };
          default:
            throw new Error('Unknown stats.');
        }
      },
    },
    {
      name: 'viewer_profile',
      level: 'everyone',
      category: 'stats',
      description: "A viewer's profile (defaults to the person asking): points, watch hours, messages, rank, achievements, check-in streak, fish caught, gambling profit/loss, first and last seen.",
      input: obj({ username: str('Viewer username') }),
      run: ({ username } = {}, ctx) => {
        const u = needUser(username || ctx?.user?.login);
        const r = bot.rankOf?.(u);
        const p = viewerPnl(u);
        return {
          user: u.display,
          points: u.points || 0,
          currency: bot.currency,
          hoursWatched: hours(u),
          messages: u.messages || 0,
          rank: r ? r.name : null,
          nextRank: r?.next ? `${r.next.name} in ${Math.max(0, r.next.hours - r.hours).toFixed(1)}h` : null,
          achievements: `${Object.keys(u.achievements || {}).filter((id) => ACHIEVEMENTS.some((x) => x.id === id)).length}/${ACHIEVEMENTS.length}`,
          checkinStreak: u.checkin?.streak ?? null,
          fishCaught: u.fish?.catches ?? 0,
          gamblingNet: p.plays ? p.net : null,
          subscriber: !!u.isSub,
          firstSeen: when(u.firstSeen)?.slice(0, 10),
          lastSeen: ago(u.lastSeen),
        };
      },
    },
    {
      name: 'sub_counter',
      level: 'moderator',
      category: 'stats',
      description: "The sub counter overlay: re-check the total from Twitch now, or correct today's sub count. Only when explicitly asked.",
      input: obj({ action: str('What to do', { enum: ['refresh', 'set_today'] }), value: num("Today's sub count (set_today)", { minimum: 0, maximum: 100000 }) }, ['action']),
      run: async ({ action, value }) => {
        const s = action === 'refresh' ? await run('subs:refresh') : action === 'set_today' ? await run('subs:setToday', { value: int(value, 'value', 0, 100000) }) : null;
        if (!s) throw new Error('Unknown action.');
        return { total: s.total ?? null, today: s.today ?? 0 };
      },
    },

    // ─── Subathon ────────────────────────────────────────────
    {
      name: 'subathon_add_event',
      level: 'moderator',
      category: 'subathon',
      description:
        'Count a sub, gifted sub, bits or a donation the subathon missed (e.g. a cash or off-platform donation). It counts toward the totals and goals, adds time if events add time, and may play matching subathon media. Only when explicitly asked.',
      input: obj(
        {
          type: str('What to count', { enum: ['sub', 'gift', 'bits', 'donation'] }),
          user: str('Who it was from'),
          amount: num('Bits, or donation amount in the subathon currency (ignored for subs)', { minimum: 0.01, maximum: 1000000 }),
          tier: str('Sub tier (sub, gift)', { enum: ['prime', 'tier1', 'tier2', 'tier3'] }),
          message: str('Their message, if any', { maxLength: 300 }),
        },
        ['type', 'user'],
      ),
      run: async ({ type, user, amount, tier, message }) => {
        if (!['sub', 'gift', 'bits', 'donation'].includes(type)) throw new Error('Type must be sub, gift, bits or donation.');
        const ev = { type, user: text(user, 'User', 40), tier: ['prime', 'tier1', 'tier2', 'tier3'].includes(tier) ? tier : 'tier1', message: short(String(message || ''), 300), months: 1, amount: 1 };
        if (type === 'bits') ev.amount = int(amount, 'amount', 1, 1e6);
        if (type === 'donation') ev.amount = Math.round(number(amount, 'amount', 0.01, 1e6) * 100) / 100;
        if (type === 'gift') ev.recipient = '';
        const r = await run('subathon:event', ev);
        return { counted: type, amount: ev.amount, addedSeconds: r?.added ?? null, media: (r?.media || []).slice(0, 5) };
      },
    },

    // ─── Viewer queue ────────────────────────────────────────
    {
      name: 'queue_remove_viewer',
      level: 'moderator',
      category: 'queue',
      description: 'Remove one viewer from the play-with-viewers queue or the current party. Only when explicitly asked.',
      input: obj({ username: str('Viewer to remove') }, ['username']),
      run: async ({ username }) => {
        const want = normLogin(username);
        if (!want) throw new Error('Who should be removed?');
        const s = await run('queueup:state');
        const all = [...(s?.party || []).map((e) => ({ ...e, list: 'party' })), ...(s?.queue || []).map((e) => ({ ...e, list: 'queue' }))];
        const e = all.find((x) => normLogin(x.login) === want || normLogin(x.display) === want);
        if (!e) throw new Error(`${want} is not in the queue.`);
        await run('queueup:remove', { id: e.id });
        return { removed: e.display, from: e.list };
      },
    },

    // ─── Fortnite chests ─────────────────────────────────────
    {
      name: 'fortnite_chests',
      level: 'everyone',
      category: 'chests',
      description: "Post the streamer's Fortnite chest count in chat (this match, total, average and best), like !chests. Use when someone asks how many chests were opened.",
      input: obj({}),
      run: async (_a, ctx) => {
        const def = bot.builtins?.get?.('chests');
        if (!def) throw new Error('The Fortnite chest tracker is not available.');
        if (bot.state && !bot.state.ircConnected) throw new Error('The chat bot is not connected to chat right now.');
        if (bot.cooldown?.('ai:chests', 15) > 0) throw new Error('The chest count was just posted.');
        const u = ctx?.user || {};
        const fake = { id: '', text: `${bot.prefix || '!'}chests`, args: [], emotes: [], user: { login: u.login || 'ai', display: u.display || 'AI', level: u.level || 'everyone', badges: u.badges || {} } };
        const ok = await def.handler(fake, []);
        if (ok === false) throw new Error('Chest tracking is turned off in Steez.');
        return { posted: true };
      },
    },

    // ─── Moderation & viewer lists ───────────────────────────
    {
      name: 'moderation_filters',
      level: 'moderator',
      category: 'moderation',
      description:
        'Chat filters: see or change one filter (links, caps, symbols, emotes, length, repetition, zalgo, bannedWords, spamBots; e.g. {"enabled": false} or {"timeoutSeconds": 30}), add/remove a banned word, or allow/disallow a link domain. Never post banned words in chat. Only change things when explicitly asked.',
      input: obj(
        {
          action: str('What to do', { enum: ['settings', 'add_banned_word', 'remove_banned_word', 'allow_link', 'disallow_link'] }),
          filter: str('Which filter (settings; omit for the general moderation settings)', { enum: FILTERS }),
          changes: changesOf('Setting name → new value (settings). Omit to just read.'),
          word: str('Word or phrase (add/remove_banned_word)', { maxLength: 60 }),
          domain: str('Domain like youtube.com (allow_link, disallow_link)', { maxLength: 100 }),
        },
        ['action'],
      ),
      run: ({ action, filter, changes, word, domain }) => {
        const M = db.settings.moderation;
        if (action === 'settings') {
          if (filter && !FILTERS.includes(filter)) throw new Error(`Filter must be one of: ${FILTERS.join(', ')}.`);
          const target = filter ? M[filter] : M;
          if (!target) throw new Error('Unknown filter.');
          if (!changes || !Object.keys(changes).length) return { filter: filter || 'general', settings: scalars(target) };
          const changed = patchScalars(target, changes, { limits: { timeoutSeconds: [1, 1209600], maxPercent: [1, 100] }, enums: { exemptLevel: LEVEL_NAMES } });
          settingsChanged();
          return { filter: filter || 'general', changed };
        }
        if (action === 'add_banned_word' || action === 'remove_banned_word') {
          const w = text(word, 'Word', 60).toLowerCase();
          const B = M.bannedWords;
          B.words ||= [];
          const had = B.words.map((x) => String(x).toLowerCase()).includes(w);
          if (action === 'add_banned_word') {
            if (had) return { ok: true, alreadyBanned: true };
            if (B.words.length >= 1000) throw new Error('The banned word list is full.');
            B.words.push(w);
          } else {
            if (!had) throw new Error('That word is not on the list.');
            B.words = B.words.filter((x) => String(x).toLowerCase() !== w);
          }
          settingsChanged();
          return { ok: true, bannedWords: B.words.length };
        }
        if (action === 'allow_link' || action === 'disallow_link') {
          const d = text(domain, 'Domain', 100).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
          if (!/^[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/.test(d)) throw new Error('Give a domain like youtube.com.');
          const L = M.links;
          L.whitelist ||= [];
          if (action === 'allow_link') {
            if (!L.whitelist.includes(d)) L.whitelist.push(d);
          } else {
            if (!L.whitelist.includes(d)) throw new Error(`${d} is not on the allowed list.`);
            L.whitelist = L.whitelist.filter((x) => x !== d);
          }
          settingsChanged();
          return { ok: true, allowedLinks: L.whitelist.slice(0, 20) };
        }
        throw new Error('Unknown action.');
      },
    },
    {
      name: 'viewer_lists',
      level: 'moderator',
      category: 'community',
      description:
        'Viewer lists: "regulars" (get the regular permission level), "ignored" (bots the chat bot ignores) and "auto_shoutout" (streamers who get an automatic shoutout when they chat). List, add or remove one name. Change only when explicitly asked.',
      input: obj(
        { list: str('Which list', { enum: ['regulars', 'ignored', 'auto_shoutout'] }), action: str('What to do', { enum: ['list', 'add', 'remove'] }), username: str('Name (add, remove)') },
        ['list', 'action'],
      ),
      run: ({ list, action, username }) => {
        const [holder, key] = list === 'regulars' ? [db.settings.general, 'regulars'] : list === 'ignored' ? [db.settings.general, 'ignoredUsers'] : list === 'auto_shoutout' ? [db.settings.shoutout, 'autoList'] : [];
        if (!holder) throw new Error('Unknown list.');
        holder[key] ||= [];
        if (action === 'list') return { list, names: holder[key].slice(0, 30), total: holder[key].length };
        const n = normLogin(username);
        if (!/^\w{1,25}$/.test(n)) throw new Error('Give a Twitch username.');
        const has = holder[key].map(normLogin).includes(n);
        if (action === 'add') {
          if (has) return { list, already: n };
          if (list === 'ignored' && [bot.state?.channel].includes(n)) throw new Error("The streamer can't be ignored.");
          if (holder[key].length >= 500) throw new Error('That list is full.');
          holder[key].push(n);
        } else if (action === 'remove') {
          if (!has) throw new Error(`${n} is not on that list.`);
          holder[key] = holder[key].filter((x) => normLogin(x) !== n);
        } else throw new Error('Unknown action.');
        settingsChanged();
        return { list, [action === 'add' ? 'added' : 'removed']: n, total: holder[key].length };
      },
    },

    // ─── Read-only settings ──────────────────────────────────
    {
      name: 'steez_settings',
      level: 'moderator',
      category: 'settings',
      description: 'Read (not change) one section of the Steez bot settings, e.g. "general", "events", "games", "songs", "queue", "ai", "wheel". Use to answer questions about how something is set up before changing it with the matching tool.',
      input: obj({ section: str('Settings section', { enum: [...Object.keys(db.settings || {}).filter((k) => !['discord', 'minecraft'].includes(k)), 'wheel'] }) }, ['section']),
      run: ({ section }) => {
        const src = section === 'wheel' ? db.wheel : !['discord', 'minecraft'].includes(section) ? db.settings?.[section] : null;
        if (src == null) throw new Error('Unknown settings section.');
        const secret = /webhook|token|secret|apikey|password/i;
        const trim = (v, depth = 0) => {
          if (Array.isArray(v)) return v.slice(0, 15).map((x) => trim(x, depth + 1));
          if (v && typeof v === 'object') return depth > 3 ? '…' : Object.fromEntries(Object.entries(v).filter(([k]) => !secret.test(k)).map(([k, x]) => [k, trim(x, depth + 1)]));
          return typeof v === 'string' ? short(v, 200) : v;
        };
        let out = trim(src);
        if (JSON.stringify(out).length > 3500) out = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v && typeof v === 'object' ? (Array.isArray(v) ? `[${v.length} items]` : scalars(v, secret)) : v]));
        return { section, settings: out };
      },
    },
  ];

  return TOOLS;
}
