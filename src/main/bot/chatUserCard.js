// The viewer card on the Twitch Chat page (click a name): who they are, since when they follow and
// subscribe, what they said, how they were moderated, and the streamer's own notes about them.
// Every Twitch lookup is optional: a missing permission or a Twitch hiccup only leaves that row out.
import crypto from 'node:crypto';
import { db, save } from './store.js';
import { log } from './logger.js';
import { broadcast } from './web/hub.js';
import { helix } from './twitch/helix.js';
import { getAccount } from './twitch/auth.js';
import { getUserByLogin } from './twitch/api.js';
import { normLogin } from './util.js';

const CACHE_MS = 2 * 60_000;
const MAX_MESSAGES = 200;
const MAX_NOTES = 100;
const TIER = { 1000: 'Tier 1', 2000: 'Tier 2', 3000: 'Tier 3' };

/** What kind of moderation a modlog entry was: warning, timeout, ban, unban or delete. */
export function modType(e) {
  if (e.type) return e.type;
  const a = String(e.action || '');
  if (a === 'ban') return 'ban';
  if (a === 'unban') return 'unban';
  if (a === 'warn') return 'warn';
  if (a.startsWith('timeout')) return 'timeout';
  if (a === 'delete') return 'delete';
  return 'other';
}

/** Add an entry to Steez's mod log (the same list the spam filters write to). */
export function recordMod(entry) {
  db.modlog ||= [];
  db.modlog.unshift({ t: Date.now(), ...entry });
  if (db.modlog.length > 300) db.modlog.length = 300;
  save();
  broadcast('modlog', db.modlog[0], { dashboardOnly: true });
  return db.modlog[0];
}

export function createUserCard({ recent, bot, demo = null }) {
  const cache = new Map(); // login → { t, data }
  const banned = new Map(); // login → { at, on } what we learned ourselves (ban/unban from here, clearchat)

  const broadcaster = () => (demo ? { userId: demo.id, login: demo.login } : getAccount('broadcaster'));
  const safe = async (what, p) => {
    try {
      return await p();
    } catch (e) {
      log.info(`User card: ${what} skipped (${e.message})`);
      return undefined;
    }
  };

  /** The slow Twitch part (profile, follow, sub), kept for a couple of minutes per viewer. */
  async function twitchInfo(login, idHint) {
    const c = cache.get(login);
    if (c && Date.now() - c.t < CACHE_MS) return c.data;
    const b = broadcaster();
    const out = {};
    if (b?.userId && !demo) {
      const u = await safe('profile', () => getUserByLogin(login));
      if (u) out.profile = { id: u.id, login: u.login, display: u.display_name, avatar: u.profile_image_url || '', banner: u.offline_image_url || '', createdAt: u.created_at || null };
      const id = out.profile?.id || idHint;
      if (id) {
        const [f, s, col] = await Promise.all([
          safe('follow', () => helix('broadcaster', 'GET', '/channels/followers', { query: { broadcaster_id: b.userId, user_id: id } })),
          safe('subscription', () => helix('broadcaster', 'GET', '/subscriptions', { query: { broadcaster_id: b.userId, user_id: id } })),
          safe('colour', () => helix('broadcaster', 'GET', '/chat/color', { query: { user_id: id } })),
        ]);
        if (f) out.follow = { since: f.data?.[0]?.followed_at || null };
        if (s) {
          const d = s.data?.[0];
          out.sub = d ? { tier: TIER[d.tier] || 'Tier 1', gift: !!d.is_gift, gifter: d.gifter_name || '' } : { tier: null };
        }
        if (col?.data?.[0]?.color) out.color = col.data[0].color;
      }
    }
    cache.set(login, { t: Date.now(), data: out });
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return out;
  }

  async function bannedNow(login, id) {
    const b = broadcaster();
    const local = banned.get(login);
    if (b?.userId && id && !demo) {
      const r = await safe('ban status', () => helix('broadcaster', 'GET', '/moderation/banned', { query: { broadcaster_id: b.userId, user_id: id } }));
      if (r) {
        const d = r.data?.[0];
        // Twitch can lag a moment after a ban from here: what we just did wins for a few seconds
        if (local && Date.now() - local.at < 15_000) return local.on;
        return !!d && !d.expires_at; // a running timeout is not a ban
      }
    }
    return local ? local.on : null;
  }

  function messagesOf(login, history) {
    const live = recent.filter((m) => m.kind === 'chat' && m.user?.login === login && !m.self);
    let saved = [];
    try {
      saved = history?.search({ login, limit: MAX_MESSAGES, bots: true }) || [];
    } catch {
      saved = [];
    }
    const used = new Set();
    const out = saved.map((r) => {
      // the live line has the Twitch emote positions; the saved one only the text
      const i = live.findIndex((m, k) => !used.has(k) && m.text === r.m && Math.abs((m.t || 0) - r.t) < 15_000);
      if (i >= 0) {
        used.add(i);
        const m = live[i];
        return { id: m.id, t: m.t, text: m.text, emotes: m.emotes || [], action: !!m.action, deleted: !!m.deleted };
      }
      return { t: r.t, text: r.m, emotes: [] };
    });
    live.forEach((m, k) => !used.has(k) && out.push({ id: m.id, t: m.t, text: m.text, emotes: m.emotes || [], action: !!m.action, deleted: !!m.deleted }));
    out.sort((a, b) => a.t - b.t);
    return out.slice(-MAX_MESSAGES);
  }

  /** Everything the card shows for one viewer. */
  async function info({ login, id } = {}) {
    login = normLogin(login);
    if (!/^[a-z0-9_]{1,25}$/.test(login)) throw new Error('That isn’t a Twitch name.');
    const last = [...recent].reverse().find((m) => m.user?.login === login && m.kind === 'chat') || [...recent].reverse().find((m) => m.user?.login === login);
    const tw = await twitchInfo(login, id || last?.user?.id);
    const b = broadcaster();
    const userId = tw.profile?.id || id || last?.user?.id || '';
    const u = db.users?.[login] && Object.hasOwn(db.users, login) ? db.users[login] : null;
    const messages = messagesOf(login, bot?.chatHistory);
    const total = Math.max(messages.length, u?.messages || 0);
    const mods = (db.modlog || []).filter((e) => normLogin(e.login || e.user) === login).map((e) => ({ t: e.t, type: modType(e), action: e.action || '', reason: e.reason || '', by: e.by || (e.filter ? `Spam filter: ${e.filter}` : ''), message: e.message || '', seconds: e.seconds || 0 }));
    const notes = (db.userNotes?.[login] || []).slice();
    const months = last?.user?.months || 0;
    const card = {
      login,
      id: userId,
      display: tw.profile?.display || last?.user?.display || u?.display || login,
      color: last?.user?.color || tw.color || '',
      avatar: tw.profile?.avatar || '',
      banner: tw.profile?.banner || '',
      createdAt: tw.profile?.createdAt || null,
      badges: last?.user?.badges || [],
      isBroadcaster: !!b && (login === String(b.login || '').toLowerCase() || (!!userId && userId === b.userId)),
      banned: await bannedNow(login, userId),
      messages: { count: total, more: total > messages.length, list: messages },
      warnings: mods.filter((m) => m.type === 'warn'),
      timeouts: mods.filter((m) => m.type === 'timeout'),
      bans: mods.filter((m) => m.type === 'ban' || m.type === 'unban'),
      notes,
    };
    if (tw.follow) card.follow = tw.follow;
    if (tw.sub?.tier || months) card.sub = { tier: tw.sub?.tier || null, gift: !!tw.sub?.gift, gifter: tw.sub?.gifter || '', months };
    else if (tw.sub) card.sub = { tier: null };
    return card;
  }

  /** Add a note ({login, text}) or delete one ({login, del: id}); returns the viewer's notes. */
  function note({ login, text, del } = {}) {
    login = normLogin(login);
    if (!/^[a-z0-9_]{1,25}$/.test(login)) throw new Error('That isn’t a Twitch name.');
    db.userNotes ||= {};
    const list = Object.hasOwn(db.userNotes, login) ? db.userNotes[login] : [];
    if (del) {
      const i = list.findIndex((n) => n.id === del);
      if (i >= 0) list.splice(i, 1);
    } else {
      const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 500);
      if (!t) throw new Error('Type a note first.');
      const b = broadcaster();
      list.push({ id: crypto.randomBytes(6).toString('hex'), t: Date.now(), by: b?.login || 'you', text: t });
      if (list.length > MAX_NOTES) list.splice(0, list.length - MAX_NOTES);
    }
    if (list.length) db.userNotes[login] = list;
    else delete db.userNotes[login];
    save();
    return list.slice();
  }

  return {
    info,
    note,
    /** Remember a ban/unban we saw or did, so the card shows Unban right away. */
    setBanned(login, on) {
      banned.set(normLogin(login), { at: Date.now(), on });
    },
    forget(login) {
      cache.delete(normLogin(login));
    },
  };
}
