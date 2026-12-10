// The subathon's internet tunnel keeps itself working: it only reports an address once that
// address answers, starts again when cloudflared stops, and replaces a tunnel that stops answering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createTunnel } = require('../src/main/subathon/lib/tunnel.cjs');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await wait(10);
  }
  return false;
}

function rig({ answers = () => true } = {}) {
  const procs = [];
  const states = [];
  let n = 0;
  const spawnFn = () => {
    const p = new EventEmitter();
    p.stdout = new EventEmitter();
    p.stderr = new EventEmitter();
    p.killed = false;
    p.kill = () => {
      p.killed = true;
      setTimeout(() => p.emit('close', 0), 5);
    };
    const url = `https://tunnel-${++n}.trycloudflare.com`;
    p.url = url;
    setTimeout(() => p.stderr.emit('data', `INF |  ${url}  |`), 5);
    procs.push(p);
    return p;
  };
  const tunnel = createTunnel({
    getPort: () => 3000,
    onChange: (s) => states.push({ ...s }),
    findExe: () => 'cloudflared.exe',
    spawnFn,
    probe: async (url) => answers(url),
    timing: { verifyEvery: 10, verifyFor: 200, healthEvery: 20, healthMisses: 3, backoff: [20, 40] },
  });
  return { tunnel, procs, states };
}

test('the address is only shared once it answers from the internet', async () => {
  let ready = false;
  const { tunnel, states } = rig({ answers: () => ready });
  await tunnel.start();
  await wait(80);
  assert.equal(tunnel.state().state, 'starting');
  assert.ok(states.every((s) => !s.url), 'no address while it does not answer yet');
  ready = true;
  assert.ok(await until(() => tunnel.state().state === 'up'));
  assert.equal(tunnel.state().url, 'https://tunnel-1.trycloudflare.com');
  tunnel.stop();
});

test('when cloudflared stops by itself, a new tunnel starts', async () => {
  const { tunnel, procs } = rig();
  await tunnel.start();
  assert.ok(await until(() => tunnel.state().state === 'up'));
  procs[0].emit('close', 1); // crashed
  assert.equal(tunnel.state().url, '', 'the dead address is dropped straight away');
  assert.ok(await until(() => tunnel.state().state === 'up' && tunnel.state().url.includes('tunnel-2')));
  tunnel.stop();
});

test('a tunnel that stops answering is replaced', async () => {
  let dead = '';
  const { tunnel, procs } = rig({ answers: (url) => url !== dead });
  await tunnel.start();
  assert.ok(await until(() => tunnel.state().state === 'up'));
  dead = tunnel.state().url;
  assert.ok(await until(() => tunnel.state().state === 'up' && tunnel.state().url !== dead));
  assert.ok(procs[0].killed, 'the old cloudflared was closed');
  tunnel.stop();
});

test('a new tunnel that never answers is replaced too', async () => {
  const { tunnel, procs } = rig({ answers: (url) => !url.includes('tunnel-1') });
  await tunnel.start();
  assert.ok(await until(() => tunnel.state().state === 'up', 3000));
  assert.ok(procs[0].killed);
  assert.match(tunnel.state().url, /tunnel-2/);
  tunnel.stop();
});

test('stopping it means stopped: no restarts', async () => {
  const { tunnel, procs } = rig();
  await tunnel.start();
  assert.ok(await until(() => tunnel.state().state === 'up'));
  tunnel.stop();
  await wait(150);
  assert.equal(procs.length, 1);
  assert.equal(tunnel.state().state, 'off');
});
