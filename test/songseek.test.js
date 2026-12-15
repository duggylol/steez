// Song requests (main process): which channel-point redemptions become song requests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { init } = require('../src/main/songseek/index.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsongseek-'));
const sent = [];
let redeem = null;
let store = null;
await init({
  createStore: (file, defaults) => {
    let data = structuredClone(defaults);
    store = {
      get: (k) => data[k],
      set: (k, v) => (data[k] = v),
      merge: (p) => Object.assign(data, p),
      all: () => ({ ...data }),
      flush() {},
    };
    return store;
  },
  imports: {},
  importsDone: () => ({}),
  markImported() {},
  appRoot: dir,
  resourcesPath: dir,
  userData: dir,
  send: (channel, payload) => sent.push({ channel, payload }),
  shell: { openExternal() {} },
  twitch: { status: () => ({}), onStatus() {}, onRedemption: (fn) => (redeem = fn), registerCommand() {}, bot: null },
  server: { router: express.Router(), port: 0 },
  overlays: { register() {} },
  ipcMain: { handle() {} },
  app: { getVersion: () => '0.0.0' },
  log: { info() {}, warn() {}, error() {} },
  onQuit() {},
});
const requests = () => sent.filter((s) => s.channel === 'ss:twitch:request');

test('only the song-request reward becomes a request, even with the reward name left empty', () => {
  store.set('enabled', true);
  redeem({ user: 'v', reward: 'Song Request', input: 'song a' });
  redeem({ user: 'v', reward: 'Hydrate', input: '' });
  assert.deepEqual(requests().map((r) => r.payload.input), ['song a']);

  store.set('rewardName', '');
  redeem({ user: 'v', reward: 'Hydrate', input: 'drink water' });
  redeem({ user: 'v', reward: 'song request', input: 'song b' });
  assert.deepEqual(requests().map((r) => r.payload.input), ['song a', 'song b'], 'empty name = the default reward, not every reward');

  store.set('rewardName', 'Play a song');
  redeem({ user: 'v', reward: 'Play a Song', input: 'song c' });
  redeem({ user: 'v', reward: 'Song Request', input: 'song d' });
  assert.equal(requests().at(-1).payload.input, 'song c');

  store.set('enabled', false);
  redeem({ user: 'v', reward: 'Play a song', input: 'song e' });
  assert.equal(requests().length, 3);
});
