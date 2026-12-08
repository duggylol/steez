'use strict';
// How the "Sub goal list" overlay looks. Saved in subathon settings.goalList.style and sent to
// the overlay with the public state, so every copy of the overlay in OBS follows it live.

const GOAL_STYLE_DEFAULTS = {
  look: 'clean', // clean = no background, just text · card = rounded dark panel
  align: 'left', // left · center · right
  font: 'outfit', // outfit · fraunces · system · mono · impact
  size: 100, // % scale
  text: '#ffffff',
  accent: '#a970ff',
  accent2: '#00e5ff',
  done: '#3ddc97',
  cardColor: '#121218',
  cardOpacity: 88, // %
  shadow: 'soft', // none · soft · strong · outline
  barHeight: 8, // px at 100%
  upper: true, // UPPERCASE heading
  showTitle: true,
  showCount: true,
  showBar: true,
  showToGo: true,
  showDone: true,
  showMore: true,
  celebrate: true,
  next: 3, // upcoming goals listed under the next one
};

const pick = (v, list, d) => (list.includes(v) ? v : d);
const hex = (v, d) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : d);
const int = (v, d, min, max) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
const flag = (v, d) => (typeof v === 'boolean' ? v : d);

/** Merge an edit (any subset of fields) over the current style, keeping only valid values. */
function cleanGoalStyle(input, current) {
  const D = GOAL_STYLE_DEFAULTS;
  const c = { ...D, ...(current || {}) };
  const i = input && typeof input === 'object' ? input : {};
  return {
    look: pick(i.look, ['clean', 'card'], c.look),
    align: pick(i.align, ['left', 'center', 'right'], c.align),
    font: pick(i.font, ['outfit', 'fraunces', 'system', 'mono', 'impact'], c.font),
    size: int(i.size, c.size, 50, 200),
    text: hex(i.text, c.text),
    accent: hex(i.accent, c.accent),
    accent2: hex(i.accent2, c.accent2),
    done: hex(i.done, c.done),
    cardColor: hex(i.cardColor, c.cardColor),
    cardOpacity: int(i.cardOpacity, c.cardOpacity, 0, 100),
    shadow: pick(i.shadow, ['none', 'soft', 'strong', 'outline'], c.shadow),
    barHeight: int(i.barHeight, c.barHeight, 2, 24),
    upper: flag(i.upper, c.upper),
    showTitle: flag(i.showTitle, c.showTitle),
    showCount: flag(i.showCount, c.showCount),
    showBar: flag(i.showBar, c.showBar),
    showToGo: flag(i.showToGo, c.showToGo),
    showDone: flag(i.showDone, c.showDone),
    showMore: flag(i.showMore, c.showMore),
    celebrate: flag(i.celebrate, c.celebrate),
    next: int(i.next, c.next, 0, 10),
  };
}

module.exports = { GOAL_STYLE_DEFAULTS, cleanGoalStyle };
