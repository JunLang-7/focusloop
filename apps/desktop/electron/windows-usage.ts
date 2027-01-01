import { spawn } from 'node:child_process';
import { win32 } from 'node:path';
import { createInterface } from 'node:readline';

// Parent-driven ticks: no catch-up after suspend, and EOF ends the helper on parent death.
const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class UsageWindow {
  struct Input { public uint size, tick; }
  delegate bool Visit(IntPtr window, IntPtr data);
  [DllImport("user32")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h, out int id);
  [DllImport("user32")] static extern bool GetLastInputInfo(ref Input input);
  [DllImport("user32")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32", CharSet=CharSet.Unicode)]
  static extern bool GetUserObjectInformation(IntPtr desktop, int index, StringBuilder name, int bytes, out int needed);
  [DllImport("user32")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32")] static extern bool EnumChildWindows(IntPtr h, Visit visit, IntPtr data);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] static extern bool ShowWindowAsync(IntPtr h, int command);
  [DllImport("kernel32")] static extern bool IsProcessCritical(IntPtr process, out bool critical);

  static bool Unlocked() {
    IntPtr desktop = OpenInputDesktop(0, false, 1); // DESKTOP_READOBJECTS
    if (desktop == IntPtr.Zero) return false;
    try {
      var name = new StringBuilder(256);
      int needed;
      return GetUserObjectInformation(desktop, 2, name, 512, out needed) &&
        String.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
    }
    finally { CloseDesktop(desktop); }
  }
  static int Owner(IntPtr h) {
    int id;
    return GetWindowThreadProcessId(h, out id) == 0 ? 0 : id;
  }
  static string Identity(int id, int parent, out string name) {
    name = "";
    if (id <= 4 || id == parent) return null;
    using (Process p = Process.GetProcessById(id)) {
      bool critical;
      if (p.SessionId == 0 || !IsProcessCritical(p.Handle, out critical) || critical) return null;
      name = p.ProcessName.ToLowerInvariant();
      switch (name) {
        case "osk": case "magnify": case "narrator": case "utilman":
        case "explorer": case "dwm": case "winlogon": case "logonui": case "lockapp":
        case "sihost": case "shellexperiencehost": case "startmenuexperiencehost":
        case "searchhost": case "searchapp": case "textinputhost": case "taskmgr":
        case "systemsettings": case "securityhealthsystray": case "sechealthui":
        case "consent": case "credentialuibroker": case "runtimebroker": case "svchost":
          return null;
      }
      return id + ":" + p.StartTime.ToFileTimeUtc();
    }
  }
  static string Inspect(IntPtr h, int parent, out string name) {
    name = "";
    if (h == IntPtr.Zero || !Unlocked() || !IsWindowVisible(h)) return null;
    int owner = Owner(h);
    string key = Identity(owner, parent, out name);
    if (key == null) return null;
    if (name == "applicationframehost") {
      int app = 0;
      EnumChildWindows(h, delegate(IntPtr child, IntPtr ignored) {
        int id = Owner(child);
        if (id != owner && id > 0 && IsWindowVisible(child)) {
          if (app != 0 && app != id) { app = -1; return false; }
          app = id;
        }
        return true;
      }, IntPtr.Zero);
      string inner = Identity(app, parent, out name);
      if (inner == null) return null;
      key += "/" + inner;
    }
    return Owner(h) == owner && GetForegroundWindow() == h ? key : null;
  }
  public static void Run(int parent) {
    Console.OutputEncoding = new UTF8Encoding(false);
    Console.WriteLine("ready");
    string line, key = null, token = null;
    IntPtr h = IntPtr.Zero;
    long at = 0;
    while ((line = Console.ReadLine()) != null) {
      string name;
      if (line.StartsWith("limit ")) {
        if (key != null && line == "limit " + token) {
          try {
            if (Inspect(h, parent, out name) == key &&
                Math.Abs(DateTime.UtcNow.Ticks - at) < TimeSpan.TicksPerSecond &&
                GetForegroundWindow() == h) ShowWindowAsync(h, 6);
          } catch (ArgumentException) {} catch (System.ComponentModel.Win32Exception) {}
          key = null;
        }
        continue;
      }
      token = line;
      at = DateTime.UtcNow.Ticks;
      key = null;
      h = GetForegroundWindow();
      Input input = new Input { size = 8 };
      try {
        key = Inspect(h, parent, out name);
        if (key != null && GetLastInputInfo(ref input)) {
          uint idle = unchecked((uint)Environment.TickCount - input.tick);
          Console.WriteLine(token + "\t" + idle + "\t" + name + ".exe");
          continue;
        }
      } catch (ArgumentException) {} catch (System.ComponentModel.Win32Exception ex) {
        if (ex.NativeErrorCode == 5) {
          Console.WriteLine(token + "\tdenied");
          continue;
        }
      }
      Console.WriteLine(token);
    }
  }
}
'@
[UsageWindow]::Run(${process.pid})
`;

export function watchForeground(
  onSample: (exe: string, idleSeconds: number, limit: () => void, issue?: 'denied') => void,
  onError: () => void,
): () => void {
  const noop = () => {};
  if (process.platform !== 'win32') {
    onError();
    return noop;
  }
  let child;
  try {
    child = spawn(
      win32.join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      ),
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
    );
  } catch {
    onError();
    return noop;
  }
  const worker = child;
  let stopped = false;
  let sequence = 0;
  let pending = false;
  let sent = 0;
  let timer: NodeJS.Timeout | undefined;
  const lines = createInterface({ input: worker.stdout });
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    clearTimeout(startup);
    lines.close();
    worker.stdin.destroy();
    worker.kill();
  }
  function fail() {
    if (stopped) return;
    stop();
    onError();
  }
  const startup = setTimeout(fail, 15000);
  worker.on('error', fail).on('exit', fail);
  worker.stdin.on('error', fail);
  worker.stdout.on('error', fail);
  lines.on('error', fail).on('close', fail);
  function tick() {
    if (pending) {
      if (Date.now() - sent > 5000) fail();
      return;
    }
    sent = Date.now();
    pending = true;
    worker.stdin.write(String(++sequence) + '\n');
  }
  lines.on('line', (line) => {
    if (stopped) return;
    if (!timer && line === 'ready') {
      clearTimeout(startup);
      timer = setInterval(tick, 1000);
      tick();
      return;
    }
    const [id, ms, exe, extra] = line.split('\t');
    if (!pending || id !== String(sequence)) return fail();
    pending = false;
    const fresh = () => !stopped && id === String(sequence) && Math.abs(Date.now() - sent) < 1000;
    if (ms === undefined || !fresh()) return onSample('', 0, noop);
    if (ms === 'denied' && exe === undefined) return onSample('', 0, noop, 'denied');
    if (
      extra !== undefined ||
      !exe ||
      !/^[^<>:"/\\|?*\p{Cc}]+\.exe$/iu.test(exe) ||
      !/^\d+$/.test(ms) ||
      Number(ms) > 0xffffffff
    )
      return fail();
    let limited = false;
    onSample(exe.toLowerCase(), Number(ms) / 1000, () => {
      if (limited || !fresh()) return;
      limited = true;
      worker.stdin.write('limit ' + id + '\n');
    });
  });
  return stop;
}
