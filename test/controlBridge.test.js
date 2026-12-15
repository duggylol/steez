// Steez Control Bridge, Steez's side: pairing, proving Steez to the game PC, commands and panic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import WebSocket from 'ws';

process.env.STEEZ_CONTROL_BRIDGE_PORT = String(45125 + Math.floor(Math.random() * 500) * 2);
process.env.STEEZ_CONTROL_DISCOVERY_PORT = String(Number(process.env.STEEZ_CONTROL_BRIDGE_PORT) + 1);
process.env.STEEZ_CONTROL_BRIDGE_HOST = '127.0.0.1';
const require = createRequire(import.meta.url);
const { createControlBridge } = require('../src/main/control/bridge.cjs');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const t = Date.now();
  while (!fn() && Date.now() - t < ms) await wait(20);
  return fn();
}
/** A fake game PC: connects, says hello, answers commands like the real bridge. */
function fakeGamePC(port, { id = 'game-pc-0001', token, nonce = 'abc123', answer = (cmd) => `ok ${cmd}` } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/control/bridge`);
  const got = [];
  ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', id, name: 'GAME-PC', token, nonce })));
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    got.push(m);
    if (m.cmd) ws.send(JSON.stringify({ id: m.id, r: answer(m.cmd) }));
  });
  return { ws, got };
}

test('a game PC waits for Allow, gets a token and key, and Steez proves itself on every connection', async () => {
  const store = { data: {}, save() {} };
  let panics = 0;
  const b = createControlBridge({ store, log: {}, onPanic: () => panics++, panicKey: () => 'Ctrl+Shift+F9' });
  b.start();
  await until(() => b.info().port);
  const port = b.info().port;

  const pc = fakeGamePC(port);
  await until(() => b.info().pending.length);
  assert.equal(b.info().pending[0].name, 'GAME-PC');
  await assert.rejects(b.input.foreground(), /isn’t connected/, 'nothing goes to a PC that is not allowed');

  b.allow(b.info().pending[0].id);
  await until(() => pc.got.some((m) => m.type === 'welcome'));
  const paired = pc.got.find((m) => m.type === 'paired');
  const welcome = pc.got.find((m) => m.type === 'welcome');
  assert.equal(welcome.proof, crypto.createHmac('sha256', paired.serverKey).update('abc123').digest('hex'));
  assert.equal(welcome.panicKey, 'Ctrl+Shift+F9');
  assert.equal(store.data.bridges.length, 1);
  assert.ok(!JSON.stringify(store.data.bridges).includes(paired.token), 'only a hash of the token is kept');

  assert.equal(b.input.status, 'ready');
  assert.deepEqual(await b.input.foreground(), { exe: 'fg', title: '' });
  await b.input.keyDown([0x22, false]);
  assert.equal(pc.got.at(-1).cmd, 'key 34 0 down');
  await b.input.closeProgram('Game.exe', true);
  assert.equal(pc.got.at(-1).cmd, 'close 1 Game.exe');

  pc.ws.send(JSON.stringify({ type: 'panic' }));
  await until(() => panics === 1);
  assert.equal(panics, 1, 'the panic shortcut on the game PC stops Steez');

  // Reconnect with the saved token: straight in, with a fresh proof for the new nonce.
  pc.ws.close();
  await until(() => b.input.status === 'waiting');
  const again = fakeGamePC(port, { token: paired.token, nonce: 'n2' });
  await until(() => again.got.some((m) => m.type === 'welcome'));
  assert.equal(again.got.find((m) => m.type === 'welcome').proof, crypto.createHmac('sha256', paired.serverKey).update('n2').digest('hex'));
  assert.equal(b.info().pending.length, 0);

  // A wrong token is not let in.
  const bad = fakeGamePC(port, { id: 'game-pc-0001', token: 'nope', nonce: 'n3' });
  await until(() => bad.got.length);
  assert.equal(bad.got[0].type, 'pending');

  // Errors from the game PC come back as plain errors; Forget closes it.
  b.forget('game-pc-0001');
  await until(() => b.input.status === 'waiting');
  assert.equal(store.data.bridges.length, 0);
  bad.ws.close();
  b.stop();
});
