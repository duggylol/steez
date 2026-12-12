// Twitch's own features, through the Helix API as the streamer: polls, predictions, raids, ads,
// stream markers, mods/VIPs, warnings, bans, shield mode and chat modes. These are what the
// Twitch chat commands (/poll, /prediction, /raid, /commercial, /mod, /vip, /warn, /ban,
// /shield, /slow, /followers, …) do — Twitch has no way to run those commands from a bot, so
// Steez calls the same API behind them.
import { helix, HelixError } from './helix.js';
import { hasScope } from './auth.js';
import { broadcasterId, getUserByLogin } from './api.js';

/** Which Twitch permission each feature needs (the streamer reconnects Twitch once to grant new ones). */
export const NATIVE_SCOPES = {
  polls: 'channel:manage:polls',
  predictions: 'channel:manage:predictions',
  raids: 'channel:manage:raids',
  ads: 'channel:edit:commercial',
  markers: 'channel:manage:broadcast',
  moderators: 'channel:manage:moderators',
  vips: 'channel:manage:vips',
  warnings: 'moderator:manage:warnings',
  bans: 'moderator:manage:banned_users',
  chat: 'moderator:manage:chat_messages',
  shield: 'moderator:manage:shield_mode',
  chatSettings: 'moderator:manage:chat_settings',
};

const FEATURE_NAMES = {
  polls: 'Twitch polls',
  predictions: 'Twitch predictions',
  raids: 'raids',
  ads: 'running ads',
  markers: 'stream markers',
  moderators: 'adding and removing mods',
  vips: 'adding and removing VIPs',
  warnings: 'warnings',
  bans: 'bans and timeouts',
  chat: 'deleting messages',
  shield: 'shield mode',
  chatSettings: 'chat modes',
};

function need(feature) {
  if (!broadcasterId()) throw new Error('Connect your Twitch channel in Settings first.');
  if (!hasScope('broadcaster', NATIVE_SCOPES[feature]))
    throw new Error(`Steez needs one more Twitch permission for ${FEATURE_NAMES[feature]}: click Reconnect next to "Your channel" in Settings → Twitch accounts.`);
}

/** Turn Twitch's error into something a streamer understands. */
function plain(e, feature) {
  if (!(e instanceof HelixError)) return e;
  const msg = String(e.body?.message || '');
  if (e.status === 403 && /partner|affiliate/i.test(msg)) return new Error(`Only Twitch Affiliates and Partners can use ${FEATURE_NAMES[feature]}.`);
  if (e.status === 401) return new Error(`Twitch refused (${msg || 'not allowed'}). Reconnect "Your channel" in Settings → Twitch accounts.`);
  return new Error(msg ? `Twitch says: ${msg}` : `Twitch error ${e.status}.`);
}

async function call(feature, method, path, opts) {
  need(feature);
  try {
    return await helix('broadcaster', method, path, opts);
  } catch (e) {
    throw plain(e, feature);
  }
}

async function userId(login) {
  const u = await getUserByLogin(login);
  if (!u) throw new Error(`There's no Twitch user called ${login}.`);
  return u;
}

const clampInt = (v, lo, hi, dflt) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const cut = (s, n) => String(s || '').trim().slice(0, n);

// ─── Polls ──────────────────────────────────────────────────────────
const pollView = (p) =>
  p && {
    id: p.id,
    title: p.title,
    status: p.status,
    choices: (p.choices || []).map((c) => ({ title: c.title, votes: c.votes })),
    duration: p.duration,
  };

export async function currentPoll() {
  const r = await call('polls', 'GET', '/polls', { query: { broadcaster_id: broadcasterId(), first: 1 } });
  return pollView(r?.data?.[0]) || null;
}

/** Twitch limits: title 60 chars, 2–5 choices of 25 chars, 15–1800 seconds. */
export async function startPoll({ title, choices, seconds = 120, pointsPerVote = 0 }) {
  const list = (choices || []).map((c) => cut(c, 25)).filter(Boolean).slice(0, 5);
  if (!cut(title, 60)) throw new Error('A poll needs a question.');
  if (list.length < 2) throw new Error('A poll needs at least 2 choices.');
  const points = clampInt(pointsPerVote, 0, 1000000, 0);
  const r = await call('polls', 'POST', '/polls', {
    body: {
      broadcaster_id: broadcasterId(),
      title: cut(title, 60),
      choices: list.map((t) => ({ title: t })),
      duration: clampInt(seconds, 15, 1800, 120),
      ...(points ? { channel_points_voting_enabled: true, channel_points_per_vote: points } : {}),
    },
  });
  return pollView(r?.data?.[0]);
}

/** End the running poll: `show` keeps the result on screen (TERMINATED), otherwise it's hidden (ARCHIVED). */
export async function endPoll({ show = true } = {}) {
  const p = await currentPoll();
  if (!p || p.status !== 'ACTIVE') throw new Error('There is no Twitch poll running.');
  const r = await call('polls', 'PATCH', '/polls', { body: { broadcaster_id: broadcasterId(), id: p.id, status: show ? 'TERMINATED' : 'ARCHIVED' } });
  return pollView(r?.data?.[0]);
}

// ─── Predictions ────────────────────────────────────────────────────
const predictionView = (p) =>
  p && {
    id: p.id,
    title: p.title,
    status: p.status,
    outcomes: (p.outcomes || []).map((o) => ({ title: o.title, users: o.users, channelPoints: o.channel_points })),
    window: p.prediction_window,
  };

export async function currentPrediction() {
  const r = await call('predictions', 'GET', '/predictions', { query: { broadcaster_id: broadcasterId(), first: 1 } });
  return predictionView(r?.data?.[0]) || null;
}

/** Twitch limits: title 45 chars, 2–10 outcomes of 25 chars, 30–1800 seconds to predict. */
export async function startPrediction({ title, outcomes, seconds = 120 }) {
  const list = (outcomes || []).map((c) => cut(c, 25)).filter(Boolean).slice(0, 10);
  if (!cut(title, 45)) throw new Error('A prediction needs a question.');
  if (list.length < 2) throw new Error('A prediction needs at least 2 outcomes.');
  const r = await call('predictions', 'POST', '/predictions', {
    body: { broadcaster_id: broadcasterId(), title: cut(title, 45), outcomes: list.map((t) => ({ title: t })), prediction_window: clampInt(seconds, 30, 1800, 120) },
  });
  return predictionView(r?.data?.[0]);
}

/** Lock, cancel (refund) or resolve the open prediction. `winner` is a 1-based number or the outcome's name. */
export async function settlePrediction({ action, winner }) {
  const r0 = await call('predictions', 'GET', '/predictions', { query: { broadcaster_id: broadcasterId(), first: 1 } });
  const p = r0?.data?.[0];
  if (!p || !['ACTIVE', 'LOCKED'].includes(p.status)) throw new Error('There is no Twitch prediction open.');
  const body = { broadcaster_id: broadcasterId(), id: p.id };
  if (action === 'lock') body.status = 'LOCKED';
  else if (action === 'cancel') body.status = 'CANCELED';
  else if (action === 'resolve') {
    const outs = p.outcomes || [];
    const n = Number(winner);
    const o = Number.isInteger(n) && n >= 1 && n <= outs.length ? outs[n - 1] : outs.find((x) => x.title.toLowerCase() === String(winner || '').trim().toLowerCase());
    if (!o) throw new Error(`Which outcome won? ${outs.map((x, i) => `${i + 1}. ${x.title}`).join(', ')}`);
    Object.assign(body, { status: 'RESOLVED', winning_outcome_id: o.id });
  } else throw new Error('Use lock, cancel or resolve.');
  const r = await call('predictions', 'PATCH', '/predictions', { body });
  return predictionView(r?.data?.[0]);
}

// ─── Raids, ads, markers ────────────────────────────────────────────
export async function startRaid(channel) {
  const to = await userId(channel);
  await call('raids', 'POST', '/raids', { query: { from_broadcaster_id: broadcasterId(), to_broadcaster_id: to.id } });
  return { raiding: to.display_name, note: 'The raid starts after Twitch’s countdown (about 90 seconds), or when you click Raid Now on Twitch.' };
}

export async function cancelRaid() {
  await call('raids', 'DELETE', '/raids', { query: { broadcaster_id: broadcasterId() } });
  return { canceled: true };
}

export async function runAd(seconds = 30) {
  const length = [30, 60, 90, 120, 150, 180].reduce((best, l) => (Math.abs(l - seconds) < Math.abs(best - seconds) ? l : best), 30);
  const r = await call('ads', 'POST', '/channels/commercial', { body: { broadcaster_id: broadcasterId(), length } });
  const d = r?.data?.[0] || {};
  return { length: d.length || length, message: d.message || '', retryAfterSeconds: d.retry_after };
}

export async function addMarker(description = '') {
  const r = await call('markers', 'POST', '/streams/markers', { body: { user_id: broadcasterId(), description: cut(description, 140) } });
  const m = r?.data?.[0] || {};
  return { at: m.position_seconds, description: m.description };
}

// ─── Roles ──────────────────────────────────────────────────────────
export async function setRole(role, login, on) {
  const u = await userId(login);
  if (u.id === broadcasterId()) throw new Error("That's your own channel.");
  const feature = role === 'mod' ? 'moderators' : 'vips';
  const path = role === 'mod' ? '/moderation/moderators' : '/channels/vips';
  await call(feature, on ? 'POST' : 'DELETE', path, { query: { broadcaster_id: broadcasterId(), user_id: u.id } });
  return { user: u.display_name, role, on };
}

// ─── Moderation ─────────────────────────────────────────────────────
const MOD = () => ({ broadcaster_id: broadcasterId(), moderator_id: broadcasterId() });

export async function ban(login, { seconds = 0, reason = '' } = {}) {
  const u = await userId(login);
  if (u.id === broadcasterId()) throw new Error("You can't ban yourself.");
  const data = { user_id: u.id, reason: cut(reason, 500) };
  if (seconds) data.duration = clampInt(seconds, 1, 1209600, 600);
  await call('bans', 'POST', '/moderation/bans', { query: MOD(), body: { data } });
  return { user: u.display_name, ...(data.duration ? { timedOutSeconds: data.duration } : { banned: true }) };
}

export async function unban(login) {
  const u = await userId(login);
  await call('bans', 'DELETE', '/moderation/bans', { query: { ...MOD(), user_id: u.id } });
  return { user: u.display_name, unbanned: true };
}

export async function warn(login, reason) {
  const u = await userId(login);
  if (!cut(reason, 500)) throw new Error('A warning needs a reason.');
  await call('warnings', 'POST', '/moderation/warnings', { query: MOD(), body: { data: { user_id: u.id, reason: cut(reason, 500) } } });
  return { user: u.display_name, warned: true };
}

/** Delete one message by id, or clear all of chat when no id is given (/clear). */
export async function deleteChat(messageId) {
  await call('chat', 'DELETE', '/moderation/chat', { query: { ...MOD(), ...(messageId ? { message_id: messageId } : {}) } });
  return messageId ? { deleted: messageId } : { cleared: true };
}

export async function setShieldMode(on) {
  const r = await call('shield', 'PUT', '/moderation/shield_mode', { query: MOD(), body: { is_active: !!on } });
  return { shieldMode: !!r?.data?.[0]?.is_active };
}

/**
 * Chat modes, as the /slow, /followers, /subscribers, /emoteonly, /uniquechat commands set them.
 * slowSeconds 0 = off; followersMinutes -1 = off, 0 = any follower; chatDelaySeconds 0 = off (2, 4 or 6).
 */
export async function setChatModes({ slowSeconds, followersMinutes, subscribersOnly, emoteOnly, uniqueChat, chatDelaySeconds } = {}) {
  const body = {};
  if (slowSeconds != null) {
    const s = clampInt(slowSeconds, 0, 120, 0);
    Object.assign(body, s ? { slow_mode: true, slow_mode_wait_time: Math.max(3, s) } : { slow_mode: false });
  }
  if (followersMinutes != null) {
    const m = Math.round(Number(followersMinutes));
    Object.assign(body, m < 0 ? { follower_mode: false } : { follower_mode: true, follower_mode_duration: clampInt(m, 0, 129600, 0) });
  }
  if (subscribersOnly != null) body.subscriber_mode = !!subscribersOnly;
  if (emoteOnly != null) body.emote_mode = !!emoteOnly;
  if (uniqueChat != null) body.unique_chat_mode = !!uniqueChat;
  if (chatDelaySeconds != null) {
    const d = [0, 2, 4, 6].reduce((best, x) => (Math.abs(x - chatDelaySeconds) < Math.abs(best - chatDelaySeconds) ? x : best), 0);
    Object.assign(body, d ? { non_moderator_chat_delay: true, non_moderator_chat_delay_duration: d } : { non_moderator_chat_delay: false });
  }
  if (!Object.keys(body).length) throw new Error('Say which chat mode to change.');
  const r = await call('chatSettings', 'PATCH', '/chat/settings', { query: MOD(), body });
  const s = r?.data?.[0] || {};
  return {
    slowSeconds: s.slow_mode ? s.slow_mode_wait_time : 0,
    followersOnly: s.follower_mode ? `${s.follower_mode_duration || 0} min` : 'off',
    subscribersOnly: !!s.subscriber_mode,
    emoteOnly: !!s.emote_mode,
    uniqueChat: !!s.unique_chat_mode,
    chatDelaySeconds: s.non_moderator_chat_delay ? s.non_moderator_chat_delay_duration : 0,
  };
}
