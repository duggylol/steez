'use strict';
// Reads a pasted goal list like
//   HAMATHON SUB GOALS
//   5 subs: Spin the punishment wheel
//   100 Subs: Needle in haystack + 7 more days
// into { title, goals: [{ target, metric, title }] }. A line that isn't a goal (the first one,
// usually) becomes the list's title. Goals come back sorted by target.

const UNITS = [
  [/^(subs?|subscribers?|subscriptions?)$/i, 'subs'],
  [/^bits?$/i, 'bits'],
  [/^(hours?|hrs?|h)$/i, 'time'],
  [/^(coins?|tiktok coins?)$/i, 'coins'],
  [/^(dollars?|usd|bucks|donations?|tips?)$/i, 'donations'],
];

// "5 subs: x", "5 Subs - x", "• 1,000 subs → x", "$50: x", "5: x", "5 subs = x", "5) x"
const LINE = /^\s*(?:[-*•·>]+\s*)?(\$)?\s*(\d[\d,.]*)\s*(k)?\s*([a-z][a-z ]{0,14}?)?\s*(?::|-|–|—|=|→|->|\)|\|)\s*(.+?)\s*$/i;

function parseGoalList(text) {
  const goals = [];
  let title = '';
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    const m = LINE.exec(line);
    let metric = null;
    if (m) {
      const unit = (m[4] || '').trim();
      metric = m[1] ? 'donations' : unit ? (UNITS.find(([re]) => re.test(unit)) || [])[1] || null : 'subs';
    }
    if (!m || !metric) {
      if (!title && !goals.length) title = line.replace(/[:\s]+$/, '').slice(0, 60);
      continue;
    }
    let target = Number(m[2].replace(/,/g, ''));
    if (m[3]) target *= 1000;
    if (!(target > 0)) continue;
    goals.push({ target, metric, title: m[5].slice(0, 100) });
  }
  goals.sort((a, b) => a.target - b.target);
  return { title, goals };
}

module.exports = { parseGoalList };
