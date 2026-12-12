// Where Steez keeps its data, and moving it to another drive (Settings → Data, plus a one-time
// question when Steez is installed on a different drive than its data).
import { useEffect, useState } from 'react';
import { Panel, Button, Modal, Pill, toast } from '../ui.jsx';

export function fmtBytes(n) {
  if (!n) return '0 MB';
  if (n >= 1e12) return `${(n / 1e12).toFixed(1)} TB`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e11 ? 0 : 1)} GB`;
  return `${Math.max(1, Math.round(n / 1e6))} MB`;
}

let moveResultShown = false;
/** Tell the streamer, once, how the last move went. */
function announceMove(info) {
  const m = info?.lastMove;
  if (!m || moveResultShown) return;
  moveResultShown = true;
  if (m.ok) toast(`Your Steez data is now in ${m.to}`, { ms: 6000 });
  else toast(`Your data was not moved: ${m.error}`, { error: true, ms: 9000 });
  window.steez.data.ackMove();
}

/** The "Move Steez data" window: pick a drive (or a folder), check it, then move and restart. */
export function MoveDataModal({ info, initialDrive, onClose }) {
  const [pick, setPick] = useState(null); // { drive } | { folder }
  const [check, setCheck] = useState(null); // { to } | { error }
  const [busy, setBusy] = useState(false);

  const choose = async (p) => {
    setPick(p);
    setCheck(null);
    try {
      const r = await window.steez.data.move({ ...p, dryRun: true });
      if (r?.canceled) return setPick(null);
      setCheck({ to: r.to });
      if (p.choose) setPick({ folder: r.to });
    } catch (e) {
      setCheck({ error: String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
    }
  };
  useEffect(() => {
    if (initialDrive) choose({ drive: initialDrive });
  }, [initialDrive]);

  const go = async () => {
    setBusy(true);
    try {
      await window.steez.data.move(pick);
      toast('Restarting Steez to move your data…', { ms: 8000 });
    } catch (e) {
      setBusy(false);
      setCheck({ error: String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
    }
  };

  return (
    <Modal title="Move Steez data" onClose={busy ? undefined : onClose} width="min(620px, 94vw)">
      <p className="muted" style={{ marginTop: 0 }}>
        Everything Steez saved goes along: settings, logins, viewers and points, commands, subathon, queue and uploads ({fmtBytes(info.bytes)}). Steez restarts, copies it all, checks every file, and only then clears the old folder.
      </p>
      <div className="dl-drives" style={{ gridTemplateColumns: `repeat(${Math.min(Math.max(info.drives.length, 1), 4)}, 1fr)` }}>
        {info.drives.map((d) => {
          const current = d.letter === info.dataDrive;
          const active = pick?.drive === d.letter;
          return (
            <button key={d.letter} className={`dl-drive ${active ? 'active' : ''}`} disabled={current || busy} onClick={() => choose({ drive: d.letter })}>
              <span className="dl-letter">{d.letter}</span>
              <span className="dl-free">{fmtBytes(d.free)} free</span>
              <span className="dl-tags">
                {current && <Pill>Data is here</Pill>}
                {!current && d.letter === info.installDrive && <Pill tone="good">Steez is installed here</Pill>}
              </span>
            </button>
          );
        })}
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => choose({ choose: true })}>
          Choose a folder instead…
        </Button>
      </div>
      <div className={`dl-target ${check?.error ? 'bad' : ''}`}>
        {check?.error ? check.error : check?.to ? <>Moves to <code>{check.to}</code></> : pick ? 'Checking…' : 'Pick where your data should live.'}
      </div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={!check?.to || busy} onClick={go}>
          {busy ? 'Restarting…' : 'Move and restart'}
        </Button>
      </div>
      <style>{`
        .dl-drives { display: grid; gap: 10px; }
        .dl-drive { display: grid; gap: 4px; justify-items: start; justify-content: start; align-content: start; text-align: left; padding: 14px; border-radius: 14px; background: var(--surface-2); border: 1px solid var(--line); white-space: normal; }
        .dl-drive:hover:not(:disabled) { border-color: var(--line-2); }
        .dl-drive.active { border-color: var(--accent); background: var(--accent-soft); }
        .dl-drive:disabled { opacity: .55; cursor: default; }
        .dl-letter { font-size: 22px; font-weight: 700; }
        .dl-free { color: var(--text-3); font-size: 12.5px; }
        .dl-tags { min-height: 22px; }
        .dl-target { margin-top: 12px; padding: 10px 12px; border-radius: 10px; background: var(--surface-2); color: var(--text-2); font-size: 13px; word-break: break-all; }
        .dl-target.bad { color: var(--bad, #ff6b6b); }
      `}</style>
    </Modal>
  );
}

/** Settings → Data. */
export function DataPanel() {
  const [info, setInfo] = useState(null);
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    window.steez.data.info().then((i) => {
      setInfo(i);
      announceMove(i);
    });
  }, []);
  return (
    <Panel title="Data" actions={info && <Pill>{info.dataDrive} drive</Pill>}>
      <div className="row">
        <div className="grow faint small" style={{ wordBreak: 'break-all' }}>
          Settings, logins, viewers, commands and backups are stored on this PC only
          {info ? (
            <>
              , in <code>{info.dir}</code> ({fmtBytes(info.bytes)}).
            </>
          ) : (
            '.'
          )}
        </div>
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <Button onClick={() => window.steez.openDataFolder()}>Open data folder</Button>
        <Button disabled={!info?.drives?.length} onClick={() => setMoving(true)}>
          Move to another drive
        </Button>
      </div>
      {moving && info && <MoveDataModal info={info} onClose={() => setMoving(false)} />}
    </Panel>
  );
}

/**
 * Shown once on the dashboard when Steez is installed on one drive but keeps its data on another
 * (e.g. installed on D:, data still on C:): offers to move the data next to it.
 */
export function DataDrivePrompt() {
  const [info, setInfo] = useState(null);
  const [ask, setAsk] = useState(false);
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    Promise.all([window.steez.data.info(), window.steez.settings.get()]).then(([i, s]) => {
      setInfo(i);
      announceMove(i);
      const otherDrive = i.packaged && i.installDrive !== i.dataDrive && i.drives.some((d) => d.letter === i.installDrive);
      if (otherDrive && s.dataDriveAsked !== i.installDrive) setAsk(true);
    });
  }, []);
  const remember = () => window.steez.settings.set({ dataDriveAsked: info.installDrive });
  if (moving) return <MoveDataModal info={info} initialDrive={info.installDrive} onClose={() => setMoving(false)} />;
  if (!ask) return null;
  return (
    <Modal title={`Keep your Steez data on ${info.installDrive} too?`} onClose={() => (remember(), setAsk(false))} width="min(520px, 94vw)">
      <p className="muted" style={{ marginTop: 0 }}>
        Steez is installed on <b>{info.installDrive}</b>, but everything it saved (settings, logins, viewers, commands, subathon… {fmtBytes(info.bytes)}) is on <b>{info.dataDrive}</b>. Move it to {info.installDrive} so it all stays together?
      </p>
      <div className="faint small">You can change this any time in Settings → Data.</div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 18 }}>
        <Button variant="ghost" onClick={() => (remember(), setAsk(false))}>
          Keep on {info.dataDrive}
        </Button>
        <Button variant="primary" onClick={() => (remember(), setAsk(false), setMoving(true))}>
          Move to {info.installDrive}
        </Button>
      </div>
    </Modal>
  );
}
