// Redmoon Motion Studio setup: a custom installer window (WPF, part of Windows) in front of a 7-Zip archive of the app.
// The finished Setup.exe is this program, then the archive, then a separately signed copy of this program (the
// uninstaller, run with --uninstall), then a 64-byte trailer:
//   [stub length][unpacked bytes][SHA-256 of the archive: 32 bytes][uninstaller length]["RMSETUP3"]  (int64s)
// A code signature, if any, follows the trailer.
// Written for the C# 5 compiler that ships with Windows (no string interpolation, no ?. operator).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

// .NET 4.8 path handling, so the \\?\ long-path prefix works (the bundled tools have paths over 260 characters)
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8", FrameworkDisplayName = ".NET Framework 4.8")]
[assembly: AssemblyTitle("Redmoon Motion Studio Setup")]
[assembly: AssemblyProduct("Redmoon Motion Studio")]
[assembly: AssemblyCompany("Apex Digital Systems")]
[assembly: AssemblyCopyright("Copyright Apex Digital Systems")]

static class Program {
  [STAThread]
  static int Main(string[] args) {
    var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
    var w = new SetupWindow(args);
    app.Run(w);
    return w.ExitCode;
  }
}

class SetupWindow : Window {
  const string AppName = "Redmoon Motion Studio";
  const string ExeName = "Redmoon Motion Studio.exe";
  const string UninstallerName = "Uninstall Redmoon Motion Studio.exe";
  const string Publisher = "Apex Digital Systems";
  // the key electron-builder used for this app, so an update replaces the earlier install's entry
  const string RegPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\61a00c3f-bf7b-5956-9b03-e63e3dd1ddd6";
  const string Magic = "RMSETUP3";
  const int TrailerSize = 64;

  public int ExitCode = 0;
  readonly bool uninstall;
  readonly string self = Process.GetCurrentProcess().MainModule.FileName;
  readonly string temp = Path.Combine(Path.GetTempPath(), "RedmoonSetup-" + Process.GetCurrentProcess().Id);
  readonly string log = Path.Combine(Path.GetTempPath(), "Redmoon Motion Studio Setup.log");
  readonly string dataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), AppName);
  string version = "";
  long stubLength, unpackedBytes, uninstallerLength, dataEnd;   // dataEnd: where the trailer ends (a code signature may follow it)
  byte[] archiveHash;
  string dir;            // the folder the app goes in, always ending in "Redmoon Motion Studio"
  bool existing;         // an earlier install is in that folder
  bool busy;
  FrameworkElement ui;

  T E<T>(string name) where T : class { return ui.FindName(name) as T; }

  // --update: the full installer started by the app's updater (installs into --dir by itself, then reopens the app)
  // --apply <file.7z>: the installed helper swapping in an app update (resources\app and resources\engine)
  readonly bool autoUpdate, applyMode;
  string applyFile, applySha, waitPid;

  static string Arg(string[] args, string name) { var i = Array.IndexOf(args, name); return i >= 0 && i + 1 < args.Length ? args[i + 1] : null; }

  public SetupWindow(string[] args) {
    uninstall = args.Contains("--uninstall");
    autoUpdate = args.Contains("--update");
    applyFile = Arg(args, "--apply"); applyMode = applyFile != null;
    applySha = Arg(args, "--sha256"); waitPid = Arg(args, "--wait");
    Directory.CreateDirectory(temp);
    Log("start " + string.Join(" ", args));

    Title = uninstall ? "Remove Redmoon Motion Studio" : applyMode || autoUpdate ? "Updating Redmoon Motion Studio" : "Redmoon Motion Studio Setup";
    WindowStyle = WindowStyle.None; AllowsTransparency = true; Background = Brushes.Transparent;
    ResizeMode = ResizeMode.NoResize; Width = 956; Height = 616; WindowStartupLocation = WindowStartupLocation.CenterScreen;
    UseLayoutRounding = true;
    TextOptions.SetTextFormattingMode(this, TextFormattingMode.Ideal);

    version = applyMode ? (Arg(args, "--version") ?? "") : ReadText("version.txt").Trim();
    foreach (var f in new[] { "op-disc.png", "op-mountains.png", "caption.png", "fonts/HankenGrotesk-Regular.ttf", "fonts/HankenGrotesk-SemiBold.ttf", "fonts/HankenGrotesk-Bold.ttf" })
      Extract(f);
    try { using (var s = Res("icon.ico")) Icon = BitmapFrame.Create(s, BitmapCreateOptions.None, BitmapCacheOption.OnLoad); } catch { }
    FontFamily = new FontFamily(new Uri(Path.Combine(temp, "fonts") + "\\"), "./#Hanken Grotesk, Segoe UI");

    using (var r = new StreamReader(Res("setup.xaml"))) ui = (FrameworkElement)XamlReader.Parse(r.ReadToEnd());
    Content = ui;
    E<Image>("Disc").Source = Bitmap("op-disc.png");
    E<Image>("Mountains").Source = Bitmap("op-mountains.png");
    var cap = E<Image>("Caption"); cap.Source = Bitmap("caption.png");
    cap.Width = cap.Height * ((BitmapSource)cap.Source).PixelWidth / ((BitmapSource)cap.Source).PixelHeight;
    Canvas.SetLeft(cap, 215 - cap.Width / 2);

    var root = E<Grid>("Root");
    root.SizeChanged += (s, e) => root.Clip = new RectangleGeometry(new Rect(0, 0, root.ActualWidth, root.ActualHeight), 19, 19);
    MouseLeftButtonDown += (s, e) => { if (e.ButtonState == MouseButtonState.Pressed) try { DragMove(); } catch { } };
    E<Button>("CloseBtn").Click += (s, e) => { if (!busy) Close(); };
    KeyDown += (s, e) => { if (e.Key == Key.Escape && !busy) Close(); };
    Closed += (s, e) => Cleanup();

    if (uninstall) PrepareUninstall(args);
    else if (applyMode) { dir = Arg(args, "--dir"); UpdatingScreen(); }
    else { PrepareInstall(); var d = Arg(args, "--dir"); if (autoUpdate && d != null) SetDir(d); if (autoUpdate) UpdatingScreen(); }
    Loaded += (s, e) => PlayOpener();
    if (applyMode || autoUpdate) Loaded += (s, e) => After(1700, () => { if (applyMode) StartApply(); else StartInstall(); });
  }

  // ------------------------------------------------------------------ the opener (about 2.4 s, like the app's)
  void PlayOpener() {
    var ease = new QuinticEase { EasingMode = EasingMode.EaseOut };
    Anim(E<UIElement>("Halo"), OpacityProperty, 0, 1, 1800, 100, ease);
    Anim(E<ScaleTransform>("HaloScale"), ScaleTransform.ScaleXProperty, 0.7, 1, 1800, 100, ease);
    Anim(E<ScaleTransform>("HaloScale"), ScaleTransform.ScaleYProperty, 0.7, 1, 1800, 100, ease);
    Anim(E<UIElement>("Disc"), OpacityProperty, 0, 1, 900, 250, ease);
    Anim(E<TranslateTransform>("DiscMove"), TranslateTransform.YProperty, 120, 0, 1700, 250, ease);
    Anim(E<UIElement>("Mountains"), OpacityProperty, 0, 1, 700, 150, ease);
    Anim(E<ScaleTransform>("LineScale"), ScaleTransform.ScaleXProperty, 0, 1, 1300, 950, new CircleEase { EasingMode = EasingMode.EaseOut });
    Anim(E<UIElement>("Caption"), OpacityProperty, 0, 1, 1100, 1150, ease);
    Anim(E<UIElement>("Content"), OpacityProperty, 0, 1, 900, 1500, ease);
    Anim(E<TranslateTransform>("ContentMove"), TranslateTransform.YProperty, 14, 0, 900, 1500, ease);
    var focus = new System.Windows.Threading.DispatcherTimer { Interval = TimeSpan.FromMilliseconds(1600) };
    focus.Tick += (s, e) => { focus.Stop(); var b = E<Button>(uninstall ? "MPrimary" : "WGo"); if (b != null && b.IsVisible) b.Focus(); };
    focus.Start();
  }

  static void Anim(DependencyObject target, DependencyProperty prop, double from, double to, int ms, int delay, IEasingFunction ease) {
    var a = new DoubleAnimation(from, to, TimeSpan.FromMilliseconds(ms)) { BeginTime = TimeSpan.FromMilliseconds(delay), EasingFunction = ease, FillBehavior = FillBehavior.HoldEnd };
    if (target is UIElement) ((UIElement)target).BeginAnimation(prop, a);
    else if (target is Animatable) ((Animatable)target).BeginAnimation(prop, a);
  }

  // Progress lives on the horizon: the line dims and a brighter line with a spark runs along it.
  void Progress(double p) {
    p = Math.Max(0, Math.Min(1, p));
    var fill = E<FrameworkElement>("Fill"); var spark = E<FrameworkElement>("Spark");
    if (fill.Opacity == 0) {
      E<UIElement>("Line").BeginAnimation(OpacityProperty, new DoubleAnimation(0.35, TimeSpan.FromMilliseconds(500)));
      fill.BeginAnimation(OpacityProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(500)));
      spark.BeginAnimation(OpacityProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(500)));
    }
    var w = 400 * p;
    var ease = new QuadraticEase { EasingMode = EasingMode.EaseOut };
    fill.BeginAnimation(WidthProperty, new DoubleAnimation(w, TimeSpan.FromMilliseconds(450)) { EasingFunction = ease });
    spark.BeginAnimation(Canvas.LeftProperty, new DoubleAnimation(15 + w - 3.5, TimeSpan.FromMilliseconds(450)) { EasingFunction = ease });
    E<TextBlock>("KPercent").Text = Math.Round(p * 100) + "%";
  }

  void Show(string panel) {
    foreach (var n in new[] { "Welcome", "Working", "Msg" }) E<UIElement>(n).Visibility = n == panel ? Visibility.Visible : Visibility.Collapsed;
    var c = E<UIElement>("Content");
    var ease = new QuinticEase { EasingMode = EasingMode.EaseOut };
    if (c.Opacity > 0.9) { Anim(c, OpacityProperty, 0, 1, 450, 0, ease); Anim(E<TranslateTransform>("ContentMove"), TranslateTransform.YProperty, 10, 0, 450, 0, ease); }
  }

  /** A message screen: title, text, an optional detail line and up to two buttons. */
  void Message(string title, string body, string detail, string primary, Action onPrimary, string secondary, Action onSecondary) {
    E<TextBlock>("MTitle").Text = title;
    E<TextBlock>("MBody").Text = body;
    var d = E<TextBlock>("MDetail"); d.Text = detail ?? ""; d.Visibility = string.IsNullOrEmpty(detail) ? Visibility.Collapsed : Visibility.Visible;
    var p = E<Button>("MPrimary"); var s = E<Button>("MSecondary");
    Rebind(p, primary, onPrimary); Rebind(s, secondary, onSecondary);
    Show("Msg");
    p.Focus();
  }
  readonly Dictionary<Button, RoutedEventHandler> handlers = new Dictionary<Button, RoutedEventHandler>();
  void Rebind(Button b, string text, Action a) {
    RoutedEventHandler old; if (handlers.TryGetValue(b, out old)) b.Click -= old;
    b.Visibility = text == null ? Visibility.Collapsed : Visibility.Visible;
    b.Content = text;
    RoutedEventHandler h = (s, e) => { if (a != null) a(); };
    handlers[b] = h; b.Click += h;
  }

  // ------------------------------------------------------------------ install
  void PrepareInstall() {
    if (!ReadTrailer()) {
      Message("This installer is incomplete", "The file ends before the app does. Download or copy Redmoon Motion Studio Setup again.", null, "Close", Close, null, null);
      return;
    }
    E<TextBlock>("WVersion").Text = "Version " + version + "  ·  " + Publisher;
    SetDir(DefaultDir());
    E<Button>("WChange").Click += (s, e) => { var p = PickFolder(Path.GetDirectoryName(dir)); if (p != null) SetDir(p); };
    E<Button>("WCancel").Click += (s, e) => Close();
    E<Button>("WGo").Click += (s, e) => StartInstall();
    Show("Welcome");
  }

  string DefaultDir() {
#if TEST
    return Environment.GetEnvironmentVariable("REDMOON_SETUP_TESTDIR");
#endif
    try {
      using (var k = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64).OpenSubKey(RegPath)) {
        if (k != null) {
          var loc = k.GetValue("InstallLocation") as string;
          if (!string.IsNullOrEmpty(loc) && File.Exists(Path.Combine(loc, ExeName))) return loc;
          var u = (k.GetValue("UninstallString") as string ?? "").Trim();
          var m = Regex.Match(u, "^\"([^\"]+)\"|^(\\S+)");
          var exe = m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Value;
          var d = string.IsNullOrEmpty(exe) ? null : Path.GetDirectoryName(exe);
          if (d != null && File.Exists(Path.Combine(d, ExeName))) return d;
        }
      }
    } catch (Exception e) { Log("registry: " + e.Message); }
    return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), AppName);
  }

  void SetDir(string chosen) {
    chosen = chosen.TrimEnd('\\');
    if (chosen.Length == 2 && chosen[1] == ':') chosen += "\\";
    dir = Path.GetFileName(chosen).Equals(AppName, StringComparison.OrdinalIgnoreCase) ? chosen : Path.Combine(chosen, AppName);
    existing = File.Exists(Path.Combine(dir, ExeName));
    E<TextBlock>("WDir").Text = dir;
    E<TextBlock>("WDirLabel").Text = existing ? "Updates the copy in" : "Install to";
    E<TextBlock>("WNote").Text = existing
      ? "This replaces the app in that folder. Your clients and videos are in your own Redmoon Motion Studio folder, so they stay as they are."
      : "Installs the app, its skills and its core tools. Your clients and videos are kept in your own Redmoon Motion Studio folder, so updating later leaves them where they are.";
    E<Button>("WGo").Content = existing ? "Update" : "Install";
    var err = Problem();
    var space = "";
    try {
      var drive = new DriveInfo(Path.GetPathRoot(dir));
      space = string.Format("Needs {0}. {1} free on {2}", Size(unpackedBytes), Size(drive.AvailableFreeSpace), drive.Name.TrimEnd('\\'));
    } catch { }
    E<TextBlock>("WSpace").Text = space;
    var e2 = E<TextBlock>("WError"); e2.Text = err ?? ""; e2.Visibility = err == null ? Visibility.Collapsed : Visibility.Visible;
    E<Button>("WGo").IsEnabled = err == null;
  }

  /** Why the chosen folder cannot be used, or null. */
  string Problem() {
    var full = Path.GetFullPath(dir).TrimEnd('\\');
    if (full.Equals(dataDir, StringComparison.OrdinalIgnoreCase) || Directory.Exists(Path.Combine(full, "workspace")))
      return "That folder holds your clients and videos. Choose another place for the app.";
    try {
      var drive = new DriveInfo(Path.GetPathRoot(full));
      if (!drive.IsReady) return "That drive is not available.";
      long need = unpackedBytes + 200L * 1024 * 1024;
      if (existing) need -= FolderSize(Path.Combine(full, "resources"));
      if (drive.AvailableFreeSpace < need) return string.Format("Not enough space on {0}. Free up {1} or choose another drive.", drive.Name.TrimEnd('\\'), Size(need - drive.AvailableFreeSpace));
    } catch { return "That folder cannot be used. Choose another place."; }
    return null;
  }

  async void StartInstall() {
    if (Problem() != null) { if (autoUpdate) Show("Welcome"); return; }
    if (autoUpdate) await WaitForApp();
    var running = Running();
    if (running.Length > 0) { AskToClose(running, StartInstall, () => Show("Welcome")); return; }
    busy = true; E<UIElement>("CloseBtn").Visibility = Visibility.Hidden;
    if (!autoUpdate) {
      E<TextBlock>("KTitle").Text = existing ? "Updating" : "Installing";
      E<TextBlock>("KNote").Text = "This takes a few minutes. You can keep working while it runs.";
    }
    Show("Working"); Progress(0);
    try {
      Phase("Verifying the installer");
      await Verify();
      Directory.CreateDirectory(dir);
      if (existing) {
        Phase("Removing the earlier version");
        await Task.Run(() => ClearInstall(dir));
      }
      Phase("Copying the app, its skills and its tools");
      await Unpack(self, dir, 0.12, 0.85);
      Phase("Checking the installed files");
      await Task.Run(() => CheckInstalled());
      Phase("Adding shortcuts and the uninstaller");
      await Task.Run(() => { WriteUninstaller(); Register(); Shortcuts(); });
      Progress(1);
      busy = false; E<UIElement>("CloseBtn").Visibility = Visibility.Visible;
      Log("installed to " + dir);
      if (autoUpdate) { Finished(); return; }
      Message("Ready when you are",
        string.Format("Redmoon Motion Studio {0} is installed. Open it, add a client and their brand kit, then start a video.", version),
        dir, "Open Redmoon Motion Studio", () => { Launch(); Close(); }, "Close", Close);
    } catch (Exception e) {
      busy = false; E<UIElement>("CloseBtn").Visibility = Visibility.Visible;
      Log("failed: " + e);
      ExitCode = 1;
      Message("The install did not finish", e.Message, "Details are in " + log, "Close", Close, "Open the log", () => { try { Process.Start("notepad.exe", "\"" + log + "\""); } catch { } });
    }
  }

  /** The archive inside this installer must match the fingerprint taken when it was built. Nothing is copied otherwise. */
  Task Verify() {
    return Task.Run(() => {
      using (var sha = System.Security.Cryptography.SHA256.Create())
      using (var f = File.OpenRead(self)) {
        f.Seek(stubLength, SeekOrigin.Begin);
        long left = dataEnd - TrailerSize - uninstallerLength - stubLength, total = left; var buf = new byte[1 << 20]; int n; long lastTick = 0;
        while (left > 0 && (n = f.Read(buf, 0, (int)Math.Min(buf.Length, left))) > 0) {
          sha.TransformBlock(buf, 0, n, null, 0); left -= n;
          var doneBytes = total - left;
          if (doneBytes - lastTick > total / 50) { lastTick = doneBytes; var v = 0.12 * doneBytes / total; Dispatcher.BeginInvoke(new Action(() => Progress(v))); }
        }
        sha.TransformFinalBlock(buf, 0, 0);
        if (!sha.Hash.SequenceEqual(archiveHash)) throw new Exception("This installer file is damaged or was changed after it was made. Nothing was installed. Get a fresh copy of the installer.");
      }
      Log("verified archive sha256");
    });
  }

  /** The files the app cannot start without. 7-Zip has already checked every file against its checksum while unpacking. */
  void CheckInstalled() {
    foreach (var f in new[] { ExeName, @"resources\app\main.cjs", @"resources\app\package.json", @"resources\app\skills\motion-design\SKILL.md", @"resources\engine", @"resources\tools\node\node.exe" }) {
      var p = Path.Combine(dir, f);
      if (!File.Exists(p) && !Directory.Exists(p)) throw new Exception("A required part of the app is missing after copying: " + f);
    }
  }

  // ------------------------------------------------------------------ updates started by the app
  void After(int ms, Action a) {
    var t = new System.Windows.Threading.DispatcherTimer { Interval = TimeSpan.FromMilliseconds(ms) };
    t.Tick += (s, e) => { t.Stop(); a(); }; t.Start();
  }

  /** The app closes itself once it has handed over; give it up to 20 seconds. */
  Task WaitForApp() {
    return Task.Run(() => {
      int pid; if (!int.TryParse(waitPid, out pid)) return;
      try { Process.GetProcessById(pid).WaitForExit(20000); } catch { }
    });
  }

  void UpdatingScreen() {
    E<TextBlock>("KTitle").Text = "Updating to version " + version;
    E<TextBlock>("KPhase").Text = "Getting ready";
    E<TextBlock>("KNote").Text = "The studio opens again by itself when this is done.";
    E<TextBlock>("KPercent").Text = "";
    Show("Working");
  }

  void Finished() {
    Progress(1);
    busy = false; E<UIElement>("CloseBtn").Visibility = Visibility.Visible;
    Log("updated to " + version);
    Message("Updated to version " + version, "Opening Redmoon Motion Studio.", null, "Open now", () => { Launch(); Close(); }, null, null);
    After(1600, () => { if (IsVisible) { Launch(); Close(); } });
  }

  async void StartApply() {
    busy = true; E<UIElement>("CloseBtn").Visibility = Visibility.Hidden;
    Show("Working"); Progress(0);
    var staging = Path.Combine(dir, ".update-staging"); var old = Path.Combine(dir, ".update-old");
    var parts = new[] { "app", "engine" };
    var moved = new List<string>();
    try {
      if (string.IsNullOrEmpty(dir) || !File.Exists(Path.Combine(dir, ExeName))) throw new Exception("Redmoon Motion Studio was not found in " + dir + ".");
      if (!File.Exists(applyFile)) throw new Exception("The downloaded update is missing. Download it again from the app.");
      Phase("Waiting for the studio to close");
      await WaitForApp();
      var running = Running();
      if (running.Length > 0) { busy = false; AskToClose(running, StartApply, Close); return; }

      Phase("Verifying the update");
      await Task.Run(() => {
        using (var sha = System.Security.Cryptography.SHA256.Create()) using (var f = File.OpenRead(applyFile)) {
          var hex = BitConverter.ToString(sha.ComputeHash(f)).Replace("-", "").ToLowerInvariant();
          if (!string.Equals(hex, applySha, StringComparison.OrdinalIgnoreCase)) throw new Exception("The update file does not match the signed release, so nothing was changed. Download it again from the app.");
        }
      });
      Progress(0.1);

      Phase("Unpacking the new version");
      await Task.Run(() => { if (Directory.Exists(staging)) DeleteDir(staging); if (Directory.Exists(old)) DeleteDir(old); });
      await Unpack(applyFile, staging, 0.1, 0.75);
      foreach (var p in parts) if (!Directory.Exists(Path.Combine(staging, "resources", p))) throw new Exception("The update is incomplete (no " + p + " folder). Nothing was changed.");
      if (!File.Exists(Path.Combine(staging, @"resources\app\main.cjs"))) throw new Exception("The update is incomplete. Nothing was changed.");

      Phase("Switching to the new version");
      await Task.Run(() => {
        Directory.CreateDirectory(old);
        foreach (var p in parts) {
          var cur = Path.Combine(dir, "resources", p);
          if (Directory.Exists(cur)) { Directory.Move(Long(cur), Long(Path.Combine(old, p))); moved.Add(p); }
          Directory.Move(Long(Path.Combine(staging, "resources", p)), Long(cur));
        }
      });
      Progress(0.92);
      Phase("Tidying up");
      await Task.Run(() => { DeleteDir(old); DeleteDir(staging); TryDelete(applyFile); UpdateRegisteredVersion(); });
      Finished();
    } catch (Exception e) {
      Log("apply failed: " + e);
      // put back whatever was moved, so the studio still opens as it was
      try {
        foreach (var p in moved) {
          var cur = Path.Combine(dir, "resources", p);
          if (Directory.Exists(cur)) DeleteDir(cur);
          Directory.Move(Long(Path.Combine(old, p)), Long(cur));
        }
        if (Directory.Exists(staging)) DeleteDir(staging);
      } catch (Exception r) { Log("rollback: " + r); }
      busy = false; E<UIElement>("CloseBtn").Visibility = Visibility.Visible;
      ExitCode = 1;
      Message("The update did not finish", e.Message + " The studio is still on the version it had.", "Details are in " + log,
        "Open the studio", () => { Launch(); Close(); }, "Open the log", () => { try { Process.Start("notepad.exe", "\"" + log + "\""); } catch { } });
    }
  }

  void UpdateRegisteredVersion() {
#if !TEST
    try { using (var k = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64).OpenSubKey(RegPath, true)) if (k != null) k.SetValue("DisplayVersion", version); }
    catch (Exception e) { Log("registry: " + e.Message); }
#endif
  }

  void Phase(string text) { E<TextBlock>("KPhase").Text = text; Log(text); }

  Task Unpack(string archive, string outDir, double from, double span) {
    var tcs = new TaskCompletionSource<bool>();
    var za = Extract("7za.exe");
    var psi = new ProcessStartInfo(za, string.Format("x \"{0}\" -o\"{1}\" -y -bsp1 -bso0 -bse1 -mmt=on", archive, outDir)) {
      UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true, StandardOutputEncoding = Encoding.UTF8 };
    var p = new Process { StartInfo = psi, EnableRaisingEvents = true };
    var tail = new StringBuilder();
    p.Start();
    Task.Run(() => {
      var buf = new char[256]; var line = new StringBuilder(); int n;
      while ((n = p.StandardOutput.Read(buf, 0, buf.Length)) > 0) {
        for (int i = 0; i < n; i++) {
          char c = buf[i];
          if (c == '\r' || c == '\n' || c == '\b') {
            var t = line.ToString(); line.Clear();
            var m = Regex.Match(t, @"(\d{1,3})%");
            if (m.Success) { var v = int.Parse(m.Groups[1].Value) / 100.0; Dispatcher.BeginInvoke(new Action(() => Progress(from + v * span))); }
            else if (t.Trim().Length > 0) { lock (tail) tail.AppendLine(t.Trim()); }
          } else line.Append(c);
        }
      }
      p.WaitForExit();
      Log("7za exit " + p.ExitCode + " " + tail);
      if (p.ExitCode == 0) tcs.SetResult(true);
      else {
        var msg = tail.ToString().Trim();
        tcs.SetException(new Exception(p.ExitCode == 8 ? "The disk is full." :
          "Copying the files failed" + (msg.Length > 0 ? ": " + msg.Split('\n').Last().Trim() : ".")));
      }
    });
    return tcs.Task;
  }

  /** Empties an app folder for a fresh copy. A data folder (portable mode) is never touched. */
  void ClearInstall(string d) {
    if (!File.Exists(Path.Combine(d, ExeName))) return;
    foreach (var sub in Directory.GetDirectories(d)) {
      if (Path.GetFileName(sub).Equals("data", StringComparison.OrdinalIgnoreCase)) continue;
      DeleteDir(sub);
    }
    foreach (var f in Directory.GetFiles(d)) {
      if (f.Equals(self, StringComparison.OrdinalIgnoreCase)) continue;
      TryDelete(f);
    }
  }

  void WriteUninstaller() {
    var dest = Path.Combine(dir, UninstallerName);
    // the signed uninstaller carried at the end; an older build without one falls back to the front of this file
    using (var src = File.OpenRead(self)) using (var dst = File.Create(dest)) {
      long left = stubLength; int n;
      if (uninstallerLength > 0) { src.Seek(dataEnd - TrailerSize - uninstallerLength, SeekOrigin.Begin); left = uninstallerLength; }
      var buf = new byte[1 << 16];
      while (left > 0 && (n = src.Read(buf, 0, (int)Math.Min(buf.Length, left))) > 0) { dst.Write(buf, 0, n); left -= n; }
    }
  }

  void Register() {
#if TEST
    Log("test build: registry entry skipped"); return;
#endif
    using (var k = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64).CreateSubKey(RegPath)) {
      k.SetValue("DisplayName", AppName);
      k.SetValue("DisplayVersion", version);
      k.SetValue("Publisher", Publisher);
      k.SetValue("DisplayIcon", Path.Combine(dir, ExeName) + ",0");
      k.SetValue("InstallLocation", dir);
      k.SetValue("UninstallString", "\"" + Path.Combine(dir, UninstallerName) + "\" --uninstall");
      k.SetValue("EstimatedSize", (int)(unpackedBytes / 1024), RegistryValueKind.DWord);
      k.SetValue("NoModify", 1, RegistryValueKind.DWord);
      k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
      k.DeleteValue("QuietUninstallString", false);
    }
  }

  void Shortcuts() {
#if TEST
    Log("test build: shortcuts skipped"); return;
#endif
    var exe = Path.Combine(dir, ExeName);
    foreach (var folder in new[] { Environment.SpecialFolder.CommonDesktopDirectory, Environment.SpecialFolder.CommonPrograms }) {
      try {
        var lnk = Path.Combine(Environment.GetFolderPath(folder), AppName + ".lnk");
        var t = Type.GetTypeFromProgID("WScript.Shell"); var sh = Activator.CreateInstance(t);
        var s = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, sh, new object[] { lnk });
        var st = s.GetType();
        st.InvokeMember("TargetPath", BindingFlags.SetProperty, null, s, new object[] { exe });
        st.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, s, new object[] { dir });
        st.InvokeMember("IconLocation", BindingFlags.SetProperty, null, s, new object[] { exe + ",0" });
        st.InvokeMember("Description", BindingFlags.SetProperty, null, s, new object[] { "Redmoon Motion Studio" });
        st.InvokeMember("Save", BindingFlags.InvokeMethod, null, s, null);
      } catch (Exception e) { Log("shortcut: " + e.Message); }
    }
  }

  /** Starts the app as the signed-in user, not with the installer's admin rights. */
  void Launch() {
    try { Process.Start("explorer.exe", "\"" + Path.Combine(dir, ExeName) + "\""); } catch (Exception e) { Log("launch: " + e.Message); }
  }

  // ------------------------------------------------------------------ uninstall
  void PrepareUninstall(string[] args) {
    var i = Array.IndexOf(args, "--dir");
    dir = i >= 0 && i + 1 < args.Length ? args[i + 1] : Path.GetDirectoryName(self);
    // A running program cannot delete itself, so the uninstaller works from a copy in the temp folder.
    if (!args.Contains("--from-temp")) {
      try {
        var copy = Path.Combine(Path.GetTempPath(), "Redmoon-Uninstall-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".exe");
        File.Copy(self, copy, true);
        Process.Start(new ProcessStartInfo(copy, "--uninstall --from-temp --dir \"" + dir + "\"") { UseShellExecute = true });
        ExitCode = 0;
        Dispatcher.BeginInvoke(new Action(Close));
        Opacity = 0; ShowInTaskbar = false;
        return;
      } catch (Exception e) { Log("relaunch: " + e.Message); }
    }
    E<TextBlock>("MTitle").Text = "";
    Message("Remove Redmoon Motion Studio",
      "This removes the app, its bundled tools and its shortcuts from this PC. Your clients, videos and downloaded tools stay in your own folder.",
      dataDir, "Remove", StartUninstall, "Cancel", Close);
  }

  async void StartUninstall() {
    var running = Running();
    if (running.Length > 0) { AskToClose(running, StartUninstall, () => PrepareUninstallScreen()); return; }
    busy = true; E<UIElement>("CloseBtn").Visibility = Visibility.Hidden;
    E<TextBlock>("KTitle").Text = "Removing";
    E<TextBlock>("KNote").Text = "";
    Show("Working"); Progress(0);
    try {
      Phase("Removing shortcuts");
#if !TEST
      foreach (var folder in new[] { Environment.SpecialFolder.CommonDesktopDirectory, Environment.SpecialFolder.CommonPrograms })
        TryDelete(Path.Combine(Environment.GetFolderPath(folder), AppName + ".lnk"));
#endif
      Progress(0.1);
      Phase("Removing the app");
      var total = Math.Max(1, CountFiles(dir)); int done = 0;
      await Task.Run(() => {
        if (!File.Exists(Path.Combine(dir, ExeName)) && !File.Exists(Path.Combine(dir, UninstallerName))) return;
        foreach (var sub in Directory.GetDirectories(dir)) {
          if (Path.GetFileName(sub).Equals("data", StringComparison.OrdinalIgnoreCase)) continue;
          DeleteDir(sub, () => { done++; if (done % 200 == 0) Dispatcher.BeginInvoke(new Action(() => Progress(0.1 + 0.85 * done / total))); });
        }
        foreach (var f in Directory.GetFiles(dir)) TryDelete(f);
        try { if (!Directory.EnumerateFileSystemEntries(dir).Any()) Directory.Delete(dir); } catch { }
      });
#if !TEST
      using (var k = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64)) k.DeleteSubKeyTree(RegPath, false);
#endif
      Progress(1);
      busy = false; E<UIElement>("CloseBtn").Visibility = Visibility.Visible;
      Log("removed " + dir);
      Message("Removed", "Redmoon Motion Studio is no longer on this PC. Your clients and videos are still in your own folder.", dataDir, "Close", Close, null, null);
    } catch (Exception e) {
      busy = false; E<UIElement>("CloseBtn").Visibility = Visibility.Visible;
      Log("uninstall failed: " + e);
      ExitCode = 1;
      Message("Some files could not be removed", e.Message, "Details are in " + log, "Close", Close, null, null);
    }
  }
  void PrepareUninstallScreen() {
    Message("Remove Redmoon Motion Studio",
      "This removes the app, its bundled tools and its shortcuts from this PC. Your clients, videos and downloaded tools stay in your own folder.",
      dataDir, "Remove", StartUninstall, "Cancel", Close);
  }

  // ------------------------------------------------------------------ shared
  Process[] Running() {
    return Process.GetProcessesByName(Path.GetFileNameWithoutExtension(ExeName)).Where(p => {
      try { return p.MainModule.FileName.StartsWith(dir, StringComparison.OrdinalIgnoreCase); } catch { return true; }
    }).ToArray();
  }

  void AskToClose(Process[] running, Action carryOn, Action back) {
    Message("Redmoon Motion Studio is open",
      "Close it to continue. If Claude is working on a video, let it finish first; the conversation is kept and carries on next time.",
      null, "Close it and continue", () => {
        foreach (var p in running) { try { p.Kill(); p.WaitForExit(5000); } catch { } }
        System.Threading.Thread.Sleep(600);
        carryOn();
      }, "Back", back);
  }

  bool ReadTrailer() {
    try {
      using (var f = File.OpenRead(self)) {
        // Signing pads the file to a multiple of 8 bytes before the signature, so allow a few zero bytes after the trailer.
        long end = SignatureStart(f);
        int look = (int)Math.Min(end, TrailerSize + 16);
        f.Seek(end - look, SeekOrigin.Begin);
        var tail = new byte[look]; f.Read(tail, 0, look);
        var at = Encoding.ASCII.GetString(tail).LastIndexOf(Magic, StringComparison.Ordinal);
        if (at < TrailerSize - 8) return false;
        dataEnd = end - look + at + 8;
        var b = new byte[TrailerSize]; Array.Copy(tail, at + 8 - TrailerSize, b, 0, TrailerSize);
        stubLength = BitConverter.ToInt64(b, 0); unpackedBytes = BitConverter.ToInt64(b, 8);
        archiveHash = new byte[32]; Array.Copy(b, 16, archiveHash, 0, 32);
        uninstallerLength = BitConverter.ToInt64(b, 48);
        return stubLength > 0 && uninstallerLength >= 0 && stubLength + uninstallerLength < dataEnd - TrailerSize;
      }
    } catch { return false; }
  }

  /** Where a code signature starts (Windows appends it after everything else), or the file length if unsigned. */
  static long SignatureStart(FileStream f) {
    try {
      var r = new BinaryReader(f);
      f.Seek(0x3C, SeekOrigin.Begin); var pe = r.ReadInt32();
      f.Seek(pe + 24, SeekOrigin.Begin); var magic = r.ReadUInt16();
      f.Seek(pe + 24 + (magic == 0x20b ? 112 : 96) + 4 * 8, SeekOrigin.Begin);
      long at = r.ReadUInt32(), size = r.ReadUInt32();
      if (at > 0 && size > 0 && at + size <= f.Length) return at;
    } catch { }
    return f.Length;
  }

  static Stream Res(string name) {
    var s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
    if (s == null) throw new FileNotFoundException("missing resource " + name);
    return s;
  }
  static string ReadText(string name) { using (var r = new StreamReader(Res(name))) return r.ReadToEnd(); }
  string Extract(string name) {
    var dest = Path.Combine(temp, name.Replace('/', '\\'));
    if (File.Exists(dest)) return dest;
    Directory.CreateDirectory(Path.GetDirectoryName(dest));
    using (var s = Res(name)) using (var f = File.Create(dest)) s.CopyTo(f);
    return dest;
  }
  BitmapImage Bitmap(string name) {
    var b = new BitmapImage(); b.BeginInit(); b.CacheOption = BitmapCacheOption.OnLoad; b.UriSource = new Uri(Path.Combine(temp, name)); b.EndInit(); b.Freeze(); return b;
  }

  void Cleanup() {
    try { Directory.Delete(temp, true); } catch { }
    if (uninstall && self.StartsWith(Path.GetTempPath(), StringComparison.OrdinalIgnoreCase)) {
      try {
        Process.Start(new ProcessStartInfo("cmd.exe", "/c ping 127.0.0.1 -n 3 > nul & del /f /q \"" + self + "\"") { CreateNoWindow = true, UseShellExecute = false, WindowStyle = ProcessWindowStyle.Hidden });
      } catch { }
    }
  }

  void Log(string line) { try { File.AppendAllText(log, DateTime.Now.ToString("s") + " " + line + Environment.NewLine); } catch { } }

  static string Size(long b) { return b >= 1L << 30 ? (b / (double)(1L << 30)).ToString("0.0") + " GB" : Math.Max(1, b >> 20) + " MB"; }
  static long FolderSize(string d) { try { return Directory.Exists(d) ? new DirectoryInfo(Long(d)).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length) : 0; } catch { return 0; } }
  static string Long(string d) { return d.StartsWith(@"\\?\") ? d : @"\\?\" + Path.GetFullPath(d); }
  static int CountFiles(string d) { try { return Directory.EnumerateFiles(Long(d), "*", SearchOption.AllDirectories).Count(); } catch { return 1; } }
  static void TryDelete(string f) { try { if (File.Exists(f)) { File.SetAttributes(f, FileAttributes.Normal); File.Delete(f); } } catch { } }
  static void DeleteDir(string d) { DeleteDir(d, null); }
  /** Deletes a folder. Junctions are removed as links; what they point to is left alone. */
  static void DeleteDir(string d, Action perFile) {
    d = Long(d);
    var info = new DirectoryInfo(d);
    if ((info.Attributes & FileAttributes.ReparsePoint) != 0) { try { Directory.Delete(d, false); } catch { } return; }
    foreach (var f in Directory.GetFiles(d)) { TryDelete(f); if (perFile != null) perFile(); }
    foreach (var s in Directory.GetDirectories(d)) DeleteDir(s, perFile);
    try { Directory.Delete(d, false); } catch { }
  }

  // ------------------------------------------------------------------ the Windows folder picker (the modern one)
  string PickFolder(string start) {
    try {
      var dlg = (IFileDialog)new FileOpenDialogRCW();
      uint opts; dlg.GetOptions(out opts); dlg.SetOptions(opts | 0x20 | 0x40);   // pick folders, file system only
      dlg.SetTitle("Choose where to install Redmoon Motion Studio");
      if (Directory.Exists(start)) {
        IShellItem item; var iid = typeof(IShellItem).GUID;
        SHCreateItemFromParsingName(start, IntPtr.Zero, ref iid, out item);
        dlg.SetFolder(item);
      }
      var hwnd = new System.Windows.Interop.WindowInteropHelper(this).Handle;
      if (dlg.Show(hwnd) != 0) return null;
      IShellItem res; dlg.GetResult(out res);
      string path; res.GetDisplayName(0x80058000, out path);
      return path;
    } catch (Exception e) { Log("picker: " + e.Message); return null; }
  }

  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialogRCW { }
  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint c, IntPtr f); void SetFileTypeIndex(uint i); void GetFileTypeIndex(out uint i);
    void Advise(IntPtr e, out uint c); void Unadvise(uint c);
    void SetOptions(uint fos); void GetOptions(out uint fos);
    void SetDefaultFolder(IShellItem si); void SetFolder(IShellItem si); void GetFolder(out IShellItem si); void GetCurrentSelection(out IShellItem si);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string n); void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string n);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string t); void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string t);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string t);
    void GetResult(out IShellItem si);
  }
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem si);
    void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItem item);
}
