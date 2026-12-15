// Computer Control: TikTok LIVE events (likes, gifts, follows, shares, subs, chat commands)
// press keys, move the mouse, or open/close programs on the streamer's PC.
// Talks to the main process only through window.steez.control.
import { useCallback, useEffect, useRef, useState } from 'react';
import { PageHeader, Panel, Button, Toggle, Pill, Empty, Modal, Icon, toast, useAction } from '../../ui.jsx';
import { RuleEditor, KeyInput, Num } from './RuleEditor.jsx';
import { BridgeCard } from './BridgeCard.jsx';
import { fmt, newId, presets, ruleFromPreset, blankRule, triggerText, stepsText, triggerEmoji, programName } from './rules.js';
import './control.css';

const api = () => window.steez?.control;
const isSelf = (exe = '') => /steez|electron/i.test(exe);

/** Runs a 3-2-1 countdown label next to whatever is being tested. */
function useCountdown() {
  const [cd, setCd] = useState(null); // { id, n }
  const timer = useRef(null);
  const start = useCallback((id, n) => {
    clearInterval(timer.current);
    setCd({ id, n });
    timer.current = setInterval(() => {
      setCd((c) => {
        if (!c || c.n <= 1) {
          clearInterval(timer.current);
          return c ? { id: c.id, n: 0 } : null;
        }
        return { ...c, n: c.n - 1 };
      });
    }, 1000);
  }, []);
  const stop = useCallback(() => {
    clearInterval(timer.current);
    setCd(null);
  }, []);
  useEffect(() => () => clearInterval(timer.current), []);
  return [cd, start, stop];
}

export default function ControlPage() {
  const ctl = api();
  const [state, setState] = useState(null);
  const [loadErr, setLoadErr] = useState('');
  const [processes, setProcesses] = useState([]);
  const [gameTitle, setGameTitle] = useState('');
  const [editing, setEditing] = useState(null); // { rule, isNew }
  const [gallery, setGallery] = useState(false);
  const [del, setDel] = useState(null);
  const [testCd, startTestCd, stopTestCd] = useCountdown();
  const [detectCd, startDetectCd, stopDetectCd] = useCountdown();
  const testGen = useRef(0); // bumps on Stop: a test still counting down never runs
  const run = useAction();

  useEffect(() => {
    if (!ctl) return;
    let alive = true;
    ctl
      .get()
      .then((s) => alive && setState(s))
      .catch((e) => alive && setLoadErr(e?.message || String(e)));
    const off = ctl.onStatus?.((s) => alive && s && setState(s));
    return () => {
      alive = false;
      if (typeof off === 'function') off();
    };
  }, []);

  // The program list comes from wherever keys are pressed: reload it when that changes.
  const target = state?.settings?.target === 'bridge' ? 'bridge' : 'this';
  const linkedId = state?.bridge?.connected?.id || '';
  useEffect(() => {
    loadProcesses();
  }, [target, linkedId]);

  const loadProcesses = () =>
    ctl
      ?.processes()
      .then((p) => setProcesses(Array.isArray(p) ? p : []))
      .catch(() => {});

  if (!ctl)
    return (
      <>
        <PageHeader title="Computer Control" sub="Let your TikTok LIVE press keys and click in your game." />
        <Empty>
          <div className="ctl-update">
            <div className="ctl-update-emoji">🕹️</div>
            <b>Update Steez to use Computer Control</b>
            <div>This version of Steez doesn't have it yet. Install the latest update, then come back here.</div>
          </div>
        </Empty>
      </>
    );
  if (!state)
    return (
      <>
        <PageHeader title="Computer Control" sub="Let your TikTok LIVE press keys and click in your game." />
        <Empty>{loadErr ? `Couldn't load Computer Control: ${loadErr}` : 'Loading…'}</Empty>
      </>
    );

  const { settings = {}, rules = [], status = {}, log = [], gifts = [], bridge } = state;
  const remote = target === 'bridge';
  const linked = remote && status.helper === 'ready';
  const gameExe = settings.gameExe || '';
  const gameName = programName(gameExe, processes, gameTitle);
  const names = (exe) => programName(exe, processes, exe === gameExe ? gameTitle : '');

  const save = (patch, ok) =>
    run(async () => {
      const s = await ctl.save(patch);
      if (s) setState(s);
      return s;
    }, ok);
  const saveRules = (next, ok) => {
    setState((s) => ({ ...s, rules: next }));
    return save({ rules: next }, ok);
  };
  const saveSettings = (patch, ok) => {
    setState((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
    return save({ settings: patch }, ok);
  };

  const test = async (id, steps) => {
    toast('Click into your game — running in 3…', { ms: 3200 });
    startTestCd(id, 3);
    const g = ++testGen.current;
    try {
      await new Promise((r) => setTimeout(r, 3000)); // the countdown: time to click into the game
      if (g !== testGen.current) return;
      const r = await ctl.test(steps);
      if (r && r.ok === false) toast(`Test didn't finish: ${r.error || 'unknown error'}`, { error: true });
      else toast('Test finished');
    } catch (e) {
      toast(e?.message || String(e), { error: true });
    } finally {
      stopTestCd();
    }
  };

  const stopAll = () =>
    run(async () => {
      testGen.current++;
      const s = await ctl.stop();
      if (s) setState(s);
      stopTestCd();
    }, 'Stopped — Computer Control is off and nothing is queued');

  const detect = async () => {
    startDetectCd('game', 5);
    try {
      const r = await ctl.detectGame();
      if (!r?.exe) return toast("Couldn't see a program in front. Try again and click into your game.", { error: true });
      if (isSelf(r.exe)) return toast('That was Steez itself — during the countdown, click into your game window.', { error: true, ms: 7000 });
      setGameTitle(r.title || '');
      await saveSettings({ gameExe: r.exe }, `Your game: ${r.title || r.exe}`);
      loadProcesses();
    } catch (e) {
      toast(e?.message || String(e), { error: true });
    } finally {
      stopDetectCd();
    }
  };

  const openPreset = (p) => {
    setGallery(false);
    setEditing({ rule: p ? ruleFromPreset(p) : blankRule(), isNew: true });
  };
  const onSaveRule = async (rule) => {
    const exists = rules.some((r) => r.id === rule.id);
    const next = exists ? rules.map((r) => (r.id === rule.id ? rule : r)) : [...rules, rule];
    const r = await saveRules(next, exists ? 'Rule saved' : 'Rule added');
    if (r !== undefined) setEditing(null);
  };
  const duplicate = (rule) => {
    const i = rules.findIndex((r) => r.id === rule.id);
    const copy = { ...JSON.parse(JSON.stringify(rule)), id: newId(), name: `${rule.name} (copy)` };
    saveRules([...rules.slice(0, i + 1), copy, ...rules.slice(i + 1)], 'Rule duplicated');
  };

  const bridgeCall = (fn, p, ok) =>
    run(async () => {
      if (typeof ctl[fn] !== 'function') throw new Error('Update Steez to link a game PC.');
      const s = await ctl[fn](p.id);
      if (s) setState(s);
      return s;
    }, ok);

  const enabledCount = rules.filter((r) => r.enabled).length;
  const needsGame = !gameExe && rules.some((r) => r.enabled && r.onlyInGame);

  return (
    <>
      <PageHeader title="Computer Control" sub="Let your TikTok LIVE press keys, move the mouse and open or close programs on your PC — likes, gifts, follows and chat commands each trigger what you choose." />

      <Hero state={state} remote={remote} gameExe={gameExe} gameName={gameName} onArm={(armed) => saveSettings({ armed }, armed ? 'Armed — TikTok can now control your PC' : 'Off — nothing will be pressed')} onStop={stopAll} />

      {status.helper === 'error' && (
        <div className="banner bad">
          <div className="grow">
            {remote ? (
              <>
                <b>Couldn't reach your game PC.</b> {status.helperError || 'Check that Steez Control Bridge is running on it.'}
              </>
            ) : (
              <>
                <b>The keyboard and mouse helper didn't start.</b> {status.helperError || 'Restart Steez and try again.'}
              </>
            )}
          </div>
        </div>
      )}
      {settings.armed && remote && status.helper === 'waiting' && (
        <div className="banner warn">
          <div className="grow">Armed, but your game PC isn't connected yet — nothing gets pressed until it is. See “Where do you play?” below.</div>
        </div>
      )}
      {settings.armed && (needsGame || enabledCount === 0) && (
        <div className="banner warn">
          <div className="grow">
            {enabledCount === 0
              ? 'Armed, but no rules are turned on — add or turn on a rule below.'
              : 'Some rules only run “in game”, but you haven\'t picked your game yet. Pick it in “Your game”.'}
          </div>
        </div>
      )}

      <BridgeCard
        target={target}
        bridge={bridge}
        onTarget={(t) => saveSettings({ target: t }, t === 'bridge' ? 'Keys now go to your game PC' : 'Keys now go to this PC')}
        onAllow={(p) => bridgeCall('bridgeAllow', p, `${p.name} connected`)}
        onDeny={(p) => bridgeCall('bridgeDeny', p, `${p.name} denied`)}
        onForget={(p) => bridgeCall('bridgeForget', p, `${p.name} forgotten`)}
      />

      <div className="grid2">
        <GameCard
          remote={remote}
          linked={linked}
          gameExe={gameExe}
          gameName={gameName}
          foreground={status.foreground}
          processes={processes}
          detectCd={detectCd}
          onRefresh={loadProcesses}
          onPick={(exe) => {
            const p = processes.find((x) => x.exe === exe);
            setGameTitle(p?.title || '');
            saveSettings({ gameExe: exe }, exe ? `Your game: ${p?.title || exe}` : 'No game picked');
          }}
          onDetect={detect}
        />
        <SafetyCard settings={settings} onSave={saveSettings} />
      </div>

      <div className="ctl-main">
        <Panel
          title={
            <span className="row nowrap" style={{ gap: 10 }}>
              Rules
              {rules.length > 0 && (
                <span className="faint small" style={{ fontWeight: 500 }}>
                  {enabledCount} of {rules.length} on
                </span>
              )}
            </span>
          }
          actions={
            rules.length > 0 && (
              <Button size="sm" variant="primary" icon="plus" onClick={() => setGallery(true)}>
                Add rule
              </Button>
            )
          }
          className="ctl-rules-panel"
        >
          {rules.length === 0 ? (
            <>
              <div className="ctl-first">
                <b>Pick a starting point.</b> Each one opens ready to tweak — change the gift, the key or anything else before you save.
              </div>
              <Gallery onPick={openPreset} gameExe={gameExe} />
            </>
          ) : (
            <div className="ctl-rules">
              {rules.map((r) => (
                <RuleCard
                  key={r.id}
                  rule={r}
                  names={names}
                  running={status.running && status.running === r.name}
                  countdown={testCd?.id === r.id ? testCd.n : null}
                  onToggle={(enabled) => saveRules(rules.map((x) => (x.id === r.id ? { ...x, enabled } : x)))}
                  onTest={() => test(r.id, r.steps)}
                  onEdit={() => setEditing({ rule: r, isNew: false })}
                  onDuplicate={() => duplicate(r)}
                  onDelete={() => setDel(r)}
                />
              ))}
            </div>
          )}
        </Panel>
        <Activity log={log} />
      </div>

      {gallery && (
        <Modal title="Add a rule" onClose={() => setGallery(false)} width="min(920px, 95vw)">
          <Gallery onPick={openPreset} gameExe={gameExe} />
        </Modal>
      )}

      {editing && (
        <RuleEditor
          key={editing.rule.id}
          rule={editing.rule}
          isNew={editing.isNew}
          gifts={gifts}
          processes={processes}
          gameExe={gameExe}
          gameTitle={gameTitle}
          onTest={(steps) => test('editor', steps)}
          onSave={onSaveRule}
          onClose={() => setEditing(null)}
        />
      )}

      {del && (
        <Modal title={`Delete “${del.name}”?`} onClose={() => setDel(null)} width={420}>
          <p className="muted" style={{ marginTop: 0 }}>
            {triggerText(del.trigger)} → {stepsText(del.steps, names)}. This can't be undone — turn it off instead if you might want it back.
          </p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={() => setDel(null)}>
              Cancel
            </Button>
            <Button
              className="danger"
              autoFocus
              onClick={() => {
                saveRules(
                  rules.filter((x) => x.id !== del.id),
                  'Rule deleted'
                );
                setDel(null);
              }}
            >
              Delete rule
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

// ─── Header: arm switch, live status, stop button ───────────
function Hero({ state, remote, gameExe, gameName, onArm, onStop }) {
  const { settings = {}, status = {} } = state;
  const armed = !!settings.armed;
  const tk = status.tiktok || 'idle';
  const inGame = gameExe && status.foreground && status.foreground.toLowerCase() === gameExe.toLowerCase();

  let line;
  if (!armed) line = 'Off — nothing will be pressed';
  else if (tk === 'live') line = `Watching TikTok LIVE · ${fmt(status.likeTotal)} likes`;
  else if (tk === 'waiting') line = 'Armed — waiting for your TikTok LIVE to start';
  else line = "Armed — TikTok LIVE isn't connected yet; rules start once you're live";

  const panic = (settings.panicKey || 'Ctrl+Shift+End').split('+');
  return (
    <div className={`ctl-hero ${armed ? 'armed' : ''}`}>
      <button type="button" role="switch" aria-checked={armed} className="ctl-bigswitch" onClick={() => onArm(!armed)} title={armed ? 'Turn off' : 'Arm Computer Control'}>
        <i />
      </button>
      <div className="ctl-hero-main">
        <div className="ctl-hero-title">{armed ? 'Armed' : 'Off'}</div>
        <div className="ctl-hero-line">{line}</div>
        <div className="ctl-hero-chips">
          {status.helper === 'starting' && <Pill tone="warn">Getting ready…</Pill>}
          {status.helper === 'ready' && <Pill tone="good">{remote ? 'Game PC connected' : 'Keyboard & mouse ready'}</Pill>}
          {status.helper === 'waiting' && <Pill tone="warn">Waiting for your game PC</Pill>}
          {status.helper === 'error' && <Pill tone="bad">{remote ? "Can't reach game PC" : 'Helper not running'}</Pill>}
          {tk === 'live' ? (
            <Pill tone="live">LIVE</Pill>
          ) : (
            <Pill>{tk === 'waiting' ? 'Waiting for LIVE' : 'TikTok not connected'}</Pill>
          )}
          {status.foreground && (
            <Pill tone={gameExe ? (inGame ? 'good' : 'warn') : undefined}>
              {inGame ? `${gameName} is in front` : `In front: ${status.foreground}`}
            </Pill>
          )}
          {status.running && <Pill tone="good">Running: {status.running}</Pill>}
          {status.queue > 0 && <Pill>{status.queue} waiting</Pill>}
        </div>
      </div>
      <div className="ctl-hero-stop">
        <button type="button" className="ctl-stop" onClick={onStop}>
          <Icon name="x" /> Stop everything
        </button>
        <div className="ctl-panic-hint" style={state.panicError ? { color: 'var(--bad, #ff6b6b)', whiteSpace: 'normal', maxWidth: 320 } : undefined}>
          {state.panicError ? (
            state.panicError
          ) : (
            <>
              Press{' '}
              {panic.map((k, i) => (
                <span key={i}>
                  {i > 0 && '+'}
                  <kbd>{k}</kbd>
                </span>
              ))}{' '}
              anywhere to stop
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Your game ──────────────────────────────────────────────
function GameCard({ remote, linked, gameExe, gameName, foreground, processes, detectCd, onRefresh, onPick, onDetect }) {
  const counting = detectCd?.id === 'game';
  const known = processes.some((p) => p.exe === gameExe);
  return (
    <Panel title={remote ? 'Your game on your game PC' : 'Your game'} className="ctl-card">
      <div className="ctl-game">
        <div className="ctl-game-icon">🎮</div>
        <div className="grow" style={{ minWidth: 0 }}>
          {gameExe ? (
            <>
              <div className="ctl-game-name">{gameName}</div>
              <div className="faint small mono nowrap-text">{gameExe}</div>
            </>
          ) : (
            <>
              <div className="ctl-game-name muted">No game picked</div>
              <div className="faint small">
                {remote && !linked ? 'Connect your game PC first to see its programs.' : remote ? 'Pick it from the programs on your game PC, or use Detect game.' : 'Pick it from the list, or use Detect game.'}
              </div>
            </>
          )}
        </div>
        {gameExe && foreground && <Pill tone={foreground.toLowerCase() === gameExe.toLowerCase() ? 'good' : undefined}>{foreground.toLowerCase() === gameExe.toLowerCase() ? 'In front now' : 'Not in front'}</Pill>}
      </div>
      <div className="row nowrap" style={{ marginTop: 14 }}>
        <select value={gameExe} onChange={(e) => onPick(e.target.value)} onFocus={onRefresh} style={{ flex: 1, minWidth: 0 }}>
          <option value="">{remote ? 'Choose a program on your game PC…' : 'Choose a program with a window…'}</option>
          {gameExe && !known && <option value={gameExe}>{gameName} ({gameExe})</option>}
          {processes.map((p) => (
            <option key={p.exe} value={p.exe}>
              {p.title || p.exe} ({p.exe})
            </option>
          ))}
        </select>
        <Button icon="refresh" className="icon" title="Refresh the list" onClick={onRefresh} />
        <Button variant="primary" onClick={onDetect} disabled={counting || (remote && !linked)} style={{ minWidth: 168 }}>
          {counting ? (detectCd.n > 0 ? `Click your game… ${detectCd.n}` : 'Looking…') : 'Detect game'}
        </Button>
      </div>
      <div className="help" style={{ marginTop: 10 }}>
        {remote ? (
          <>
            <b>Detect game</b> gives you 5 seconds to click into your game on your game PC, then picks whatever is in front there. Rules marked “only in
            game” do nothing unless this program is in front on your game PC.
          </>
        ) : (
          <>
            <b>Detect game</b> gives you 5 seconds to click into your game, then picks whatever is in front. Rules marked “only in game” do nothing unless
            this program is in front — so nothing gets pressed while you're in Discord or OBS.
          </>
        )}
      </div>
      <div className="ctl-note warn" style={{ marginTop: 10, marginBottom: 0 }}>
        Some games' anti-cheat may block or flag simulated keys and clicks. Test each rule first, and check your game's rules.
      </div>
    </Panel>
  );
}

// ─── Safety settings ────────────────────────────────────────
function SafetyCard({ settings, onSave }) {
  const panic = settings.panicKey || 'Ctrl+Shift+End';
  const noMod = !/(ctrl|shift|alt|super)/i.test(panic);
  return (
    <Panel title="Safety" className="ctl-card">
      <div className="ctl-safety-grid">
        <div className="ctl-f">
          <span>Max actions per minute</span>
          <Num lazy value={settings.maxPerMinute ?? 20} min={1} max={600} width={110} suffix="/ min" onChange={(maxPerMinute) => maxPerMinute !== settings.maxPerMinute && onSave({ maxPerMinute })} />
          <em>Extra triggers past this are skipped, so a gift storm can't flood your game.</em>
        </div>
        <div className="ctl-f">
          <span>Panic shortcut</span>
          <KeyInput accel value={panic} onChange={(panicKey) => onSave({ panicKey }, `Panic shortcut: ${panicKey}`)} />
          <em>{noMod ? 'Tip: add Ctrl or Shift so you never press it by accident.' : 'Works anywhere, even inside your game.'}</em>
        </div>
      </div>
      <ul className="ctl-safety">
        <li>Nothing runs until you switch <b>Armed</b> on, and it switches off again with <b>Stop everything</b> or the panic shortcut.</li>
        <li>Steez only presses what your rules say — viewers can't send their own keys.</li>
        <li>Use cooldowns on big actions (closing the game, Alt+F4) and keep “only in game” on.</li>
      </ul>
    </Panel>
  );
}

// ─── Rule card ──────────────────────────────────────────────
function RuleCard({ rule, names, running, countdown, onToggle, onTest, onEdit, onDuplicate, onDelete }) {
  const testing = countdown != null;
  return (
    <div className={`ctl-rule ${rule.enabled ? '' : 'off'} ${running ? 'running' : ''}`}>
      <div className="ctl-rule-emoji">{triggerEmoji(rule.trigger)}</div>
      <div className="ctl-rule-main">
        <div className="ctl-rule-name">
          <span className="nowrap-text">{rule.name || 'Untitled rule'}</span>
          {running && <Pill tone="live">Running</Pill>}
        </div>
        <div className="ctl-sentence">
          <span className="ctl-when">{triggerText(rule.trigger)}</span>
          <span className="ctl-arrow">→</span>
          <span className="ctl-do">{stepsText(rule.steps, names)}</span>
        </div>
        <div className="ctl-rule-meta">
          <span>⏱ {rule.cooldownSeconds > 0 ? `${rule.cooldownSeconds} s cooldown` : 'No cooldown'}</span>
          <span>{rule.onlyInGame ? '🎮 Only in game' : '🖥️ Any window'}</span>
          {(rule.trigger?.type === 'gift' || rule.trigger?.type === 'coins') && <span>{rule.trigger.perGift !== false ? '× Each gift in a combo' : '1× Per combo'}</span>}
        </div>
      </div>
      <div className="ctl-rule-act">
        <Button size="sm" icon={testing ? undefined : 'play'} onClick={onTest} disabled={testing} style={{ minWidth: 74 }}>
          {testing ? (countdown > 0 ? `${countdown}…` : 'Running') : 'Test'}
        </Button>
        <Button size="sm" onClick={onEdit}>
          Edit
        </Button>
        <Button size="sm" variant="ghost" className="icon" icon="copy" title="Duplicate" onClick={onDuplicate} />
        <Button size="sm" variant="ghost" className="icon danger" icon="trash" title="Delete" onClick={onDelete} />
        <span className="ctl-rule-toggle" title={rule.enabled ? 'On — click to turn off' : 'Off — click to turn on'}>
          <Toggle value={!!rule.enabled} onChange={onToggle} />
        </span>
      </div>
    </div>
  );
}

// ─── Preset gallery ─────────────────────────────────────────
function Gallery({ onPick, gameExe }) {
  return (
    <div className="ctl-gallery">
      <button type="button" className="ctl-preset blank" onClick={() => onPick(null)}>
        <span className="ctl-preset-emoji">＋</span>
        <b>Blank rule</b>
        <span>Start from scratch and pick everything yourself.</span>
      </button>
      {presets(gameExe).map((p) => (
        <button type="button" key={p.name} className="ctl-preset" onClick={() => onPick(p)}>
          <span className="ctl-preset-emoji">{p.emoji}</span>
          <b>{p.name}</b>
          <span>{p.desc}</span>
        </button>
      ))}
    </div>
  );
}

// ─── Activity log ───────────────────────────────────────────
function resultOf(r = '') {
  const [head, ...rest] = String(r).split(':');
  const why = rest.join(':').trim();
  if (head === 'done') return { tone: 'good', label: 'Done', why };
  if (head === 'skipped') return { tone: 'warn', label: 'Skipped', why };
  if (head === 'error') return { tone: 'bad', label: 'Error', why };
  return { tone: undefined, label: r || '—', why: '' };
}
const timeOf = (at) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function Activity({ log }) {
  return (
    <Panel title="Activity" className="ctl-activity">
      {log.length === 0 ? (
        <div className="ctl-activity-empty faint small">Nothing yet. When a rule runs (or gets skipped) it shows up here, newest first.</div>
      ) : (
        <div className="ctl-log">
          <div className="ctl-log-inner">
            {log.map((e, i) => {
              const res = resultOf(e.result);
              return (
                <div key={`${e.at}-${i}`} className="ctl-log-row">
                  <span className="ctl-log-time">{timeOf(e.at)}</span>
                  <div className="ctl-log-main">
                    <div className="nowrap-text">
                      <b>{e.rule}</b>
                    </div>
                    <div className="faint small nowrap-text" title={[e.trigger, res.why].filter(Boolean).join(' — ')}>
                      {e.trigger}
                      {res.why && ` · ${res.why}`}
                    </div>
                  </div>
                  <Pill tone={res.tone}>{res.label}</Pill>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Panel>
  );
}
