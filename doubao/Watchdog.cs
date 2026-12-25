using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Threading;

// Supervise only the timer. The daily marker and all sync decisions stay in Timer.cs.
class DoubaoWatchdog {
    static readonly string app = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string enabled = Path.Combine(app, "..", "enabled");

    static bool TimerPresent() {
        try {
            using (Mutex.OpenExisting(@"Local\WebChatBackup-Doubao-Timer")) return true;
        } catch (WaitHandleCannotBeOpenedException) {
            return false;
        }
    }

    static void Main() {
        bool owner;
        using (var guard = new Mutex(true, @"Local\WebChatBackup-Doubao-Watchdog", out owner)) {
            if (!owner) return;
            while (File.Exists(enabled)) {
                try {
                    if (!TimerPresent()) {
                        var start = new ProcessStartInfo(Path.Combine(app, "DoubaoTimer.exe"));
                        start.WorkingDirectory = app;
                        start.UseShellExecute = false;
                        start.CreateNoWindow = true;
                        using (var timer = Process.Start(start)) timer.WaitForExit();
                    }
                } catch (Win32Exception) {
                    // The executable may be temporarily unavailable. Retry without a tight loop.
                }
                if (File.Exists(enabled)) Thread.Sleep(5000);
            }
        }
    }
}
