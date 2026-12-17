using System;
using System.Diagnostics;
using System.Globalization;
using System.Threading;
using System.IO;
using System.Text;

class DoubaoTimer {
    static readonly string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WebChatBackup-Doubao");
    static readonly string enabled = Path.Combine(root, "enabled");
    static readonly string timer = Path.Combine(root, "timer.txt");
    static readonly string marker = Path.Combine(root, "last-daily.txt");
    static readonly TimeZoneInfo zone = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");

    static DateTime Now() {
        return TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, zone);
    }

    // A missed minute is skipped. A restart during that minute must not dispatch twice.
    internal static DateTime Next(DateTime now, DateTime last) {
        var due = now.Date.AddHours(22);
        if (last.Date >= now.Date) return last.Date.AddDays(1).AddHours(22);
        return now >= due.AddMinutes(1) ? due.AddDays(1) : due;
    }

    static void Status(string value) {
        File.WriteAllText(timer, Now().ToString("s")+" "+value+" PID="+Process.GetCurrentProcess().Id, Encoding.UTF8);
    }

    static string RunSync() {
        var info = new ProcessStartInfo(
            Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"),
            "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File \"" + Path.Combine(root,"Setup.ps1") + "\" -Mode Sync");
        info.CreateNoWindow = true;
        info.UseShellExecute = false;
        info.WorkingDirectory = root;
        try {
            using (var p = Process.Start(info)) {
                p.WaitForExit();
                return "result=" + p.ExitCode;
            }
        } catch { return "launch-error"; }
    }

    [STAThread]
    static void Main() {
        bool owner;
        using (var mutex = new Mutex(true, @"Local\WebChatBackup-Doubao-Timer", out owner)) {
            if (!owner) return;
            try {
                var last = File.Exists(marker)
                    ? DateTime.ParseExact(File.ReadAllText(marker).Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture)
                    : DateTime.MinValue;
                var announced = DateTime.MinValue;
                while (File.Exists(enabled)) {
                    var now = Now();
                    var next = Next(now, last);
                    if (now >= next) {
                        // Record dispatch before launching so failures or restarts cannot repeat a write.
                        last = now.Date;
                        File.WriteAllText(marker, last.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), Encoding.UTF8);
                        Status("running");
                        string result = RunSync();
                        announced = Next(Now(), last);
                        Status(result+" next="+announced.ToString("s"));
                    } else if (announced != next) {
                        announced = next;
                        Status("waiting next="+next.ToString("s"));
                    }
                    Thread.Sleep(3000);
                }
                Status("paused");
            } catch {
                Environment.ExitCode = 1;
                try { Status("timer-error"); } catch (IOException) { }
            }
        }
    }
}
