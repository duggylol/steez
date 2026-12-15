// Computer Control: the rule editor (modal) and its inputs — key capture, number fields
// shown in seconds, the gift picker with forgiving search, and the step builder.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Toggle, Seg, Modal, Icon, toast } from '../../ui.jsx';
import {
  TRIGGERS, STEP_TYPES, stepMeta, blankStep, blankTrigger, triggerText, stepText, triggerEmoji, ruleProblems,
  codeToName, isModName, joinCombo, prettyKey, normalizeKeys, toAccel, programName,
} from './rules.js';

// ─── Number field (optionally shown in seconds, stored in ms) ───
/** `lazy`: only report the value when the field loses focus (for settings saved straight away). */
export function Num({ value, onChange, min = 0, max = 1e9, ms = false, suffix, width = 84, step, lazy = false }) {
  const toShown = (v) => (ms ? String(Math.round((Number(v) || 0) / 100) / 10) : String(v ?? ''));
  const [txt, setTxt] = useState(toShown(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setTxt(toShown(value));
  }, [value]);
  const parse = (t) => {
    const n = Number(String(t).replace(',', '.'));
    if (!Number.isFinite(n) || t === '' || t === '-') return null;
    const v = ms ? Math.round(n * 1000) : Math.round(n);
    return Math.min(max, Math.max(min, v));
  };
  return (
    <span className="ctl-num" style={{ width }}>
      <input
        inputMode="decimal"
        value={txt}
        step={step}
        onFocus={() => (focused.current = true)}
        onChange={(e) => {
          setTxt(e.target.value);
          const v = parse(e.target.value);
          if (v != null && !lazy) onChange(v);
        }}
        onBlur={() => {
          focused.current = false;
          const v = parse(txt);
          if (v == null) setTxt(toShown(value));
          else {
            onChange(v);
            setTxt(toShown(v));
          }
        }}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
      {(suffix || ms) && <i>{suffix || 's'}</i>}
    </span>
  );
}

// ─── Key capture ────────────────────────────────────────────
/**
 * Click, then press a key or combo. Works for Esc and lone modifiers (Ctrl alone is caught
 * when it's released). `accel` stores Electron-style names ("Ctrl+Shift+End") instead of the
 * engine's ("ctrl+shift+end").
 */
export function KeyInput({ value, onChange, accel = false, placeholder = 'Click, then press a key' }) {
  const [listening, setListening] = useState(false);
  const [held, setHeld] = useState([]);
  const [typing, setTyping] = useState(false);
  const [txt, setTxt] = useState('');
  const btn = useRef(null);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;

  useEffect(() => {
    if (!listening) return;
    let mods = new Set();
    let peak = [];
    let done = false;
    const finish = (combo) => {
      done = true;
      setListening(false);
      setHeld([]);
      btn.current?.blur(); // so the Space key-up can't click the button again
      if (combo) changeRef.current(accel ? toAccel(combo) : combo);
    };
    const down = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      const n = codeToName(e.code, e.key);
      if (!n && !e.code && !e.key) return;
      if (!n) return toast(`That key (${e.key || e.code}) can't be pressed by Steez — try another.`, { error: true });
      if (isModName(n)) {
        mods.add(n);
        if (mods.size >= peak.length) peak = [...mods];
        setHeld([...mods]);
        return;
      }
      if (e.ctrlKey) mods.add('ctrl');
      if (e.shiftKey) mods.add('shift');
      if (e.altKey) mods.add('alt');
      if (e.metaKey) mods.add('win');
      finish(joinCombo([...mods], n));
    };
    const up = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (done) return;
      const n = codeToName(e.code, e.key);
      // Print Screen only sends a key-up on Windows.
      if (n && !isModName(n)) return finish(joinCombo([...mods], n));
      if (n && isModName(n)) finish(joinCombo(peak, ''));
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
    };
  }, [listening, accel]);

  const tokens = (value || '').split('+').filter(Boolean);
  if (typing)
    return (
      <span className="ctl-keyinput">
        <input
          autoFocus
          className="mono"
          value={txt}
          placeholder="e.g. ctrl+shift+s"
          onChange={(e) => setTxt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              e.stopPropagation();
              setTyping(false);
            }
          }}
          onBlur={() => {
            setTyping(false);
            const { keys, bad } = normalizeKeys(txt);
            if (bad.length) return toast(`Unknown key name: ${bad.join(', ')}`, { error: true });
            if (keys) onChange(accel ? toAccel(keys) : keys);
          }}
        />
      </span>
    );
  return (
    <span className="ctl-keyinput">
      <button
        ref={btn}
        type="button"
        className={`ctl-keycap-btn ${listening ? 'listening' : ''}`}
        onClick={() => setListening(!listening)}
        onBlur={() => setListening(false)}
        title="Click, then press the key or combo"
      >
        {listening ? (
          held.length ? (
            <>
              {held.map((m) => (
                <kbd key={m}>{prettyKey(m)}</kbd>
              ))}
              <span className="faint">+ …</span>
            </>
          ) : (
            <span className="ctl-listen">Press a key… (Esc works too)</span>
          )
        ) : tokens.length ? (
          tokens.map((t, i) => <kbd key={i}>{accel ? t : prettyKey(t)}</kbd>)
        ) : (
          <span className="faint">{placeholder}</span>
        )}
      </button>
      <button
        type="button"
        className="ghost icon ctl-typekeys"
        title="Type the key names instead"
        onClick={() => {
          setTxt(value || '');
          setTyping(true);
        }}
      >
        <Icon name="terminal" />
      </button>
    </span>
  );
}

// ─── Gift picker ────────────────────────────────────────────
const COMMON_GIFTS = ['Rose', 'TikTok', 'GG', 'Ice Cream Cone', 'Heart Me', 'Finger Heart', 'Doughnut', 'Hand Hearts', 'Corgi', 'Money Gun', 'Galaxy', 'Lion', 'Universe'];
const norm = (s = '') => s.toLowerCase().replace(/[^a-z0-9]/g, '');
function score(name, q) {
  const n = norm(name);
  if (!q) return 1;
  if (n.startsWith(q)) return 3;
  if (n.includes(q)) return 2;
  let i = 0;
  for (const c of n) if (c === q[i]) i++;
  return i === q.length ? 1 : 0;
}

function GiftPicker({ value, onChange, gifts = [] }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState(value || '');
  const [typed, setTyped] = useState(false); // filter only after the user types
  useEffect(() => setQ(value || ''), [value]);
  const all = useMemo(() => {
    const seen = new Map(gifts.map((g) => [norm(g.name), g]));
    COMMON_GIFTS.forEach((n) => !seen.has(norm(n)) && seen.set(norm(n), { name: n }));
    return [...seen.values()];
  }, [gifts]);
  const nq = norm(q);
  const list = all
    .map((g) => ({ g, s: score(g.name, typed ? nq : '') }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || (a.g.diamonds ?? 1e9) - (b.g.diamonds ?? 1e9))
    .slice(0, 40)
    .map((x) => x.g);
  const pick = (name) => {
    onChange(name);
    setQ(name);
    setTyped(false);
    setOpen(false);
  };
  const current = all.find((g) => norm(g.name) === norm(value));
  return (
    <div className="ctl-giftpick">
      <div className="ctl-giftpick-input">
        {current?.image ? <img src={current.image} alt="" /> : <span className="ctl-gift-ph">🎁</span>}
        <input
          value={q}
          placeholder="Any gift — or type a gift name"
          onFocus={() => {
            setTyped(false);
            setOpen(true);
          }}
          onChange={(e) => {
            setQ(e.target.value);
            setTyped(true);
            onChange(e.target.value.trim());
            setOpen(true);
          }}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && list[0] && nq && typed) pick(list[0].name);
            if (e.key === 'Escape' && open) {
              e.stopPropagation();
              setOpen(false);
            }
          }}
        />
        {value && (
          <button type="button" className="ghost icon" title="Any gift" onClick={() => pick('')}>
            <Icon name="x" />
          </button>
        )}
      </div>
      {open && (
        <div className="ctl-giftlist" onMouseDown={(e) => e.preventDefault()}>
          <div className={`ctl-giftopt ${!value ? 'sel' : ''}`} onClick={() => pick('')}>
            <span className="ctl-gift-ph">✨</span>
            <span className="grow">Any gift</span>
          </div>
          {list.map((g) => (
            <div key={g.name} className={`ctl-giftopt ${norm(g.name) === norm(value) ? 'sel' : ''}`} onClick={() => pick(g.name)}>
              {g.image ? <img src={g.image} alt="" /> : <span className="ctl-gift-ph">🎁</span>}
              <span className="grow">{g.name}</span>
              {g.diamonds != null && <span className="faint small">{g.diamonds.toLocaleString()} coins</span>}
            </div>
          ))}
          {!list.length && <div className="faint small" style={{ padding: '8px 10px' }}>No match — “{q}” will be used as typed.</div>}
          {!gifts.length && <div className="faint small ctl-giftnote">More gifts (with pictures) show up here once people send them on your LIVE.</div>}
        </div>
      )}
    </div>
  );
}

// ─── Small labelled control for the editor ──────────────────
const F = ({ label, children, help, grow }) => (
  <div className={`ctl-f ${grow ? 'grow' : ''}`}>
    <span>{label}</span>
    {children}
    {help && <em>{help}</em>}
  </div>
);

// ─── One step row ───────────────────────────────────────────
function StepFields({ step, set, processes, gameExe }) {
  const s = step;
  switch (s.type) {
    case 'key':
    case 'click':
      return (
        <>
          {s.type === 'key' ? (
            <F label="Key or combo" grow>
              <KeyInput value={s.keys} onChange={(keys) => set({ keys })} />
            </F>
          ) : (
            <F label="Button">
              <Seg options={['left', 'right', 'middle'].map((b) => ({ id: b, label: b[0].toUpperCase() + b.slice(1) }))} value={s.button || 'left'} onChange={(button) => set({ button })} />
            </F>
          )}
          <F label="Hold for">
            <Num ms value={s.holdMs} max={60000} onChange={(holdMs) => set({ holdMs })} />
          </F>
          <F label="Times">
            <Num value={s.repeat} min={1} max={100} width={70} onChange={(repeat) => set({ repeat })} />
          </F>
          {s.repeat > 1 && (
            <F label="Gap between">
              <Num ms value={s.delayMs} max={10000} onChange={(delayMs) => set({ delayMs })} />
            </F>
          )}
        </>
      );
    case 'type':
      return (
        <F label="Text to type" grow>
          <input value={s.text || ''} placeholder="gg" onChange={(e) => set({ text: e.target.value })} />
        </F>
      );
    case 'move':
      return (
        <>
          <F label="Right (−left)" help="pixels">
            <Num value={s.dx} min={-20000} max={20000} width={96} onChange={(dx) => set({ dx })} />
          </F>
          <F label="Down (−up)" help="pixels">
            <Num value={s.dy} min={-20000} max={20000} width={96} onChange={(dy) => set({ dy })} />
          </F>
          <F label="Over">
            <Num ms value={s.durationMs} max={10000} onChange={(durationMs) => set({ durationMs })} />
          </F>
          <div className="ctl-quick">
            {[
              ['↺ Spin', { dx: -2000, dy: 0 }],
              ['↻ Spin', { dx: 2000, dy: 0 }],
              ['Look up', { dx: 0, dy: -400 }],
              ['Look down', { dx: 0, dy: 400 }],
            ].map(([l, v]) => (
              <button key={l} type="button" className="sm ghost" onClick={() => set(v)}>
                {l}
              </button>
            ))}
          </div>
        </>
      );
    case 'shake':
      return (
        <>
          <F label="For">
            <Num ms value={s.durationMs} max={20000} onChange={(durationMs) => set({ durationMs })} />
          </F>
          <F label="Strength" help="pixels">
            <Num value={s.strength} min={1} max={500} onChange={(strength) => set({ strength })} />
          </F>
        </>
      );
    case 'scroll':
      return (
        <F label="Notches" help="+ scrolls up, − scrolls down">
          <Num value={s.amount} min={-50} max={50} onChange={(amount) => set({ amount })} />
        </F>
      );
    case 'wait':
      return (
        <F label="Wait for">
          <Num ms value={s.ms} max={60000} onChange={(ms) => set({ ms })} />
        </F>
      );
    case 'close': {
      const known = processes.some((p) => p.exe === s.exe);
      return (
        <>
          <F label="Program" grow>
            <select value={known || !s.exe ? s.exe || '' : '__custom'} onChange={(e) => e.target.value !== '__custom' && set({ exe: e.target.value })}>
              <option value="">Pick a program…</option>
              {gameExe && !processes.some((p) => p.exe === gameExe) && <option value={gameExe}>Your game — {gameExe}</option>}
              {processes.map((p) => (
                <option key={p.exe} value={p.exe}>
                  {p.exe === gameExe ? 'Your game — ' : ''}
                  {p.title || p.exe} ({p.exe})
                </option>
              ))}
              {s.exe && !known && s.exe !== gameExe && <option value="__custom">{s.exe}</option>}
            </select>
          </F>
          <F label="…or program file name">
            <input className="mono" style={{ width: 200 }} value={s.exe || ''} placeholder="game.exe" onChange={(e) => set({ exe: e.target.value.trim() })} />
          </F>
          <label className="ctl-f ctl-f-toggle">
            <span>Force close</span>
            <Toggle value={!!s.force} onChange={(force) => set({ force })} />
          </label>
        </>
      );
    }
    case 'open':
      return (
        <F label="Website or program" grow help="A web address (https://…) or the full path to a program">
          <input className="mono" value={s.target || ''} placeholder="https://… or C:\Games\app.exe" onChange={(e) => set({ target: e.target.value })} />
        </F>
      );
    default:
      return null;
  }
}

// ─── The editor modal ───────────────────────────────────────
let keySeq = 0;
const withKeys = (r) => ({ ...r, trigger: blankTrigger(r.trigger), steps: (r.steps || []).map((s) => ({ ...blankStep(s.type), ...s, _k: ++keySeq })) });
const strip = (r) => ({ ...r, name: r.name.trim(), steps: r.steps.map(({ _k, ...s }) => s) });

export function RuleEditor({ rule, isNew, gifts, processes, gameExe, gameTitle, onSave, onClose, onTest }) {
  const [draft, setDraft] = useState(() => withKeys(rule));
  const [initial] = useState(() => JSON.stringify(strip(withKeys(rule))));
  const [discard, setDiscard] = useState(false);
  const [adding, setAdding] = useState(false);
  const t = draft.trigger;
  const setT = (p) => setDraft((d) => ({ ...d, trigger: { ...d.trigger, ...p } }));
  const setStep = (i, p) => setDraft((d) => ({ ...d, steps: d.steps.map((s, j) => (j === i ? { ...s, ...p } : s)) }));
  const move = (i, dir) =>
    setDraft((d) => {
      const steps = [...d.steps];
      const j = i + dir;
      if (j < 0 || j >= steps.length) return d;
      [steps[i], steps[j]] = [steps[j], steps[i]];
      return { ...d, steps };
    });
  const remove = (i) => setDraft((d) => ({ ...d, steps: d.steps.filter((_, j) => j !== i) }));
  const add = (type) => {
    setDraft((d) => ({ ...d, steps: [...d.steps, { ...blankStep(type, gameExe), _k: ++keySeq }] }));
    setAdding(false);
  };

  const names = (exe) => programName(exe, processes, exe === gameExe ? gameTitle : '');
  const problems = ruleProblems(draft);
  const dirty = JSON.stringify(strip(draft)) !== initial;
  const close = () => (dirty ? setDiscard(true) : onClose());

  return (
    <Modal onClose={discard ? undefined : close} width="min(860px, 95vw)">
      <div className="ctl-ed-head">
        <h3>{isNew ? 'New rule' : 'Edit rule'}</h3>
        <button className="ghost icon" onClick={close} title="Close">
          <Icon name="x" />
        </button>
      </div>

      {/* Live sentence */}
      <div className={`ctl-preview ${draft.enabled ? '' : 'off'}`}>
        <span className="ctl-preview-emoji">{triggerEmoji(t)}</span>
        <div className="grow">
          <div className="ctl-sentence">
            <span className="ctl-when">{triggerText(t)}</span>
            <span className="ctl-arrow">→</span>
            <span className="ctl-do">{draft.steps.length ? draft.steps.map((s) => stepText(s, names)).join(', then ') : 'add a step below'}</span>
          </div>
          <div className="faint small">
            {draft.cooldownSeconds > 0 ? `At most once every ${draft.cooldownSeconds} s` : 'No cooldown'}
            {draft.onlyInGame ? ` · only while ${gameExe ? names(gameExe) : 'your game'} is in front` : ' · runs whatever is in front'}
            {(t.type === 'gift' || t.type === 'coins') && (t.perGift ? ' · once per gift in a combo' : ' · once per combo')}
          </div>
        </div>
      </div>

      <div className="ctl-ed-grid">
        <F label="Name" grow>
          <input value={draft.name} autoFocus={isNew && !draft.name} placeholder="e.g. Drop weapon" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </F>
        <F label="Cooldown" help="Wait before it can run again">
          <Num value={draft.cooldownSeconds} max={3600} suffix="s" onChange={(cooldownSeconds) => setDraft({ ...draft, cooldownSeconds })} />
        </F>
        <label className="ctl-f ctl-f-toggle">
          <span>Only in game</span>
          <Toggle value={!!draft.onlyInGame} onChange={(onlyInGame) => setDraft({ ...draft, onlyInGame })} />
        </label>
        <label className="ctl-f ctl-f-toggle">
          <span>Turned on</span>
          <Toggle value={!!draft.enabled} onChange={(enabled) => setDraft({ ...draft, enabled })} />
        </label>
      </div>
      {draft.onlyInGame && !gameExe && <div className="ctl-note warn">You haven't picked your game yet, so “only in game” rules won't run. Pick it in “Your game”.</div>}

      {/* Trigger */}
      <div className="ctl-section">
        <div className="ctl-section-t">When this happens on TikTok LIVE</div>
        <div className="ctl-trig-pick">
          {TRIGGERS.map((x) => (
            <button key={x.id} type="button" className={t.type === x.id ? 'active' : ''} onClick={() => setT({ type: x.id, ...(x.id === 'coins' && !(t.minCoins > 0) ? { minCoins: 100 } : {}) })}>
              <span>{x.emoji}</span>
              {x.label}
            </button>
          ))}
        </div>
        <div className="ctl-trig-fields">
          {t.type === 'likes' && (
            <>
              <F label={t.once ? 'When total likes reach' : 'Every'}>
                <Num value={t.every} min={1} max={1e9} width={120} suffix="likes" onChange={(every) => setT({ every })} />
              </F>
              <F label="How often">
                <Seg
                  options={[
                    { id: 'every', label: 'Every time' },
                    { id: 'once', label: 'Once per LIVE' },
                  ]}
                  value={t.once ? 'once' : 'every'}
                  onChange={(v) => setT({ once: v === 'once' })}
                />
              </F>
            </>
          )}
          {t.type === 'gift' && (
            <>
              <F label="Which gift" grow>
                <GiftPicker value={t.gift} gifts={gifts} onChange={(gift) => setT({ gift })} />
              </F>
              <F label="Only if worth at least" help="0 = any value">
                <Num value={t.minCoins} max={1e7} width={110} suffix="coins" onChange={(minCoins) => setT({ minCoins })} />
              </F>
            </>
          )}
          {t.type === 'coins' && (
            <F label="Any gift worth at least">
              <Num value={t.minCoins} min={1} max={1e7} width={120} suffix="coins" onChange={(minCoins) => setT({ minCoins })} />
            </F>
          )}
          {(t.type === 'gift' || t.type === 'coins') && (
            <label className="ctl-f ctl-f-toggle">
              <span>Run for each gift in a combo</span>
              <Toggle value={t.perGift !== false} onChange={(perGift) => setT({ perGift })} />
              <em>{t.perGift !== false ? 'A ×5 combo runs it 5 times' : 'A combo runs it once'}</em>
            </label>
          )}
          {t.type === 'chat' && (
            <F label="Message starts with" grow help="Capital letters don't matter">
              <input value={t.command} placeholder="!drop" onChange={(e) => setT({ command: e.target.value })} />
            </F>
          )}
          {['follow', 'share', 'subscribe'].includes(t.type) && (
            <div className="faint small ctl-trig-help">
              {t.type === 'follow' && 'Runs when someone new follows you during the LIVE.'}
              {t.type === 'share' && 'Runs when a viewer shares your LIVE.'}
              {t.type === 'subscribe' && 'Runs when someone subscribes to you.'} Use the cooldown so a wave of them doesn't spam your game.
            </div>
          )}
        </div>
      </div>

      {/* Steps */}
      <div className="ctl-section">
        <div className="ctl-section-t row">
          <span className="grow">Do this on your PC</span>
          {draft.steps.length > 0 && (
            <Button size="sm" icon="play" onClick={() => onTest(strip(draft).steps)}>
              Test these steps
            </Button>
          )}
        </div>
        {draft.steps.length === 0 && <div className="ctl-steps-empty">No steps yet — add one below. Steps run top to bottom.</div>}
        <div className="ctl-steps">
          {draft.steps.map((s, i) => (
            <div key={s._k} className="ctl-step">
              <div className="ctl-step-n">{i + 1}</div>
              <div className="ctl-step-body">
                <div className="ctl-step-t">
                  <span>{stepMeta(s.type).emoji}</span> {stepMeta(s.type).label}
                </div>
                <div className="ctl-step-fields">
                  <StepFields step={s} set={(p) => setStep(i, p)} processes={processes} gameExe={gameExe} />
                </div>
              </div>
              <div className="ctl-step-act">
                <button type="button" className="ghost icon" disabled={i === 0} title="Move up" onClick={() => move(i, -1)}>
                  <Icon name="up" />
                </button>
                <button type="button" className="ghost icon" disabled={i === draft.steps.length - 1} title="Move down" onClick={() => move(i, 1)}>
                  <Icon name="down" />
                </button>
                <button type="button" className="ghost icon danger" title="Remove step" onClick={() => remove(i)}>
                  <Icon name="trash" />
                </button>
              </div>
            </div>
          ))}
        </div>
        {adding || draft.steps.length === 0 ? (
          <div className="ctl-addstep">
            {STEP_TYPES.map((x) => (
              <button key={x.id} type="button" onClick={() => add(x.id)}>
                <span>{x.emoji}</span>
                {x.label}
              </button>
            ))}
          </div>
        ) : (
          <Button size="sm" icon="plus" style={{ marginTop: 10 }} onClick={() => setAdding(true)}>
            Add step
          </Button>
        )}
      </div>

      <div className="ctl-ed-foot">
        <div className="grow ctl-problems">{problems.length > 0 && <span>{problems[0]}</span>}</div>
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button variant="primary" disabled={problems.length > 0} onClick={() => onSave(strip(draft))}>
          {isNew ? 'Add rule' : 'Save rule'}
        </Button>
      </div>

      {discard && (
        <Modal title="Discard your changes?" onClose={() => setDiscard(false)} width={400}>
          <p className="muted" style={{ marginTop: 0 }}>
            The changes to this rule aren't saved yet.
          </p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={() => setDiscard(false)}>
              Keep editing
            </Button>
            <Button className="danger" onClick={onClose}>
              Discard
            </Button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
