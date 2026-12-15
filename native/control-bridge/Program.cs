// SteezControlBridge.exe — runs on the GAME PC of a two-PC setup, lives in the system tray.
//
// Steez's Computer Control (TikTok likes/gifts → key presses, mouse, closing the game) runs on the
// stream PC; this bridge does the pressing here, where the game is. It finds Steez on the home
// network (UDP broadcast to port 43124; Steez answers with its WebSocket port), connects, and waits
// until the streamer clicks Allow in Steez. From then on Steez sends one command per message —
// the same commands as Steez's own same-PC helper (src/main/control/input.cjs) — and this answers.
//
// Safety: it only takes commands from the Steez it was allowed by (that Steez proves it on every
// connection with a key only the two of them know), it lets go of every key and mouse button it is
// holding when the connection drops, and "Pause" in the tray menu blocks everything.
// Settings: %APPDATA%\SteezControlBridge\bridge.json.
using System.Diagnostics;
using System.Drawing;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Win32;

namespace Steez.ControlBridge;

internal static class Program
{
    public const int DiscoveryPort = 43124;
    public const int DefaultPort = 43125;
    public const string Version = "1";

    [STAThread]
    private static void Main(string[] args)
    {
        using var single = new Mutex(true, "SteezControlBridge.SingleInstance", out bool first);
        if (!first) return; // already running in the tray
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.Run(new TrayApp());
    }
}

/// What the bridge remembers between runs.
internal sealed class BridgeConfig
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string? Token { get; set; }      // proves this PC to Steez
    public string? ServerKey { get; set; }  // proves Steez to this PC
    public string? Host { get; set; }
    public int Port { get; set; }
    public string? SteezName { get; set; }
    public bool Paused { get; set; }
    public bool AskedStartup { get; set; }

    // STEEZ_BRIDGE_HOME: a different settings folder (for testing).
    private static string Dir => Environment.GetEnvironmentVariable("STEEZ_BRIDGE_HOME") is { Length: > 0 } home ? home
        : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "SteezControlBridge");
    private static string FilePath => Path.Combine(Dir, "bridge.json");

    public static BridgeConfig Load()
    {
        try { return JsonSerializer.Deserialize<BridgeConfig>(File.ReadAllText(FilePath)) ?? new(); }
        catch { return new(); }
    }

    public void Save()
    {
        try
        {
            Directory.CreateDirectory(Dir);
            File.WriteAllText(FilePath, JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true }));
        }
        catch { /* not fatal */ }
    }
}

internal static class Startup
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string Name = "SteezControlBridge";

    public static bool Enabled
    {
        get
        {
            using var k = Registry.CurrentUser.OpenSubKey(RunKey);
            return k?.GetValue(Name) is string;
        }
        set
        {
            using var k = Registry.CurrentUser.OpenSubKey(RunKey, writable: true) ?? Registry.CurrentUser.CreateSubKey(RunKey);
            if (value) k.SetValue(Name, $"\"{Environment.ProcessPath}\" --startup");
            else k.DeleteValue(Name, throwOnMissingValue: false);
        }
    }
}

/// Key presses, mouse and windows — the same commands as Steez's same-PC helper.
internal static class Input
{
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int n);

    // What is held down right now, so it can all be let go if Steez disappears mid-press.
    private static readonly HashSet<string> Held = new();
    private static readonly object Lock = new();

    static string Send(INPUT i) { uint r = SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT))); return r == 1 ? "ok" : "err blocked (" + Marshal.GetLastWin32Error() + ")"; }
    static INPUT Key(ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
    static INPUT Mouse(uint flags, int dx = 0, int dy = 0, int data = 0) { var i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.mouseData = unchecked((uint)data); return i; }

    public static string Handle(string line)
    {
        try
        {
            var a = line.Split(' ');
            switch (a[0])
            {
                case "ping": return "ok";
                case "key":
                {
                    uint f = 0x0008; if (a[2] == "1") f |= 0x0001; bool up = a[3] == "up"; if (up) f |= 0x0002;
                    var r = Send(Key(ushort.Parse(a[1]), f));
                    lock (Lock) { if (up) Held.Remove($"k{a[1]}:{a[2]}"); else Held.Add($"k{a[1]}:{a[2]}"); }
                    return r;
                }
                case "uni":
                {
                    var r = Send(Key(ushort.Parse(a[1]), 0x0004)); if (r != "ok") return r;
                    return Send(Key(ushort.Parse(a[1]), 0x0004 | 0x0002));
                }
                case "mouse":
                {
                    uint flags = uint.Parse(a[1]);
                    var r = Send(Mouse(flags, int.Parse(a[2]), int.Parse(a[3]), int.Parse(a[4])));
                    lock (Lock)
                    {
                        if ((flags & 0x0002) != 0) Held.Add("m2"); if ((flags & 0x0004) != 0) Held.Remove("m2");
                        if ((flags & 0x0008) != 0) Held.Add("m8"); if ((flags & 0x0010) != 0) Held.Remove("m8");
                        if ((flags & 0x0020) != 0) Held.Add("m32"); if ((flags & 0x0040) != 0) Held.Remove("m32");
                    }
                    return r;
                }
                case "fg":
                {
                    IntPtr h = GetForegroundWindow(); GetWindowThreadProcessId(h, out uint pid);
                    var sb = new StringBuilder(300); GetWindowText(h, sb, 300);
                    string exe = ""; try { exe = Process.GetProcessById((int)pid).ProcessName + ".exe"; } catch { }
                    return "ok " + exe + "\t" + sb.ToString().Replace("\t", " ");
                }
                case "procs":
                {
                    var sb = new StringBuilder("ok ");
                    foreach (var p in Process.GetProcesses())
                    {
                        try { if (p.MainWindowHandle != IntPtr.Zero && p.MainWindowTitle.Length > 0) sb.Append(p.ProcessName + ".exe\t" + p.MainWindowTitle.Replace("\t", " ").Replace("\u001f", " ") + "\u001f"); } catch { }
                    }
                    return sb.ToString();
                }
                case "close": // close <force 0|1> <name.exe>
                {
                    var exe = line.Split(' ', 3)[2];
                    var name = exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? exe[..^4] : exe;
                    var list = Process.GetProcessesByName(name);
                    if (list.Length == 0) return $"err {exe} isn't running.";
                    foreach (var p in list) { try { if (a[1] == "1") p.Kill(); else p.CloseMainWindow(); } catch { } }
                    return "ok";
                }
                case "open": // open <target>
                {
                    var target = line.Length > 5 ? line[5..] : "";
                    if (target.Length == 0) return "err Nothing to open.";
                    Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
                    return "ok";
                }
            }
            return "err unknown command";
        }
        catch (Exception e) { return "err " + e.Message.Replace("\n", " "); }
    }

    /// Let go of every key and mouse button still held down.
    public static void ReleaseAll()
    {
        string[] held;
        lock (Lock) { held = Held.ToArray(); Held.Clear(); }
        foreach (var h in held)
        {
            if (h.StartsWith("k")) { var p = h[1..].Split(':'); Send(Key(ushort.Parse(p[0]), 0x0008 | 0x0002 | (p[1] == "1" ? 0x0001u : 0))); }
            else if (h == "m2") Send(Mouse(0x0004));
            else if (h == "m8") Send(Mouse(0x0010));
            else if (h == "m32") Send(Mouse(0x0040));
        }
    }
}

/// The panic shortcut on the game PC (where the streamer's hands are): a global hotkey.
internal sealed class Hotkey : NativeWindow, IDisposable
{
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hWnd, int id, uint mods, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    private readonly Action _pressed;
    private bool _on;
    public string Current { get; private set; } = "";

    public Hotkey(Action pressed)
    {
        _pressed = pressed;
        CreateHandle(new CreateParams());
    }

    /// "Ctrl+Shift+End" (Electron shortcut style, as Steez saves it). False if Windows refused it.
    public bool Set(string combo)
    {
        if (combo == Current && _on) return true;
        if (_on) { UnregisterHotKey(Handle, 1); _on = false; }
        Current = combo;
        uint mods = 0x4000; // MOD_NOREPEAT
        uint vk = 0;
        foreach (var raw in combo.Split('+'))
        {
            var p = raw.Trim().ToLowerInvariant();
            switch (p)
            {
                case "ctrl": case "control": case "commandorcontrol": case "cmdorctrl": mods |= 0x2; break;
                case "shift": mods |= 0x4; break;
                case "alt": case "option": mods |= 0x1; break;
                case "super": case "meta": case "win": mods |= 0x8; break;
                default: vk = KeyCode(p); break;
            }
        }
        if (vk == 0) return false;
        _on = RegisterHotKey(Handle, 1, mods, vk);
        return _on;
    }

    private static uint KeyCode(string k)
    {
        if (k.Length == 1 && char.IsLetterOrDigit(k[0])) return char.ToUpperInvariant(k[0]);
        if (k.StartsWith("f") && int.TryParse(k[1..], out var f) && f >= 1 && f <= 24) return (uint)(0x70 + f - 1);
        if (k.StartsWith("num") && int.TryParse(k[3..], out var n) && n >= 0 && n <= 9) return (uint)(0x60 + n);
        return k switch
        {
            "end" => 0x23, "home" => 0x24, "insert" => 0x2D, "delete" => 0x2E, "pageup" => 0x21, "pagedown" => 0x22,
            "pause" => 0x13, "escape" or "esc" => 0x1B, "space" => 0x20, "backspace" => 0x08, "tab" => 0x09,
            "enter" or "return" => 0x0D, "up" => 0x26, "down" => 0x28, "left" => 0x25, "right" => 0x27,
            "scrolllock" => 0x91, "printscreen" => 0x2C, _ => 0,
        };
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x0312) _pressed(); // WM_HOTKEY
        base.WndProc(ref m);
    }

    public void Dispose()
    {
        if (_on) UnregisterHotKey(Handle, 1);
        DestroyHandle();
    }
}

internal sealed class TrayApp : ApplicationContext
{
    private readonly NotifyIcon _icon;
    private readonly ToolStripMenuItem _statusItem = new("Starting…") { Enabled = false };
    private readonly ToolStripMenuItem _pauseItem = new("Pause (ignore everything from Steez)");
    private readonly ToolStripMenuItem _startupItem = new("Start with Windows");
    private readonly SynchronizationContext _ui;
    private readonly BridgeConfig _cfg = BridgeConfig.Load();
    private readonly CancellationTokenSource _quit = new();
    private readonly SemaphoreSlim _sendLock = new(1, 1);
    private ClientWebSocket? _ws;
    private string _status = "Looking for Steez on your network…";
    private bool _toldPending;
    private readonly Hotkey _panic;

    public TrayApp()
    {
        _ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();
        // Panic shortcut, pressed here on the game PC: let go of everything and tell Steez to stop.
        _panic = new Hotkey(() =>
        {
            Input.ReleaseAll();
            var ws = _ws;
            if (ws != null) _ = SendNow(ws, "{\"type\":\"panic\"}", _quit.Token);
            Balloon("Stopped", "Steez's Computer Control is stopped and turned off.");
        });
        _panic.Set("Ctrl+Shift+End");
        _pauseItem.Click += (_, _) =>
        {
            _cfg.Paused = !_cfg.Paused;
            _cfg.Save();
            if (_cfg.Paused) Input.ReleaseAll();
            Refresh();
        };
        _startupItem.Click += (_, _) =>
        {
            try { Startup.Enabled = !Startup.Enabled; } catch { }
            Refresh();
        };
        var addressItem = new ToolStripMenuItem("Connect to Steez by address…");
        addressItem.Click += (_, _) => AskAddress();
        var forgetItem = new ToolStripMenuItem("Forget this Steez");
        forgetItem.Click += (_, _) =>
        {
            if (MessageBox.Show("Forget the Steez this PC is paired with? You'll need to allow this PC in Steez again.", "Steez Control Bridge", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
            _cfg.Token = null;
            _cfg.ServerKey = null;
            _cfg.Host = null;
            _cfg.SteezName = null;
            _cfg.Save();
            try { _ws?.Abort(); } catch { }
        };
        var quitItem = new ToolStripMenuItem("Quit");
        quitItem.Click += (_, _) => Quit();

        var menu = new ContextMenuStrip();
        menu.Items.Add(new ToolStripMenuItem("Steez Control Bridge") { Enabled = false, Font = new Font(SystemFonts.MenuFont ?? Control.DefaultFont, FontStyle.Bold) });
        menu.Items.Add(_statusItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(_pauseItem);
        menu.Items.Add(_startupItem);
        menu.Items.Add(addressItem);
        menu.Items.Add(forgetItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(quitItem);
        menu.Opening += (_, _) => Refresh();

        _icon = new NotifyIcon { Icon = LoadIcon(), Visible = true, ContextMenuStrip = menu, Text = "Steez Control Bridge" };
        _icon.MouseClick += (_, e) =>
        {
            if (e.Button == MouseButtons.Left) typeof(NotifyIcon).GetMethod("ShowContextMenu", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)?.Invoke(_icon, null);
        };

        // The first time: start with Windows, so it's always there for Steez (one click to undo).
        if (!_cfg.AskedStartup)
        {
            _cfg.AskedStartup = true;
            _cfg.Save();
            // STEEZ_BRIDGE_NO_STARTUP: leave Windows startup alone (for testing).
            if (Environment.GetEnvironmentVariable("STEEZ_BRIDGE_NO_STARTUP") != "1")
                try { Startup.Enabled = true; } catch { }
            Balloon("Steez Control Bridge is running", "It sits here in the tray and starts with Windows. Open Steez on your stream PC → Computer Control to allow this PC.");
        }

        Refresh();
        _ = Task.Run(() => ConnectLoop(_quit.Token));
    }

    private static Icon LoadIcon()
    {
        try
        {
            using var s = typeof(TrayApp).Assembly.GetManifestResourceStream("bridge.ico");
            if (s != null) return new Icon(s, SystemInformation.SmallIconSize);
        }
        catch { }
        return SystemIcons.Application;
    }

    private void Ui(Action a) => _ui.Post(_ => a(), null);

    private void SetStatus(string s)
    {
        _status = s;
        Ui(Refresh);
    }

    private void Refresh()
    {
        _statusItem.Text = _cfg.Paused ? "Paused: Steez can't press anything here" : _status;
        _pauseItem.Checked = _cfg.Paused;
        try { _startupItem.Checked = Startup.Enabled; } catch { }
        var tip = $"Steez Control Bridge — {(_cfg.Paused ? "paused" : _status)}";
        _icon.Text = tip.Length > 120 ? tip[..120] : tip;
    }

    private void Balloon(string title, string text)
    {
        Ui(() =>
        {
            _icon.BalloonTipTitle = title;
            _icon.BalloonTipText = text;
            _icon.ShowBalloonTip(6000);
        });
    }

    private void AskAddress()
    {
        using var f = new Form { Text = "Connect to Steez", FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, StartPosition = FormStartPosition.CenterScreen, ClientSize = new Size(380, 130), TopMost = true };
        var label = new Label { Text = "Your stream PC's address (shown on Steez's Computer Control page):", Left = 12, Top = 12, Width = 356, Height = 34 };
        var box = new TextBox { Left = 12, Top = 50, Width = 356, Text = _cfg.Host ?? "" };
        var ok = new Button { Text = "Connect", Left = 212, Top = 88, Width = 75, DialogResult = DialogResult.OK };
        var cancel = new Button { Text = "Cancel", Left = 293, Top = 88, Width = 75, DialogResult = DialogResult.Cancel };
        f.Controls.AddRange([label, box, ok, cancel]);
        f.AcceptButton = ok;
        f.CancelButton = cancel;
        if (f.ShowDialog() != DialogResult.OK) return;
        var text = box.Text.Trim();
        if (text.Length == 0) return;
        var parts = text.Replace("ws://", "").Replace("http://", "").TrimEnd('/').Split(':');
        _cfg.Host = parts[0];
        _cfg.Port = parts.Length > 1 && int.TryParse(parts[1], out var p) ? p : Program.DefaultPort;
        _cfg.Save();
        try { _ws?.Abort(); } catch { }
    }

    private void Quit()
    {
        _quit.Cancel();
        try { _ws?.Abort(); } catch { }
        Input.ReleaseAll();
        _panic.Dispose();
        _icon.Visible = false;
        _icon.Dispose();
        ExitThread();
    }

    // ─── Finding Steez ─────────────────────────────────────────────
    private static IEnumerable<IPAddress> BroadcastAddresses()
    {
        var list = new List<IPAddress> { IPAddress.Broadcast, IPAddress.Loopback };
        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (nic.OperationalStatus != OperationalStatus.Up || nic.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
            foreach (var ua in nic.GetIPProperties().UnicastAddresses)
            {
                if (ua.Address.AddressFamily != AddressFamily.InterNetwork || ua.IPv4Mask == null) continue;
                var ip = ua.Address.GetAddressBytes();
                var mask = ua.IPv4Mask.GetAddressBytes();
                var b = new byte[4];
                for (int i = 0; i < 4; i++) b[i] = (byte)(ip[i] | ~mask[i]);
                list.Add(new IPAddress(b));
            }
        }
        return list.Distinct();
    }

    /// Ask the network where Steez is. Answers: {"steez":"control","name":"STREAM-PC","port":43125}
    private static async Task<(string host, int port, string name)?> Discover(CancellationToken ct)
    {
        using var udp = new UdpClient(AddressFamily.InterNetwork) { EnableBroadcast = true };
        var ask = Encoding.UTF8.GetBytes("{\"steez\":\"control?\",\"v\":" + Program.Version + "}");
        foreach (var addr in BroadcastAddresses())
        {
            try { await udp.SendAsync(ask, new IPEndPoint(addr, Program.DiscoveryPort), ct); } catch { }
        }
        var deadline = DateTime.UtcNow.AddSeconds(2.5);
        while (DateTime.UtcNow < deadline && !ct.IsCancellationRequested)
        {
            using var t = CancellationTokenSource.CreateLinkedTokenSource(ct);
            t.CancelAfter(deadline - DateTime.UtcNow);
            try
            {
                var r = await udp.ReceiveAsync(t.Token);
                var j = JsonNode.Parse(Encoding.UTF8.GetString(r.Buffer))?.AsObject();
                if ((string?)j?["steez"] != "control") continue;
                return (r.RemoteEndPoint.Address.ToString(), (int?)j!["port"] ?? Program.DefaultPort, (string?)j["name"] ?? r.RemoteEndPoint.Address.ToString());
            }
            catch (OperationCanceledException) { break; }
            catch { }
        }
        return null;
    }

    // ─── The connection ───────────────────────────────────────────
    private async Task ConnectLoop(CancellationToken ct)
    {
        int backoff = 2;
        while (!ct.IsCancellationRequested)
        {
            string? host = _cfg.Host;
            int port = _cfg.Port > 0 ? _cfg.Port : Program.DefaultPort;
            bool connected = false;
            if (host != null) connected = await TryConnect(host, port, ct);
            if (!connected && !ct.IsCancellationRequested)
            {
                if (_cfg.Host == null) SetStatus("Looking for Steez on your network…");
                var found = await Discover(ct);
                if (found is { } f) connected = await TryConnect(f.host, f.port, ct, f.name);
                else if (_cfg.Host == null) SetStatus("Looking for Steez… (open Steez on your stream PC → Computer Control → Another PC)");
            }
            if (connected) backoff = 2;
            try { await Task.Delay(TimeSpan.FromSeconds(backoff), ct); } catch { }
            backoff = Math.Min(30, backoff * 2);
        }
    }

    private static string Hmac(string key, string text)
    {
        using var h = new HMACSHA256(Encoding.UTF8.GetBytes(key));
        return Convert.ToHexString(h.ComputeHash(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();
    }

    private async Task<bool> TryConnect(string host, int port, CancellationToken ct, string? name = null)
    {
        using var ws = new ClientWebSocket();
        ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(15);
        try
        {
            using var t = CancellationTokenSource.CreateLinkedTokenSource(ct);
            t.CancelAfter(TimeSpan.FromSeconds(4));
            await ws.ConnectAsync(new Uri($"ws://{host}:{port}/control/bridge"), t.Token);
        }
        catch { return false; }

        _ws = ws;
        var nonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
        SetStatus($"Connected to {name ?? _cfg.SteezName ?? host}, waiting for Steez…");
        await SendNow(ws, JsonSerializer.Serialize(new { type = "hello", id = _cfg.Id, name = Environment.MachineName, token = _cfg.Token, nonce, version = Program.Version }), ct);

        var buf = new byte[64 * 1024];
        var sb = new StringBuilder();
        bool welcomed = false;
        try
        {
            while (ws.State == WebSocketState.Open && !ct.IsCancellationRequested)
            {
                var r = await ws.ReceiveAsync(buf, ct);
                if (r.MessageType == WebSocketMessageType.Close) break;
                sb.Append(Encoding.UTF8.GetString(buf, 0, r.Count));
                if (!r.EndOfMessage) continue;
                var text = sb.ToString();
                sb.Clear();
                var msg = JsonNode.Parse(text)?.AsObject();
                if (msg == null) continue;

                if (msg["cmd"] is JsonNode cmdNode)
                {
                    // Only the Steez that proved itself may press anything here.
                    if (!welcomed) continue;
                    var id = (int?)msg["id"] ?? 0;
                    var reply = _cfg.Paused ? "err Paused on the game PC (tray menu)." : Input.Handle((string?)cmdNode ?? "");
                    await SendNow(ws, JsonSerializer.Serialize(new { id, r = reply }), ct);
                    continue;
                }
                switch ((string?)msg["type"])
                {
                    case "pending":
                        // Our Steez (same address) no longer knows this PC: it was removed there, so pair again.
                        if (_cfg.ServerKey != null && host == _cfg.Host) { _cfg.Token = null; _cfg.ServerKey = null; _cfg.Save(); }
                        SetStatus($"Waiting for you to allow this PC in Steez on {(string?)msg["name"] ?? host}");
                        if (!_toldPending)
                        {
                            _toldPending = true;
                            Balloon("Allow this PC in Steez", $"On your stream PC, open Steez → Computer Control → Another PC and click Allow next to {Environment.MachineName}.");
                        }
                        break;
                    case "paired":
                        // First time only: from now on this PC answers only this Steez.
                        if (_cfg.ServerKey != null && _cfg.Token != null) break;
                        _cfg.Token = (string?)msg["token"];
                        _cfg.ServerKey = (string?)msg["serverKey"];
                        _cfg.Host = host;
                        _cfg.Port = port;
                        _cfg.SteezName = (string?)msg["name"] ?? name;
                        _cfg.Save();
                        Balloon("Connected to Steez", $"TikTok actions from Steez on {_cfg.SteezName} now press keys on this PC.");
                        break;
                    case "welcome":
                        if (_cfg.ServerKey == null || (string?)msg["proof"] != Hmac(_cfg.ServerKey, nonce))
                        {
                            SetStatus("A different Steez answered. Ignoring it (tray menu → Forget this Steez to pair again).");
                            try { await Task.Delay(TimeSpan.FromMinutes(1), ct); } catch { }
                            return false;
                        }
                        welcomed = true;
                        _toldPending = false;
                        _cfg.Host = host;
                        _cfg.Port = port;
                        _cfg.SteezName = (string?)msg["name"] ?? _cfg.SteezName ?? name;
                        _cfg.Save();
                        SetStatus($"Connected to Steez on {_cfg.SteezName}");
                        if ((string?)msg["panicKey"] is { Length: > 0 } pk) Ui(() => _panic.Set(pk));
                        break;
                    case "panicKey":
                        if (welcomed && (string?)msg["key"] is { Length: > 0 } k2) Ui(() => _panic.Set(k2));
                        break;
                    case "denied":
                        // Only our own Steez (same address) may unpair us: any other machine answering
                        // discovery could otherwise wipe the key, then pair this PC to itself.
                        if (_cfg.ServerKey == null || host == _cfg.Host)
                        {
                            _cfg.Token = null;
                            _cfg.ServerKey = null;
                            _cfg.Save();
                        }
                        SetStatus("Steez didn’t allow this PC. It will ask again in 2 minutes.");
                        try { await Task.Delay(TimeSpan.FromMinutes(2), ct); } catch { }
                        return true;
                }
            }
        }
        catch { /* dropped */ }
        finally
        {
            _ws = null;
            Input.ReleaseAll(); // never leave a key stuck down on the game PC
            if (!ct.IsCancellationRequested) SetStatus(welcomed ? $"Lost Steez on {_cfg.SteezName ?? host}, reconnecting…" : _status);
        }
        return welcomed;
    }

    private async Task SendNow(ClientWebSocket ws, string text, CancellationToken ct)
    {
        await _sendLock.WaitAsync(ct);
        try { await ws.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, ct); } catch { }
        finally { _sendLock.Release(); }
    }
}
