// Old Twitch chat, from before Steez was installed, through public chat-log sites.
//
// Twitch keeps no chat history anyone can read back. Community "rustlog" sites record public chats
// and share them through one API: logs.zonian.dev finds whichever of ~17 such sites has a channel
// (about 3.5 million channels), and logs.ivr.fi keeps the longest history for the channels it logs.
// Small channels are only there if one of those sites happened to join them, and only from then on.
// Nothing is sent anywhere unless the "old chat" switch is on and someone asks the AI about old chat.

const SOURCES = ['https://logs.zonian.dev', 'https://logs.ivr.fi'];
const UA = 'Steez-TwitchBot (streamer desktop app; https://github.com/duggylol/steez)';
const okName = (s) => /^[a-z0-9_]{1,25}$/.test(s);

/** GET a rustlog path from the first site that has it; null when none does. */
async function get(path, { fetchFn = fetch, timeoutMs = 25000 } = {}) {
  let lastError = null;
  for (const base of SOURCES) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchFn(base + path, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: ctrl.signal });
      if (res.status === 404) continue; // this site doesn't log it: try the next
      if (!res.ok) throw new Error(`${new URL(base).host} answered ${res.status}`);
      return { data: await res.json(), source: new URL(base).host };
    } catch (e) {
      lastError = e;
    } finally {
      clearTimeout(timer);
    }
  }
  if (lastError) throw new Error(`The chat-log sites didn't answer (${lastError.name === 'AbortError' ? 'timed out' : lastError.message}).`);
  return null;
}

const line = (m) => {
  const t = new Date(m.timestamp);
  const when = Number.isNaN(t.getTime()) ? '' : t.toISOString().slice(0, 16).replace('T', ' ');
  return `${when} ${m.displayName || m.username || '?'}: ${String(m.text || '').replace(/\s+/g, ' ')}`;
};
function lines(messages, maxChars) {
  const out = [];
  let n = 0;
  for (const m of messages) {
    const l = line(m);
    if (n + l.length > maxChars) break;
    out.push(l);
    n += l.length + 1;
  }
  return out;
}

/**
 * Look up old chat. Combinations:
 *  - user + contains → that viewer's messages containing the words (all years)
 *  - user + year/month → that viewer's messages in that month
 *  - user alone → which months they chatted in, plus their latest messages
 *  - year/month/day (no user) → that day's chat, optionally filtered by contains
 *  - nothing → how far back this channel's logs go
 */
export async function oldChat({ channel, user, contains, year, month, day, limit = 40, newest = true, maxChars = 3500 } = {}, opts = {}) {
  const ch = String(channel || '').toLowerCase();
  if (!okName(ch)) throw new Error('Connect your Twitch channel first.');
  const u = user ? String(user).toLowerCase().replace(/^@/, '').trim() : '';
  if (u && !okName(u)) throw new Error('That is not a Twitch username.');
  const lim = Math.min(200, Math.max(1, Math.round(Number(limit)) || 40));
  const order = newest ? '&reverse' : '';
  const words = String(contains || '').trim();
  const Y = Math.round(Number(year));
  const M = Math.round(Number(month));
  const D = Math.round(Number(day));
  const notLogged = { found: 0, note: `No public chat-log site has ${u ? `${u}'s messages in ` : ''}this channel${Y ? ' for that date' : ''}. They only log channels they joined, from the day they joined.` };

  if (u && words) {
    const r = await get(`/channel/${ch}/user/${u}/search?q=${encodeURIComponent(words)}&json&limit=${lim}${order}`, opts);
    if (!r) return notLogged;
    const msgs = r.data?.messages || [];
    return { source: r.source, found: msgs.length, messages: lines(msgs, maxChars) };
  }
  if (u && Y && M) {
    const r = await get(`/channel/${ch}/user/${u}/${Y}/${M}?json&limit=${lim}${order}`, opts);
    if (!r) return notLogged;
    const msgs = r.data?.messages || [];
    return { source: r.source, month: `${Y}-${String(M).padStart(2, '0')}`, found: msgs.length, messages: lines(msgs, maxChars) };
  }
  if (u) {
    const list = await get(`/list?channel=${ch}&user=${u}`, opts);
    const months = (list?.data?.availableLogs || []).map((x) => `${x.year}-${String(x.month).padStart(2, '0')}`);
    if (!months.length) return notLogged;
    const [ly, lm] = months[0].split('-').map(Number);
    const last = await get(`/channel/${ch}/user/${u}/${ly}/${lm}?json&limit=${Math.min(lim, 20)}&reverse`, opts);
    return {
      source: list.source,
      chattedIn: `${months.length} months, from ${months.at(-1)} to ${months[0]}`,
      months: months.slice(0, 36),
      latest: lines(last?.data?.messages || [], Math.min(maxChars, 1500)),
    };
  }
  if (Y && M && D) {
    // A whole day can be large for a busy channel: take a slice and filter here.
    const r = await get(`/channel/${ch}/${Y}/${M}/${D}?json&limit=${words ? 5000 : lim}${order}`, opts);
    if (!r) return notLogged;
    let msgs = r.data?.messages || [];
    if (words) {
      const ws = words.toLowerCase().split(/\s+/);
      msgs = msgs.filter((m) => ws.every((w) => String(m.text || '').toLowerCase().includes(w))).slice(0, lim);
    }
    return { source: r.source, day: `${Y}-${String(M).padStart(2, '0')}-${String(D).padStart(2, '0')}`, found: msgs.length, messages: lines(msgs, maxChars) };
  }
  const list = await get(`/list?channel=${ch}`, opts);
  const days = (list?.data?.availableLogs || []).map((x) => `${x.year}-${String(x.month).padStart(2, '0')}-${String(x.day).padStart(2, '0')}`);
  if (!days.length) return notLogged;
  return { source: list.source, loggedDays: days.length, from: days.at(-1), to: days[0], note: 'Ask about a viewer, or a specific day.' };
}
