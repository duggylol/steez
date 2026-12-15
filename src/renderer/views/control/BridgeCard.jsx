// "Where do you play?" — keys are pressed on this PC, or on a separate game PC
// running Steez Control Bridge (SteezControlBridge.exe, a tray app) that finds
// Steez on the home network and is allowed once here.
import { useState } from 'react';
import { Panel, Seg, Button, Pill, Modal, copyText } from '../../ui.jsx';

export const BRIDGE_ZIP = 'https://github.com/duggylol/steez/releases/latest/download/SteezControlBridge.zip';

const dayOf = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');
const clockOf = (ms) => (ms ? new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '');

export function BridgeCard({ target, bridge, onTarget, onAllow, onDeny, onForget }) {
  const [forget, setForget] = useState(null);
  const other = target === 'bridge';
  const B = bridge;
  const conn = B?.connected || null;
  const pending = B?.pending || [];
  const paired = B?.paired || [];
  const addresses = B?.addresses || [];

  return (
    <Panel
      title="Where do you play?"
      className="ctl-where"
      actions={
        <Seg
          options={[
            { id: 'this', label: 'This PC' },
            { id: 'bridge', label: 'Another PC' },
          ]}
          value={other ? 'bridge' : 'this'}
          onChange={(v) => v !== target && onTarget(v)}
        />
      }
    >
      {!other ? (
        <div className="faint">
          Your game runs on this PC, so Steez presses keys and clicks right here. Streaming from a second PC? Choose <b>Another PC</b>: a small tray app on
          your game PC presses them there instead.
        </div>
      ) : !B ? (
        <div className="ctl-note warn" style={{ margin: 0 }}>
          This version of Steez can't link a game PC yet. Install the latest update, then come back here.
        </div>
      ) : (
        <>
          {pending.map((p) => (
            <div key={p.id} className="banner ctl-ask">
              <div className="grow">
                <b>{p.name}</b> <span className="faint">({p.ip})</span> wants to connect. Allow it and your rules press keys and clicks on that PC.
              </div>
              <Button variant="primary" onClick={() => onAllow(p)}>
                Allow
              </Button>
              <Button variant="ghost" onClick={() => onDeny(p)}>
                Deny
              </Button>
            </div>
          ))}
          {B.error && (
            <div className="banner bad">
              <div className="grow">{B.error}</div>
            </div>
          )}

          {conn ? (
            <div className="ctl-game">
              <div className="ctl-game-icon">🖥️</div>
              <div className="grow" style={{ minWidth: 0 }}>
                <Pill tone="good">
                  Connected to {conn.name}
                  {conn.ip ? ` · ${conn.ip}` : ''}
                </Pill>
                <div className="faint small" style={{ marginTop: 6 }}>
                  Your rules press keys and clicks on {conn.name}
                  {conn.since ? `, connected since ${clockOf(conn.since)}` : ''}.
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="ctl-bsteps">
                <div className="ctl-bstep">
                  <span className="ctl-step-n">1</span>
                  <div>
                    <b>Get the bridge</b>
                    <div className="faint small">Steez Control Bridge is a small app for your game PC. No install needed.</div>
                    <div className="row" style={{ marginTop: 10 }}>
                      <Button size="sm" variant="primary" icon="download" onClick={() => window.steez?.open(BRIDGE_ZIP)}>
                        Download
                      </Button>
                      <Button size="sm" icon="copy" onClick={() => copyText(BRIDGE_ZIP, 'Download link copied')}>
                        Copy link
                      </Button>
                    </div>
                  </div>
                </div>
                <div className="ctl-bstep">
                  <span className="ctl-step-n">2</span>
                  <div>
                    <b>Open it on your game PC</b>
                    <div className="faint small">
                      Unzip it anywhere and open <span className="mono">SteezControlBridge.exe</span>. It lives in the tray (keyboard icon), starts with Windows and
                      finds this Steez by itself.
                    </div>
                  </div>
                </div>
                <div className="ctl-bstep">
                  <span className="ctl-step-n">3</span>
                  <div>
                    <b>Click Allow here</b>
                    <div className="faint small">Your game PC shows up at the top of this card with an Allow button. You only do this once.</div>
                  </div>
                </div>
              </div>

              <div className="ctl-note" style={{ marginTop: 12, marginBottom: 0 }}>
                {B.listening ? (
                  <>
                    <b>Can't find Steez?</b> On the game PC, right-click the bridge's tray icon → <b>Connect to Steez by address</b> and type{' '}
                    {addresses.length
                      ? addresses.map((a, i) => (
                          <span key={a}>
                            {i ? ' or ' : ''}
                            <code>{a}</code>
                          </span>
                        ))
                      : "this PC's address"}
                    {B.port ? (
                      <>
                        {' '}
                        (port <code>{B.port}</code>)
                      </>
                    ) : null}
                    . If Windows on this PC asks whether Steez may use the network, allow it on private networks.
                  </>
                ) : (
                  'Getting this PC ready for your game PC…'
                )}
              </div>
            </>
          )}

          {paired.length > 0 && (
            <div className="ctl-paired">
              <div className="ctl-paired-t">Allowed game PCs</div>
              {paired.map((pc) => {
                const on = conn?.id === pc.id;
                return (
                  <div key={pc.id} className="ctl-pc">
                    <b className="nowrap-text">{pc.name}</b>
                    <span className="faint small nowrap-text">{pc.pairedAt ? `Allowed ${dayOf(pc.pairedAt)}` : 'Allowed'}</span>
                    <Pill tone={on ? 'good' : undefined}>{on ? 'Connected' : 'Not connected'}</Pill>
                    <Button size="sm" variant="ghost" onClick={() => setForget(pc)}>
                      Forget
                    </Button>
                  </div>
                );
              })}
              {!conn && <div className="faint small">An allowed PC reconnects by itself whenever the bridge is running on it.</div>}
            </div>
          )}
        </>
      )}

      {forget && (
        <Modal title={`Forget ${forget.name}?`} onClose={() => setForget(null)} width={420}>
          <p className="muted" style={{ marginTop: 0 }}>
            It disconnects now and has to be allowed here again the next time it asks.
          </p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={() => setForget(null)}>
              Cancel
            </Button>
            <Button
              className="danger"
              autoFocus
              onClick={() => {
                onForget(forget);
                setForget(null);
              }}
            >
              Forget PC
            </Button>
          </div>
        </Modal>
      )}
    </Panel>
  );
}
