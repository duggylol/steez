// Computer Control: plain helpers shared by the page and the rule editor —
// readable sentences for rules, presets, defaults, and key-name mapping.

export const fmt = (n) => Number(n || 0).toLocaleString();
export const newId = () => (crypto?.randomUUID ? crypto.randomUUID() : `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
const secs = (ms) => {
  const s = Math.round((Number(ms) || 0) / 100) / 10;
  return `${s} s`;
};

// ─── Triggers ───────────────────────────────────────────────
export const TRIGGERS = [
  { id: 'likes', label: 'Likes', emoji: '❤️' },
  { id: 'gift', label: 'Gift', emoji: '🎁' },
  { id: 'coins', label: 'Coins', emoji: '💰' },
  { id: 'follow', label: 'Follow', emoji: '➕' },
  { id: 'share', label: 'Share', emoji: '🔁' },
  { id: 'subscribe', label: 'Subscribe', emoji: '⭐' },
  { id: 'chat', label: 'Chat command', emoji: '💬' },
];
export const triggerEmoji = (t) => TRIGGERS.find((x) => x.id === t?.type)?.emoji || '⚡';

export const blankTrigger = (over = {}) => ({ type: 'likes', every: 1000, once: false, gift: '', minCoins: 0, perGift: true, command: '', ...over });

export function triggerText(t = {}) {
  switch (t.type) {
    case 'likes':
      return t.once ? `When likes reach ${fmt(t.every)}` : `Every ${fmt(t.every)} likes`;
    case 'gift': {
      let s = t.gift ? `${t.gift} gift` : 'Any gift';
      if (t.minCoins > 0) s += ` worth ${fmt(t.minCoins)}+ coins`;
      return s;
    }
    case 'coins':
      return `Any gift worth ${fmt(t.minCoins)}+ coins`;
    case 'follow':
      return 'New follower';
    case 'share':
      return 'Someone shares the LIVE';
    case 'subscribe':
      return 'New subscriber';
    case 'chat':
      return t.command ? `Chat says “${t.command}”` : 'Chat command';
    default:
      return 'Something happens';
  }
}

// ─── Steps ──────────────────────────────────────────────────
export const STEP_TYPES = [
  { id: 'key', label: 'Press a key', emoji: '⌨️' },
  { id: 'type', label: 'Type text', emoji: '✏️' },
  { id: 'click', label: 'Mouse click', emoji: '🖱️' },
  { id: 'move', label: 'Turn / move mouse', emoji: '↔️' },
  { id: 'shake', label: 'Shake mouse', emoji: '〰️' },
  { id: 'scroll', label: 'Scroll', emoji: '🔃' },
  { id: 'wait', label: 'Wait', emoji: '⏱️' },
  { id: 'close', label: 'Close a program', emoji: '⛔' },
  { id: 'open', label: 'Open program / site', emoji: '🚀' },
];
export const stepMeta = (type) => STEP_TYPES.find((s) => s.id === type) || { label: type, emoji: '•' };

export function blankStep(type, gameExe = '') {
  switch (type) {
    case 'key':
      return { type, keys: '', holdMs: 0, repeat: 1, delayMs: 100 };
    case 'type':
      return { type, text: '' };
    case 'click':
      return { type, button: 'left', holdMs: 0, repeat: 1, delayMs: 100 };
    case 'move':
      return { type, dx: 500, dy: 0, durationMs: 300 };
    case 'shake':
      return { type, durationMs: 1500, strength: 40 };
    case 'scroll':
      return { type, amount: -3 };
    case 'wait':
      return { type, ms: 500 };
    case 'close':
      return { type, exe: gameExe, force: false };
    case 'open':
      return { type, target: '' };
    default:
      return { type };
  }
}

/** A friendly name for a program: its window title if we know it, else a cleaned-up exe name. */
export function programName(exe, processes = [], knownTitle = '') {
  if (!exe) return '';
  const p = processes.find((x) => x.exe?.toLowerCase() === exe.toLowerCase());
  if (p?.title) return p.title.trim();
  if (knownTitle) return knownTitle;
  const base = exe.replace(/\.exe$/i, '');
  const first = base.split(/[-_ ]/)[0].replace(/(Client|Launcher|Game)$/i, '');
  return first || base;
}

const shortTarget = (t = '') => {
  if (!t) return 'something';
  if (/^https?:\/\//i.test(t)) return t.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '').slice(0, 40);
  return t.split(/[\\/]/).pop();
};

export function stepText(s = {}, names = (e) => e) {
  const times = (n) => (n > 1 ? ` ×${n}` : '');
  const hold = (ms) => (ms > 0 ? ` (hold ${secs(ms)})` : '');
  switch (s.type) {
    case 'key':
      return s.keys ? `press ${prettyKeys(s.keys)}${hold(s.holdMs)}${times(s.repeat)}` : 'press a key';
    case 'type':
      return s.text ? `type “${s.text}”` : 'type text';
    case 'click':
      return `${s.button || 'left'} click${hold(s.holdMs)}${times(s.repeat)}`;
    case 'move': {
      const dx = Number(s.dx) || 0;
      const dy = Number(s.dy) || 0;
      const parts = [];
      if (dx) parts.push(`${Math.abs(dx)} ${dx > 0 ? 'right' : 'left'}`);
      if (dy) parts.push(`${Math.abs(dy)} ${dy > 0 ? 'down' : 'up'}`);
      return parts.length ? `turn the camera ${parts.join(', ')}` : 'move the mouse';
    }
    case 'shake':
      return `shake the aim for ${secs(s.durationMs)}`;
    case 'scroll': {
      const a = Number(s.amount) || 0;
      return `scroll ${a > 0 ? 'up' : 'down'} ${Math.abs(a)}`;
    }
    case 'wait':
      return `wait ${secs(s.ms)}`;
    case 'close':
      return s.exe ? `${s.force ? 'force-close' : 'close'} ${names(s.exe)}` : 'close a program';
    case 'open':
      return `open ${shortTarget(s.target)}`;
    default:
      return s.type || 'do something';
  }
}

export function stepsText(steps = [], names, max = 3) {
  if (!steps.length) return 'do nothing yet';
  const shown = steps.slice(0, max).map((s) => stepText(s, names));
  const more = steps.length - shown.length;
  return shown.join(', then ') + (more > 0 ? ` +${more} more` : '');
}

// ─── Keys ───────────────────────────────────────────────────
export const MOD_ORDER = ['ctrl', 'shift', 'alt', 'win'];
const MOD_CODES = { ShiftLeft: 'shift', ShiftRight: 'shift', ControlLeft: 'ctrl', ControlRight: 'ctrl', AltLeft: 'alt', AltRight: 'alt', MetaLeft: 'win', MetaRight: 'win', OSLeft: 'win', OSRight: 'win' };
const CODE_NAMES = {
  Escape: 'esc', Tab: 'tab', Enter: 'enter', NumpadEnter: 'enter', Space: 'space', Backspace: 'backspace', Delete: 'delete', Insert: 'insert',
  Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  CapsLock: 'capslock', Minus: 'minus', Equal: 'equals', Comma: 'comma', Period: 'period', Slash: 'slash', Semicolon: 'semicolon', Quote: 'quote',
  Backslash: 'backslash', IntlBackslash: 'backslash', BracketLeft: 'bracketleft', BracketRight: 'bracketright', Backquote: 'backtick',
  PrintScreen: 'printscreen', Pause: 'pause',
};

const KEY_FALLBACK = { Control: 'ctrl', Shift: 'shift', Alt: 'alt', Meta: 'win', OS: 'win', Escape: 'esc', Esc: 'esc', ' ': 'space', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

/** KeyboardEvent.code (or .key when code is missing) → engine key name ('' if unsupported). */
export function codeToName(code = '', key = '') {
  if (!code && key) {
    if (KEY_FALLBACK[key]) return KEY_FALLBACK[key];
    if (/^[a-z0-9]$/i.test(key)) return key.toLowerCase();
    if (/^F\d{1,2}$/.test(key)) return key.toLowerCase();
    return CODE_NAMES[key] || '';
  }
  if (MOD_CODES[code]) return MOD_CODES[code];
  if (CODE_NAMES[code]) return CODE_NAMES[code];
  let m = code.match(/^Key([A-Z])$/);
  if (m) return m[1].toLowerCase();
  m = code.match(/^Digit(\d)$/);
  if (m) return m[1];
  m = code.match(/^Numpad(\d)$/);
  if (m) return `numpad${m[1]}`;
  m = code.match(/^F(\d{1,2})$/);
  if (m && +m[1] >= 1 && +m[1] <= 24) return `f${m[1]}`;
  return '';
}
export const isModName = (n) => MOD_ORDER.includes(n);

/** Every key name the engine accepts. */
export const KEY_NAMES = new Set([
  ...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''),
  ...Array.from({ length: 24 }, (_, i) => `f${i + 1}`),
  ...Array.from({ length: 10 }, (_, i) => `numpad${i}`),
  'esc', 'tab', 'enter', 'space', 'backspace', 'delete', 'insert', 'home', 'end', 'pageup', 'pagedown', 'up', 'down', 'left', 'right',
  'shift', 'ctrl', 'alt', 'win', 'capslock', 'minus', 'equals', 'comma', 'period', 'slash', 'semicolon', 'quote', 'backslash',
  'bracketleft', 'bracketright', 'backtick', 'printscreen', 'pause',
]);
const ALIASES = { escape: 'esc', control: 'ctrl', return: 'enter', del: 'delete', ins: 'insert', pgup: 'pageup', pgdn: 'pagedown', spacebar: 'space', windows: 'win', meta: 'win', super: 'win', '-': 'minus', '=': 'equals', ',': 'comma', '.': 'period', '/': 'slash', ';': 'semicolon', "'": 'quote', '\\': 'backslash', '[': 'bracketleft', ']': 'bracketright', '`': 'backtick', prtsc: 'printscreen' };

/** Tidy a typed combo ("Ctrl + S" → "ctrl+s"); returns { keys, bad: [unknown names] }. */
export function normalizeKeys(text = '') {
  const parts = String(text)
    .toLowerCase()
    .split('+')
    .map((p) => p.trim().replace(/\s+/g, ''))
    .filter(Boolean)
    .map((p) => ALIASES[p] || p);
  const bad = parts.filter((p) => !KEY_NAMES.has(p));
  const mods = MOD_ORDER.filter((m) => parts.includes(m));
  const rest = parts.filter((p) => !isModName(p));
  return { keys: [...mods, ...rest].join('+'), bad };
}

export const joinCombo = (mods, key) => [...MOD_ORDER.filter((m) => mods.includes(m)), ...(key && !isModName(key) ? [key] : [])].join('+');

const PRETTY = {
  esc: 'Esc', tab: 'Tab', enter: 'Enter', space: 'Space', backspace: 'Backspace', delete: 'Delete', insert: 'Insert', home: 'Home', end: 'End',
  pageup: 'Page Up', pagedown: 'Page Down', up: 'Up arrow', down: 'Down arrow', left: 'Left arrow', right: 'Right arrow', shift: 'Shift', ctrl: 'Ctrl',
  alt: 'Alt', win: 'Win', capslock: 'Caps Lock', minus: '-', equals: '=', comma: ',', period: '.', slash: '/', semicolon: ';', quote: "'",
  backslash: '\\', bracketleft: '[', bracketright: ']', backtick: '`', printscreen: 'Print Screen', pause: 'Pause',
};
export const prettyKey = (n) => PRETTY[n] || (/^numpad\d$/.test(n) ? `Num ${n.slice(6)}` : /^f\d+$/.test(n) ? n.toUpperCase() : n.length === 1 ? n.toUpperCase() : n);
export const prettyKeys = (combo = '') => combo.split('+').filter(Boolean).map(prettyKey).join('+');

// Engine names → Electron accelerator names (the panic shortcut is a global shortcut).
const ACCEL = {
  ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', win: 'Super', esc: 'Esc', tab: 'Tab', enter: 'Enter', space: 'Space', backspace: 'Backspace',
  delete: 'Delete', insert: 'Insert', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', up: 'Up', down: 'Down', left: 'Left',
  right: 'Right', capslock: 'Capslock', minus: '-', equals: '=', comma: ',', period: '.', slash: '/', semicolon: ';', quote: "'", backslash: '\\',
  bracketleft: '[', bracketright: ']', backtick: '`', printscreen: 'PrintScreen', pause: 'Pause',
};
export const toAccel = (combo = '') =>
  combo
    .split('+')
    .filter(Boolean)
    .map((n) => ACCEL[n] || (/^numpad\d$/.test(n) ? `num${n.slice(6)}` : n.toUpperCase()))
    .join('+');

// ─── Presets ────────────────────────────────────────────────
const key = (keys, extra = {}) => ({ ...blankStep('key'), keys, ...extra });

export function presets(gameExe = '') {
  return [
    { emoji: '⏸️', name: 'Pause menu', desc: 'Every 1,000 likes, press Esc.', trigger: { type: 'likes', every: 1000 }, cooldownSeconds: 10, steps: [key('esc')] },
    { emoji: '🔫', name: 'Drop weapon', desc: 'A Rose makes you drop what you hold (G).', trigger: { type: 'gift', gift: 'Rose' }, cooldownSeconds: 5, steps: [key('g')] },
    { emoji: '🦘', name: 'Jump', desc: 'Every new follower makes you jump.', trigger: { type: 'follow' }, cooldownSeconds: 3, steps: [key('space')] },
    { emoji: '🧎', name: 'Crouch', desc: 'Each share makes you crouch (Ctrl).', trigger: { type: 'share' }, cooldownSeconds: 5, steps: [key('ctrl')] },
    { emoji: '🏃', name: 'Sprint', desc: 'Every 500 likes, sprint for 2 seconds (hold Shift).', trigger: { type: 'likes', every: 500 }, cooldownSeconds: 5, steps: [key('shift', { holdMs: 2000 })] },
    { emoji: '🔀', name: 'Switch weapon', desc: 'Chat types !swap to scroll to the next weapon.', trigger: { type: 'chat', command: '!swap' }, cooldownSeconds: 5, steps: [{ type: 'scroll', amount: -1 }] },
    { emoji: '🔄', name: 'Reload', desc: 'Chat types !reload to reload (R).', trigger: { type: 'chat', command: '!reload' }, cooldownSeconds: 10, steps: [key('r')] },
    { emoji: '🌀', name: 'Spin camera', desc: 'A Finger Heart spins your view around.', trigger: { type: 'gift', gift: 'Finger Heart' }, cooldownSeconds: 10, steps: [{ ...blankStep('move'), dx: 2000, dy: 0, durationMs: 600 }] },
    { emoji: '💫', name: 'Shake aim', desc: 'Any gift worth 100+ coins shakes your aim.', trigger: { type: 'coins', minCoins: 100 }, cooldownSeconds: 10, steps: [{ ...blankStep('shake'), durationMs: 1500, strength: 40 }] },
    { emoji: '🖱️', name: 'Spam click', desc: 'A Doughnut fires 10 quick left clicks.', trigger: { type: 'gift', gift: 'Doughnut' }, cooldownSeconds: 10, steps: [{ ...blankStep('click'), repeat: 10, delayMs: 80 }] },
    { emoji: '💃', name: 'Emote', desc: 'New subscribers make you emote (B).', trigger: { type: 'subscribe' }, cooldownSeconds: 10, steps: [key('b')] },
    { emoji: '💬', name: 'Type in game chat', desc: 'A GG gift types “gg” in the game chat.', trigger: { type: 'gift', gift: 'GG' }, cooldownSeconds: 15, steps: [key('enter'), { type: 'type', text: 'gg' }, key('enter')] },
    { emoji: '💥', name: 'Alt+F4 the game', desc: 'A Universe gift presses Alt+F4.', trigger: { type: 'gift', gift: 'Universe' }, cooldownSeconds: 60, steps: [key('alt+f4')] },
    { emoji: '⛔', name: 'Close the game', desc: 'A Galaxy gift closes your game.', trigger: { type: 'gift', gift: 'Galaxy' }, cooldownSeconds: 60, steps: [blankStep('close', gameExe)] },
    { emoji: '🌐', name: 'Open a website', desc: 'At 10,000 likes, open a page you pick.', trigger: { type: 'likes', every: 10000, once: true }, cooldownSeconds: 30, onlyInGame: false, steps: [{ type: 'open', target: 'https://' }] },
  ];
}

export function ruleFromPreset(p) {
  return {
    id: newId(),
    name: p.name,
    enabled: true,
    trigger: blankTrigger(p.trigger),
    cooldownSeconds: p.cooldownSeconds ?? 10,
    onlyInGame: p.onlyInGame ?? true,
    steps: p.steps.map((s) => ({ ...s })),
  };
}

export const blankRule = () => ({ id: newId(), name: '', enabled: true, trigger: blankTrigger(), cooldownSeconds: 10, onlyInGame: true, steps: [] });

/** What's missing before a rule can be saved (plain words). */
export function ruleProblems(r) {
  const out = [];
  if (!r.name?.trim()) out.push('Give the rule a name.');
  const t = r.trigger || {};
  if (t.type === 'likes' && !(t.every > 0)) out.push('Set how many likes.');
  if (t.type === 'coins' && !(t.minCoins > 0)) out.push('Set how many coins.');
  if (t.type === 'chat' && !t.command?.trim()) out.push('Type the chat command.');
  if (!r.steps?.length) out.push('Add at least one step.');
  r.steps?.forEach((s, i) => {
    const n = `Step ${i + 1}`;
    if (s.type === 'key' && !s.keys) out.push(`${n}: pick a key.`);
    if (s.type === 'type' && !s.text) out.push(`${n}: type the text.`);
    if (s.type === 'close' && !s.exe) out.push(`${n}: pick the program to close.`);
    if (s.type === 'open' && !(s.target || '').replace(/^https?:\/\/$/i, '').trim()) out.push(`${n}: enter what to open.`);
  });
  return out;
}
