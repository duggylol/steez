// Installing with a full C: drive: the updater's free-space check, and the installer rules that keep
// the big unpack off C: (the installer itself is compiled by electron-builder on every release).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { roomToUpdate, UPDATE_ROOM_MB } from '../src/main/diskRoom.js';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('free-space check: enough, not enough, and unknown', () => {
  assert.equal(roomToUpdate(os.tmpdir(), 0), true);
  assert.equal(roomToUpdate(os.tmpdir(), 1e12), false);
  assert.equal(roomToUpdate('Q:\\no\\such\\folder', 1e12), true, 'unknown never blocks an update');
});

test('the updater asks for more room than the installer does', () => {
  const extra = Number(read('build/unpackOnInstallDrive.nsh').match(/STEEZ_EXTRA_MB (\d+)/)[1]);
  assert.ok(UPDATE_ROOM_MB > 500 + extra, `${UPDATE_ROOM_MB} MB vs ~500 + ${extra}`);
});

test('the installer unpacks on the install drive and checks the files before removing the old version', () => {
  const nsh = read('build/unpackOnInstallDrive.nsh');
  assert.match(nsh, /StrCpy \$steezWork "\$INSTDIR-setup-temp"/);
  assert.match(nsh, /!macroundef x64_app_files/);
  assert.match(nsh, /!macroundef decompress/);
  assert.doesNotMatch(nsh, /PLUGINSDIR\\(7z-out|app-)/, 'nothing big goes to Temp on C:');
  assert.match(read('build/installer.nsh'), /!macro customCheckAppRunning[\s\S]*steezUnpack/);
});
