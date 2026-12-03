// Live sub numbers for the overlays: the channel's real sub total (from Twitch, re-checked every
// two minutes and bumped straight away when a sub comes in) and today's new subs (since local
// midnight, kept across restarts). Overlays get `subs` messages on the /ws socket and can read
// GET /overlay/subs/state.
import { db, save } from '../store.js';
import { log } from '../logger.js';
import * as api from '../twitch/api.js';
import { getAccount } from '../twitch/auth.js';
import { broadcast } from '../web/hub.js';
import { todayKey } from '../util.js';

const POLL_MS = 120_000;

export function init(bot) {
  db.subStats ||= { day: todayKey(), today: 0, total: null, checkedAt: 0 };
  const S = db.subStats;

  const rollDay = () => {
    const day = todayKey();
    if (S.day !== day) {
      S.day = day;
      S.today = 0;
      save();
    }
  };
  const state = () => {
    rollDay();
    return { total: S.total, today: S.today, day: S.day, checkedAt: S.checkedAt, connected: !!getAccount('broadcaster') };
  };
  const push = () => broadcast('subs', state());
  bot.subsState = state;

  let polling = false;
  async function poll() {
    if (polling || !getAccount('broadcaster')) return;
    polling = true;
    try {
      const total = await api.subCount();
      if (Number.isFinite(total)) {
        S.total = total;
        S.checkedAt = Date.now();
        save();
        push();
      }
    } catch (e) {
      log.warn('Sub count check failed:', e.message);
    } finally {
      polling = false;
    }
  }
  setInterval(poll, POLL_MS);
  setInterval(() => {
    const before = S.day;
    rollDay();
    if (S.day !== before) push();
  }, 30_000);
  bot.on('ready', poll);
  bot.on('accounts:changed', poll);

  // A gift bomb's alert carries the count; its single gifts arrive silently marked partOfBomb.
  let recheck = null;
  bot.on('alert', (a) => {
    if (a.test) return; // the dashboard's Test buttons aren't real subs
    let n = 0;
    let fresh = 0; // subs that add to the total (a resub was already counted)
    if (a.type === 'sub') (n = 1), (fresh = 1);
    else if (a.type === 'resub') n = 1;
    else if (a.type === 'giftsub' && !a.partOfBomb) (n = 1), (fresh = 1);
    else if (a.type === 'giftbomb') (n = Math.max(1, Number(a.amount) || 1)), (fresh = n);
    if (!n) return;
    rollDay();
    S.today += n;
    if (S.total != null) S.total += fresh;
    save();
    push();
    // Twitch's own number catches up within a minute or so; use it when it does.
    clearTimeout(recheck);
    recheck = setTimeout(poll, 45_000);
  });

  bot.action('subs:state', () => state());
  bot.action('subs:refresh', async () => (await poll(), state()));
  bot.action('subs:setToday', ({ value }) => {
    rollDay();
    S.today = Math.max(0, Math.round(Number(value) || 0));
    save();
    push();
    return state();
  });
}
