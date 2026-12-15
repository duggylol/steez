'use strict';
// Presses keys, clicks and moves the mouse on Windows, and tells which program is in front.
//
// Games read hardware scan codes, so keys are sent with SendInput in scan-code mode (the way a
// real keyboard reports them); most games accept that where "virtual key" presses are ignored.
// The Windows API is reached through one long-lived PowerShell process that compiles a tiny C#
// helper once at start, then takes one command per line on stdin — fast enough for key combos and
// smooth mouse moves, and nothing extra to install or ship.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

/** Key name → [scan code, extended]. Names are what the Computer Control page uses. */
const KEYS = (() => {
  const k = {};
  const set = (names, code, ext = false) => names.split(' ').forEach((n) => (k[n] = [code, ext]));
  set('esc escape', 0x01);
  '1234567890'.split('').forEach((d, i) => set(d, 0x02 + i));
  set('minus -', 0x0c);
  set('equals =', 0x0d);
  set('backspace', 0x0e);
  set('tab', 0x0f);
  'qwertyuiop'.split('').forEach((c, i) => set(c, 0x10 + i));
  set('bracketleft [', 0x1a);
  set('bracketright ]', 0x1b);
  set('enter return', 0x1c);
  set('ctrl control lctrl', 0x1d);
  'asdfghjkl'.split('').forEach((c, i) => set(c, 0x1e + i));
  set('semicolon ;', 0x27);
  set("quote '", 0x28);
  set('backtick `', 0x29);
  set('shift lshift', 0x2a);
  set('backslash \\', 0x2b);
  'zxcvbnm'.split('').forEach((c, i) => set(c, 0x2c + i));
  set('comma ,', 0x33);
  set('period .', 0x34);
  set('slash /', 0x35);
  set('rshift', 0x36);
  set('numpadmultiply', 0x37);
  set('alt lalt', 0x38);
  set('space', 0x39);
  set('capslock', 0x3a);
  for (let i = 1; i <= 10; i++) set(`f${i}`, 0x3a + i);
  set('numlock', 0x45);
  set('scrolllock', 0x46);
  set('numpad7', 0x47);
  set('numpad8', 0x48);
  set('numpad9', 0x49);
  set('numpadminus', 0x4a);
  set('numpad4', 0x4b);
  set('numpad5', 0x4c);
  set('numpad6', 0x4d);
  set('numpadplus', 0x4e);
  set('numpad1', 0x4f);
  set('numpad2', 0x50);
  set('numpad3', 0x51);
  set('numpad0', 0x52);
  set('numpaddecimal', 0x53);
  set('f11', 0x57);
  set('f12', 0x58);
  for (let i = 13; i <= 23; i++) set(`f${i}`, 0x64 + (i - 13));
  set('f24', 0x76);
  // Extended keys (E0 prefix)
  set('up', 0x48, true);
  set('down', 0x50, true);
  set('left', 0x4b, true);
  set('right', 0x4d, true);
  set('insert', 0x52, true);
  set('delete del', 0x53, true);
  set('home', 0x47, true);
  set('end', 0x4f, true);
  set('pageup pgup', 0x49, true);
  set('pagedown pgdn', 0x51, true);
  set('win windows lwin', 0x5b, true);
  set('rwin', 0x5c, true);
  set('rctrl', 0x1d, true);
  set('ralt altgr', 0x38, true);
  set('numpadenter', 0x1c, true);
  set('numpaddivide', 0x35, true);
  set('printscreen prtsc', 0x37, true);
  set('pause', 0x45);
  set('menu apps', 0x5d, true);
  return k;
})();

/** "ctrl+shift+s" → [[0x1d,false],[0x2a,false],[0x1f,false]]; throws on an unknown key. */
function parseKeys(combo) {
  const parts = String(combo || '')
    .toLowerCase()
    .split('+')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) throw new Error('No key given.');
  return parts.map((p) => {
    const code = KEYS[p];
    if (!code) throw new Error(`Unknown key "${p}".`);
    return code;
  });
}

const CSHARP = String.raw`
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class SteezInput {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int n);
  static string Send(INPUT i) { uint r = SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT))); return r == 1 ? "ok" : "err blocked (" + Marshal.GetLastWin32Error() + ")"; }
  static INPUT Key(ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
  public static string Handle(string line) {
    try {
      var a = line.Split(' ');
      switch (a[0]) {
        case "ping": return "ok";
        case "key": { // key <scan> <ext 0|1> <down|up>
          uint f = 0x0008; if (a[2] == "1") f |= 0x0001; if (a[3] == "up") f |= 0x0002;
          return Send(Key(ushort.Parse(a[1]), f)); }
        case "uni": { // uni <code> : one character down + up
          var r = Send(Key(ushort.Parse(a[1]), 0x0004)); if (r != "ok") return r;
          return Send(Key(ushort.Parse(a[1]), 0x0004 | 0x0002)); }
        case "mouse": { // mouse <flags> <dx> <dy> <data>
          var i = new INPUT(); i.type = 0; i.u.mi.dwFlags = uint.Parse(a[1]); i.u.mi.dx = int.Parse(a[2]); i.u.mi.dy = int.Parse(a[3]); i.u.mi.mouseData = unchecked((uint)int.Parse(a[4]));
          return Send(i); }
        case "fg": {
          IntPtr h = GetForegroundWindow(); uint pid; GetWindowThreadProcessId(h, out pid);
          var sb = new StringBuilder(300); GetWindowText(h, sb, 300);
          string exe = ""; try { exe = Process.GetProcessById((int)pid).ProcessName + ".exe"; } catch {}
          return "ok " + exe + "\t" + sb.ToString().Replace("\t", " "); }
        case "procs": {
          var sb = new StringBuilder("ok ");
          foreach (var p in Process.GetProcesses()) {
            try { if (p.MainWindowHandle != IntPtr.Zero && p.MainWindowTitle.Length > 0) sb.Append(p.ProcessName + ".exe\t" + p.MainWindowTitle.Replace("\t", " ").Replace("\u001f", " ") + "\u001f"); } catch {}
          }
          return sb.ToString(); }
      }
      return "err unknown command";
    } catch (Exception e) { return "err " + e.Message.Replace("\n", " "); }
  }
}
`;

const SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
${CSHARP}
'@
[Console]::Out.WriteLine('ready')
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  [Console]::Out.WriteLine([SteezInput]::Handle($line))
  [Console]::Out.Flush()
}
`;

/**
 * The input helper. `send(cmd)` resolves with the reply text after "ok " (or rejects with the
 * error). Commands run one at a time, in order. Restarts itself if PowerShell dies.
 */
class InputHelper extends EventEmitter {
  constructor({ spawnFn = spawn, log = console } = {}) {
    super();
    this.spawnFn = spawnFn;
    this.log = log;
    this.proc = null;
    this.status = 'idle'; // idle | starting | ready | error
    this.error = '';
    this.pending = []; // { resolve, reject }
    this.buffer = '';
    this.readyWaiters = [];
    this.closed = false;
    this.held = new Set(); // keys/buttons down right now: let go of them when closing
  }

  setStatus(status, error = '') {
    this.status = status;
    this.error = error;
    this.emit('status', { status, error });
  }

  start() {
    if (this.proc || this.closed || process.platform !== 'win32') {
      if (process.platform !== 'win32') this.setStatus('error', 'Computer Control works on Windows only.');
      return;
    }
    this.setStatus('starting');
    // The helper script goes in a temp file; stdin then carries only commands.
    const script = path.join(os.tmpdir(), 'steez-input-v1.ps1');
    try {
      fs.writeFileSync(script, '\ufeff' + SCRIPT.replace(/\r?\n/g, '\r\n'));
    } catch (e) {
      this.setStatus('error', 'Could not prepare the input helper: ' + e.message);
      return;
    }
    const p = this.spawnFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = p;
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => this.onData(d));
    let errText = '';
    p.stderr.on('data', (d) => (errText = (errText + d).slice(-500)));
    p.on('error', (e) => this.onExit(e.message));
    p.on('exit', (code) => this.onExit(errText.trim() || `PowerShell stopped (${code})`));
  }

  onData(chunk) {
    this.buffer += chunk;
    let i;
    while ((i = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, i).replace(/\r$/, '');
      this.buffer = this.buffer.slice(i + 1);
      if (this.status !== 'ready') {
        if (line === 'ready') {
          this.setStatus('ready');
          this.readyWaiters.splice(0).forEach((w) => w.resolve());
        }
        continue;
      }
      const job = this.pending.shift();
      if (!job) continue;
      if (line.startsWith('ok')) job.resolve(line.slice(3));
      else job.reject(new Error(line.replace(/^err\s*/, '') || 'failed'));
    }
  }

  onExit(reason) {
    if (!this.proc) return;
    this.proc = null;
    const err = new Error(reason);
    this.pending.splice(0).forEach((j) => j.reject(err));
    this.readyWaiters.splice(0).forEach((w) => w.reject(err));
    this.setStatus('error', reason);
    if (!this.closed) {
      this.restartTimer = setTimeout(() => this.start(), 5000);
      this.restartTimer.unref?.();
    }
  }

  ready() {
    if (this.status === 'ready') return Promise.resolve();
    if (!this.proc) this.start();
    if (this.status === 'error' && !this.proc) return Promise.reject(new Error(this.error));
    return new Promise((resolve, reject) => this.readyWaiters.push({ resolve, reject }));
  }

  async send(cmd) {
    await this.ready();
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.proc.stdin.write(cmd + '\r\n');
    });
  }

  close() {
    this.closed = true;
    clearTimeout(this.restartTimer);
    const p = this.proc;
    this.proc = null;
    try {
      // Steez closing mid-press: send the key-ups first, then let PowerShell finish them and exit.
      const ups = [...this.held].map((h) => (h.startsWith('k') ? `key ${h.slice(1).replace(':', ' ')} up` : `mouse ${h.slice(1)} 0 0 0`));
      this.held.clear();
      if (p && this.status === 'ready' && ups.length) {
        p.stdin.end(ups.join('\r\n') + '\r\n');
        const t = setTimeout(() => p.kill(), 1500);
        t.unref?.();
      } else {
        p?.stdin.end();
        p?.kill();
      }
    } catch {
      /* ignore */
    }
  }

  // ─── Friendly wrappers ──────────────────────────────────────────
  keyDown([scan, ext]) {
    this.held?.add(`k${scan}:${ext ? 1 : 0}`);
    return this.send(`key ${scan} ${ext ? 1 : 0} down`);
  }
  keyUp([scan, ext]) {
    this.held?.delete(`k${scan}:${ext ? 1 : 0}`);
    return this.send(`key ${scan} ${ext ? 1 : 0} up`);
  }
  async typeText(text) {
    for (const ch of String(text)) {
      const code = ch.codePointAt(0);
      if (code > 0xffff) continue; // emoji etc. can't be typed this way
      await this.send(`uni ${code}`);
    }
  }
  mouse(flags, dx = 0, dy = 0, data = 0) {
    // Remember held buttons (down flag → its up flag) so closing can let go of them.
    for (const [down, up] of [[0x2, 0x4], [0x8, 0x10], [0x20, 0x40]]) {
      if (flags & down) this.held?.add(`m${up}`);
      if (flags & up) this.held?.delete(`m${up}`);
    }
    return this.send(`mouse ${flags} ${Math.round(dx)} ${Math.round(dy)} ${Math.round(data)}`);
  }
  async foreground() {
    const [exe, title] = (await this.send('fg')).split('\t');
    return { exe: exe || '', title: title || '' };
  }
  async processes() {
    const seen = new Set();
    return (await this.send('procs'))
      .split('\u001f')
      .filter(Boolean)
      .map((r) => {
        const [exe, title] = r.split('\t');
        return { exe, title };
      })
      .filter((p) => p.exe && !seen.has(p.exe.toLowerCase()) && seen.add(p.exe.toLowerCase()))
      .sort((a, b) => a.title.localeCompare(b.title));
  }
}

const MOUSE = { move: 0x0001, leftdown: 0x0002, leftup: 0x0004, rightdown: 0x0008, rightup: 0x0010, middledown: 0x0020, middleup: 0x0040, wheel: 0x0800 };

module.exports = { InputHelper, parseKeys, KEYS, MOUSE };
