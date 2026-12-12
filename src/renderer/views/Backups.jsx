// Settings → Backups, and the warning shown when Steez couldn't read some of its data at start-up
// (usually after a power cut).
import { useEffect, useState } from 'react';
import { Panel, Button, Modal, Pill, toast, useAction } from '../ui.jsx';

const NAMES = { steez: 'Steez settings', songseek: 'Song requests', chests: 'Fortnite chests' };
const nameOf = (n) => NAMES[n] || n;
const FILE_NAMES = { 'steez.json': 'settings', 'bot/db.json': 'chat bot', 'subathon/db.json': 'subathon', 'queueup-state.json': 'viewer queue', 'songseek.json': 'song requests', 'chests.json': 'chests' };

function when(at, seconds = false) {
  const d = new Date(at);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) });
  if (d.toDateString() === today.toDateString()) return `Today, ${time}`;
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

function summaryText(s = {}) {
  const parts = [];
  if (s.viewers != null) parts.push(`${s.viewers} viewer${s.viewers === 1 ? '' : 's'}`);
  if (s.commands != null) parts.push(`${s.commands} command${s.commands === 1 ? '' : 's'}`);
  if (s.quotes) parts.push(`${s.quotes} quote${s.quotes === 1 ? '' : 's'}`);
  if (s.queue) parts.push(`${s.queue} in queue`);
  return parts.join(' · ');
}

let restoreShown = false;
function announceRestore(r) {
  if (!r || restoreShown) return;
  restoreShown = true;
  if (r.ok) toast('Backup restored', { ms: 5000 });
  else toast(`The backup was not restored: ${r.error}`, { error: true, ms: 9000 });
  window.steez.backups.ack();
}

/** What Steez couldn't read (and had no recent copy of), kept until a restore or "keep my data". */
const lostOf = (state) => {
  if (state?.hold) return (state.hold.names || []).map((name) => ({ name }));
  return (state?.problems || []).filter((p) => !p.recovered);
};

function RestoreModal({ backup, onClose }) {
  const [busy, setBusy] = useState(false);
  const run = useAction();
  const what = backup.files.map((f) => FILE_NAMES[f] || f.replace(/\.json$/, '')).join(', ');
  return (
    <Modal title={`Restore the backup from ${when(backup.at)}?`} onClose={busy ? undefined : onClose} width="min(520px, 94vw)">
      <p className="muted" style={{ marginTop: 0 }}>
        Steez restarts and puts back: <b>{what}</b>. Anything else stays as it is now.
      </p>
      <div className="faint small">Your current data is backed up first, so you can undo this from the same list.</div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 18 }}>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={busy}
          onClick={() =>
            run(async () => {
              setBusy(true);
              await window.steez.backups.restore(backup.id);
              toast('Restarting Steez to restore the backup…', { ms: 8000 });
              return true;
            }).then((r) => r === undefined && setBusy(false))
          }
        >
          {busy ? 'Restarting…' : 'Restore and restart'}
        </Button>
      </div>
    </Modal>
  );
}

/** Settings → Backups. */
export function BackupsPanel() {
  const [state, setState] = useState(null);
  const [pick, setPick] = useState(null);
  const [all, setAll] = useState(false);
  const run = useAction();
  const load = () =>
    window.steez.backups.list().then((s) => {
      setState(s);
      announceRestore(s.lastRestore);
    });
  useEffect(() => {
    load();
  }, []);
  if (!state) return null;
  const lost = lostOf(state);
  const list = all ? state.backups : state.backups.slice(0, 6);
  // Two backups in the same minute: show the seconds so they can be told apart.
  const minutes = state.backups.map((b) => when(b.at));
  const twin = (b) => minutes.filter((m) => m === when(b.at)).length > 1;
  return (
    <Panel
      title="Backups"
      className={lost.length ? 'bk-alert' : ''}
      actions={
        <div className="row" style={{ gap: 8 }}>
          <Button size="sm" variant="ghost" onClick={() => window.steez.backups.open()}>
            Open folder
          </Button>
          <Button size="sm" onClick={() => run(async () => (await window.steez.backups.create(), load()), 'Backup saved')}>
            Back up now
          </Button>
        </div>
      }
    >
      {lost.length > 0 && (
        <div className="bk-warn">
          <b>Steez couldn't read some of its data when it started</b> ({lost.map((p) => nameOf(p.name)).join(', ')}). This usually happens after a power cut. Restore a backup from before it happened.
          {state.paused && ' Automatic backups are paused until then, so your older backups stay safe.'}
          <div className="row" style={{ marginTop: 8 }}>
            <Button size="sm" variant="ghost" onClick={() => run(async () => (await window.steez.backups.keep(), load()), 'Keeping your current data — automatic backups are back on')}>
              Keep my current data
            </Button>
          </div>
        </div>
      )}
      <div className="faint small" style={{ marginBottom: 10 }}>
        Steez backs up your settings, viewers, commands, subathon and queue every 2 hours while it runs and when it closes, and keeps 30 days.
      </div>
      {state.backups.length === 0 ? (
        <div className="faint small">No backups yet. Steez makes one 10 minutes after it starts and whenever it closes.</div>
      ) : (
        <div className="bk-list">
          {list.map((b) => (
            <div key={b.id} className="bk-row">
              <div className="grow">
                <b>{when(b.at, twin(b))}</b>
                <div className="faint small">
                  {b.label}
                  {summaryText(b.summary) && ` · ${summaryText(b.summary)}`}
                </div>
              </div>
              {b.kind === 'bot-daily' && <Pill>Chat bot</Pill>}
              <Button size="sm" onClick={() => setPick(b)}>
                Restore
              </Button>
            </div>
          ))}
        </div>
      )}
      {state.backups.length > 6 && (
        <Button size="sm" variant="ghost" style={{ marginTop: 8 }} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${state.backups.length}`}
        </Button>
      )}
      {pick && <RestoreModal backup={pick} onClose={() => setPick(null)} />}
      <style>{`
        .bk-alert { border-color: var(--warn, #f5a524); }
        .bk-warn { background: rgba(245, 165, 36, .1); border: 1px solid rgba(245, 165, 36, .35); color: var(--text-1, #fff); border-radius: 12px; padding: 10px 12px; margin-bottom: 12px; font-size: 13px; line-height: 1.5; }
        .bk-list { display: grid; }
        .bk-row { display: flex; align-items: center; gap: 10px; padding: 9px 0; border-bottom: 1px solid var(--line); }
        .bk-row:last-child { border-bottom: 0; }
      `}</style>
    </Panel>
  );
}

/** On the dashboard: Steez couldn't read some data at start-up → offer the backups. Once per launch. */
let promptShown = false;
export function DataProblemPrompt({ go }) {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (promptShown) return;
    window.steez.backups.list().then((s) => {
      announceRestore(s.lastRestore);
      if (lostOf(s).length && s.backups.length) {
        promptShown = true;
        setState(s);
      }
    });
  }, []);
  if (!state) return null;
  const close = () => setState(null);
  const lost = lostOf(state);
  return (
    <Modal title="Some of your Steez data couldn't be read" onClose={close} width="min(520px, 94vw)">
      <p className="muted" style={{ marginTop: 0 }}>
        When Steez started, it couldn't read: <b>{lost.map((p) => nameOf(p.name)).join(', ')}</b>. This usually happens when the power goes out or the PC shuts off while Steez is saving. You can put it back from a backup made before that.
      </p>
      <div className="faint small">Newest backup: {when(state.backups[0].at)}</div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 18 }}>
        <Button variant="ghost" onClick={close}>
          Not now
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            close();
            go('settings');
          }}
        >
          Choose a backup
        </Button>
      </div>
    </Modal>
  );
}
