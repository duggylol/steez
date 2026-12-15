// The viewer card of the Twitch Chat page (7TV-style): click a name or an @mention in chat.
// Profile, follow and sub rows, mod buttons, and tabs for their messages, warnings, timeouts, bans
// and the streamer's notes. Plain DOM; works the same in Steez, the pop-out and the OBS dock
// (no confirm/alert/prompt, no window.open there).

const TIMEOUTS = [
  [1, '1s'],
  [30, '30s'],
  [60, '1m'],
  [600, '10m'],
  [1800, '30m'],
  [3600, '1h'],
  [14400, '4h'],
  [43200, '12h'],
  [86400, '1d'],
  [604800, '7d'],
  [1209600, '14d'],
];
const TABS = [
  ['messages', 'Messages'],
  ['warnings', 'Warnings'],
  ['timeouts', 'Timeouts'],
  ['bans', 'Bans'],
  ['notes', 'Comments'],
];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
/** "November 20th, 2026" */
export function longDate(v) {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return `${MONTHS[d.getMonth()]} ${ordinal(d.getDate())}, ${d.getFullYear()}`;
}
/** "04:03 PM", with the day in front when it isn't today. */
export function shortTime(t) {
  const d = new Date(t);
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return hm;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })}, ${hm}`;
}
const shortSecs = (s) => (s % 86400 === 0 ? `${s / 86400}d` : s % 3600 === 0 ? `${s / 3600}h` : s % 60 === 0 ? `${s / 60}m` : `${s}s`);

/**
 * ctx: { el, icon, guard, renderBody, nameColor, badgeImgs, emotes(), me(), T, dock, copyText,
 *        watching: { has(login), toggle(login) }, root }
 */
export function createUserCards(ctx) {
  const { el, icon, guard } = ctx;
  let open = null; // the card on screen: { node, login, close }

  const button = (ic, title, fn, cls = 'tc-cbtn') => {
    const b = el('button', cls);
    b.type = 'button';
    b.title = title;
    if (ic) b.append(ic.nodeType ? ic : icon(ic));
    b.addEventListener('click', guard(fn));
    return b;
  };

  function close() {
    if (!open) return;
    const o = open;
    open = null;
    o.cleanup();
    o.node.remove();
  }

  /** Open the card for a viewer. `at` is the click (clientX/clientY) the card sits next to. */
  function show({ login, id = '', display = '', color = '', badges = [] }, at) {
    login = String(login || '').replace(/^@/, '').toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!login) return;
    if (open?.login === login) return;
    close();

    let data = null;
    let tab = 'messages';
    let busy = false;
    let token = 0;

    const node = el('div', 'tc-card');
    node.setAttribute('role', 'dialog');
    node.setAttribute('aria-label', `Viewer card for ${display || login}`);

    // ─── Head: banner, avatar, name, badges, bell / Twitch / close ──
    const head = el('div', 'tc-card-head');
    const banner = el('div', 'tc-card-banner');
    const av = el('div', 'tc-card-av');
    const who = el('div', 'tc-card-who');
    const name = el('div', 'tc-card-name', display || login);
    const badgeRow = el('div', 'tc-card-badges');
    who.append(name, badgeRow);
    const bell = button('bell', '', () => {
      ctx.watching.toggle(login);
      drawBell();
    });
    const drawBell = () => {
      const on = ctx.watching.has(login);
      bell.classList.toggle('on', on);
      bell.title = on ? 'Stop highlighting their messages' : 'Highlight their messages in chat';
      bell.setAttribute('aria-pressed', String(on));
    };
    const twitch = button('twitch', ctx.dock ? 'Copy the link to their Twitch channel' : 'Open their Twitch channel', async () => {
      const url = `https://twitch.tv/${login}`;
      if (!ctx.dock && window.steez?.open) return window.steez.open(url);
      const ok = await ctx.copyText(url);
      say(ok ? 'Link copied' : `Copy this link: ${url}`, !ok);
    });
    const x = button('x', 'Close (Esc)', () => close());
    const acts = el('div', 'tc-card-acts');
    acts.append(bell, twitch, x);
    head.append(banner, av, who, acts);

    const info = el('div', 'tc-card-info');
    const modRow = el('div', 'tc-card-mod');
    const warnRow = el('div', 'tc-card-warn hidden');
    const msg = el('div', 'tc-card-msg hidden');
    const tabsEl = el('div', 'tc-card-tabs');
    const list = el('div', 'tc-card-list');
    const noteForm = el('div', 'tc-card-note hidden');
    node.append(head, info, modRow, warnRow, msg, tabsEl, list, noteForm);

    // ─── Messages to the streamer inside the card (errors, "Link copied") ──
    let msgTimer = 0;
    function say(text, err = false) {
      clearTimeout(msgTimer);
      msg.textContent = text;
      msg.classList.toggle('err', !!err);
      msg.classList.remove('hidden');
      msgTimer = setTimeout(() => msg.classList.add('hidden'), err ? 9000 : 3000);
    }

    function drawHead() {
      const c = data?.color || color;
      name.textContent = data?.display || display || login;
      name.style.color = ctx.nameColor(login, c);
      if (data?.display && data.display.toLowerCase() !== login) name.append(el('span', 'tc-card-login', ` (${login})`));
      badgeRow.replaceChildren(...ctx.badgeImgs({ badges: data?.badges?.length ? data.badges : badges }));
      av.replaceChildren();
      if (data?.avatar) {
        const img = el('img');
        img.src = data.avatar;
        img.alt = '';
        img.decoding = 'async';
        av.append(img);
      } else av.append(el('span', null, (data?.display || display || login).slice(0, 1).toUpperCase()));
      av.style.setProperty('--ring', ctx.nameColor(login, c));
      if (data?.banner) banner.style.backgroundImage = `url("${String(data.banner).replace(/["\\]/g, '')}")`;
      drawBell();
    }

    function drawInfo() {
      info.replaceChildren();
      const row = (ic, text, muted = false) => {
        const r = el('div', `tc-card-row${muted ? ' muted' : ''}`);
        r.append(icon(ic), el('span', null, text));
        info.append(r);
      };
      if (!data) return row('clock', 'Loading…', true);
      if (data.createdAt) row('cake', `Account created on ${longDate(data.createdAt)}`);
      if (data.follow) data.follow.since ? row('heart', `Following since ${longDate(data.follow.since)}`) : row('heart', 'Not following', true);
      if (data.sub) {
        const s = data.sub;
        if (s.tier || s.months) {
          const months = s.months ? `Subscribed for ${s.months} month${s.months === 1 ? '' : 's'}` : 'Subscribed';
          row('star', `${s.tier ? `${s.tier} - ` : ''}${months}${s.gift ? (s.gifter ? ` (gift from ${s.gifter})` : ' (gifted)') : ''}`);
        } else row('star', 'Not subscribed', true);
      }
      if (data.banned) row('ban', 'Banned from your channel', true);
    }

    // ─── Mod row: ban / unban, warn, timeouts ──
    const isOwner = () => (data ? data.isBroadcaster : (badges || []).some(([s]) => s === 'broadcaster')) || login === ctx.me();
    async function mod(act, extra = {}, done) {
      if (busy) return;
      busy = true;
      node.classList.add('busy');
      try {
        await ctx.T.mod({ act, login, userId: data?.id || id, ...extra });
        say(done || 'Done');
        await load();
      } catch (e) {
        say(e?.message || 'That didn’t work.', true);
      } finally {
        busy = false;
        node.classList.remove('busy');
      }
    }
    function drawMod() {
      modRow.replaceChildren();
      modRow.classList.toggle('hidden', isOwner());
      if (isOwner()) return;
      if (data?.banned) {
        modRow.append(button('unban', `Unban ${login}`, () => mod('unban', {}, `${login} is unbanned`), 'tc-cbtn wide good'));
      } else {
        const ban = button('hammer', `Ban ${login}`, (e) => {
          // a second click on the same button confirms (no confirm(): OBS docks can't show it)
          const b = e.currentTarget;
          if (!b.classList.contains('armed')) {
            b.classList.add('armed');
            b.title = `Click again to ban ${login}`;
            b.dataset.label = 'Sure?';
            setTimeout(() => {
              b.classList.remove('armed');
              b.title = `Ban ${login}`;
              delete b.dataset.label;
            }, 3000);
            return;
          }
          b.classList.remove('armed');
          mod('ban', {}, `${login} is banned`);
        }, 'tc-cbtn danger');
        modRow.append(ban);
      }
      modRow.append(button('warn', `Warn ${login} (they must accept it before chatting again)`, () => toggleWarn(), 'tc-cbtn'));
      const chips = el('div', 'tc-card-chips');
      for (const [s, label] of TIMEOUTS) {
        const c = button(null, `Timeout ${shortSecs(s)}`, () => mod('timeout', { seconds: s }, `${login} is timed out for ${label}`), 'tc-chip');
        c.textContent = label;
        chips.append(c);
      }
      modRow.append(chips);
    }

    // Warn: a small reason box inside the card (never prompt()).
    const warnIn = el('input');
    warnIn.type = 'text';
    warnIn.maxLength = 500;
    warnIn.placeholder = 'Reason for the warning';
    const warnGo = button(null, 'Send the warning', () => sendWarn(), 'tc-cbtn text primary');
    warnGo.textContent = 'Warn';
    const warnNo = button('x', 'Cancel', () => toggleWarn(false));
    warnRow.append(warnIn, warnGo, warnNo);
    warnIn.addEventListener('keydown', guard((e) => {
      if (e.key === 'Enter') sendWarn();
      else if (e.key === 'Escape') {
        e.stopPropagation();
        toggleWarn(false);
      }
    }));
    function toggleWarn(on = warnRow.classList.contains('hidden')) {
      warnRow.classList.toggle('hidden', !on);
      if (on) warnIn.focus();
    }
    async function sendWarn() {
      const reason = warnIn.value.trim();
      if (!reason) return say('Type a reason for the warning.', true);
      await mod('warn', { reason }, `${login} is warned`);
      if (!msg.classList.contains('err')) {
        warnIn.value = '';
        toggleWarn(false);
      }
    }

    // ─── Tabs and lists ──
    function drawTabs() {
      tabsEl.replaceChildren();
      for (const [key, label] of TABS) {
        const n = !data ? null : key === 'messages' ? data.messages.count : (data[key] || []).length;
        const t = button(null, label, () => {
          tab = key;
          drawTabs();
          drawList();
        }, `tc-card-tab${tab === key ? ' on' : ''}`);
        t.setAttribute('role', 'tab');
        t.setAttribute('aria-selected', String(tab === key));
        t.append(el('b', null, n == null ? '–' : key === 'messages' && n >= 1000 ? '1000+' : String(n)), el('span', null, label));
        tabsEl.append(t);
      }
    }
    const empty = (text) => list.append(el('div', 'tc-card-empty', text));
    function drawList() {
      list.replaceChildren();
      noteForm.classList.toggle('hidden', tab !== 'notes');
      if (!data) return empty('Loading…');
      if (tab === 'messages') {
        const ms = data.messages.list;
        if (!ms.length) return empty('No messages from them yet.');
        const frag = document.createDocumentFragment();
        const c = ctx.nameColor(login, data.color || color);
        const badgeSrc = { badges: data.badges?.length ? data.badges : badges };
        for (const m of ms) {
          const ln = el('div', `tc-card-ln${m.deleted ? ' tc-del' : ''}${m.action ? ' tc-act' : ''}`);
          ln.append(el('span', 'tc-ts', shortTime(m.t)), ...ctx.badgeImgs(badgeSrc));
          const nm = el('span', 'tc-name', data.display || login);
          nm.style.color = c;
          ln.append(nm, m.action ? ' ' : el('span', 'tc-colon', ':'));
          const body = el('span', 'tc-body');
          if (m.action) body.style.color = c;
          body.append(ctx.renderBody(m.text, m.emotes, ctx.emotes(), ctx.me()));
          if (m.deleted) body.append(el('span', 'tc-card-tag', 'deleted'));
          ln.append(body);
          frag.append(ln);
        }
        list.append(frag);
        if (data.messages.more) list.prepend(el('div', 'tc-card-empty small', `Showing their last ${ms.length} messages.`));
        requestAnimationFrame(() => (list.scrollTop = list.scrollHeight));
        return;
      }
      if (tab === 'notes') {
        const ns = data.notes || [];
        if (!ns.length) empty('No comments yet. Notes are only seen by you and your mods in Steez.');
        for (const n of ns) {
          const r = el('div', 'tc-card-entry');
          const top = el('div', 'top');
          top.append(el('b', null, n.by || 'You'), el('span', 'tc-ts', shortTime(n.t)), el('span', 'grow'));
          top.append(button('trash', 'Delete this comment', () => saveNote({ del: n.id }), 'tc-cbtn sm'));
          r.append(top, el('div', 'txt', n.text));
          list.append(r);
        }
        return;
      }
      const rows = data[tab] || [];
      if (!rows.length) return empty({ warnings: 'No warnings.', timeouts: 'No timeouts.', bans: 'No bans.' }[tab]);
      for (const e of rows) {
        const r = el('div', 'tc-card-entry');
        const what = e.type === 'warn' ? 'Warned' : e.type === 'timeout' ? `Timed out ${e.seconds ? shortSecs(e.seconds) : (/(\d+)s/.exec(e.action)?.[1] ? shortSecs(Number(/(\d+)s/.exec(e.action)[1])) : '')}` : e.type === 'unban' ? 'Unbanned' : 'Banned';
        const top = el('div', 'top');
        top.append(el('b', `k-${e.type}`, what.trim()), el('span', 'tc-ts', shortTime(e.t)));
        r.append(top);
        if (e.reason) r.append(el('div', 'txt', e.reason));
        if (e.message) r.append(el('div', 'txt muted', `“${e.message}”`));
        if (e.by) r.append(el('div', 'by', e.by));
        list.append(r);
      }
    }

    // Comments: the streamer's notes about this viewer.
    const noteIn = el('input');
    noteIn.type = 'text';
    noteIn.maxLength = 500;
    noteIn.placeholder = 'Add a comment about this viewer';
    const noteGo = button(null, 'Save the comment', () => saveNote({ text: noteIn.value }), 'tc-cbtn text primary');
    noteGo.textContent = 'Add';
    noteForm.append(noteIn, noteGo);
    noteIn.addEventListener('keydown', guard((e) => e.key === 'Enter' && saveNote({ text: noteIn.value })));
    async function saveNote(a) {
      if (a.text != null && !String(a.text).trim()) return say('Type a comment first.', true);
      try {
        const notes = await ctx.T.note({ login, ...a });
        if (data) data.notes = notes || [];
        if (a.text != null) noteIn.value = '';
        drawTabs();
        drawList();
      } catch (e) {
        say(e?.message || 'Could not save that.', true);
      }
    }

    function drawAll() {
      drawHead();
      drawInfo();
      drawMod();
      drawTabs();
      drawList();
    }

    async function load() {
      const mine = ++token;
      try {
        const d = await ctx.T.user({ login, id });
        if (mine !== token || open?.node !== node) return;
        data = d;
        drawAll();
      } catch (e) {
        if (mine !== token || open?.node !== node) return;
        data ||= { login, display: display || login, color, badges, messages: { count: 0, list: [] }, warnings: [], timeouts: [], bans: [], notes: [] };
        drawAll();
        say(e?.message || 'Could not load this viewer.', true);
      }
    }

    // ─── Placing it: next to the click, or across a narrow dock ──
    ctx.root.append(node);
    function place() {
      const W = innerWidth, H = innerHeight;
      if (W < 440) {
        node.classList.add('wide');
        node.style.left = node.style.top = '';
        return;
      }
      node.classList.remove('wide');
      const w = node.offsetWidth, h = node.offsetHeight;
      const cx = at?.x ?? W / 2, cy = at?.y ?? H / 3;
      let left = cx + 16;
      if (left + w > W - 8) left = cx - w - 16;
      left = Math.max(8, Math.min(W - w - 8, left));
      const top = Math.max(8, Math.min(H - h - 8, cy - 60));
      node.style.left = `${left}px`;
      node.style.top = `${top}px`;
    }
    drawAll();
    place();

    const outside = (e) => {
      if (node.contains(e.target)) return;
      if (e.target.closest?.('.tc-name[data-login], .tc-mention')) return; // opening another card replaces this one
      close();
    };
    const esc = (e) => {
      if (e.key === 'Escape') close();
    };
    const ro = new ResizeObserver(() => place());
    ro.observe(node);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', esc);
    window.addEventListener('resize', place);
    open = {
      node,
      login,
      cleanup() {
        ro.disconnect();
        clearTimeout(msgTimer);
        document.removeEventListener('pointerdown', outside, true);
        document.removeEventListener('keydown', esc);
        window.removeEventListener('resize', place);
      },
    };
    load();
  }

  return { show, close, isOpen: () => !!open, current: () => open?.login || null };
}
