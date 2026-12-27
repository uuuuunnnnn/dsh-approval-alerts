# Long-lived Win32 taskbar flash helper for the approval-alerts plugin.
# The Host starts one hidden PowerShell process. Commands arrive on stdin:
#   START  -> flash the largest visible top-level window owned by -OwnerPid
#   STOP   -> stop flashing the windows started by the last START
#   QUIT   -> exit
param(
  [Parameter(Mandatory = $true)]
  [ValidateRange(1, 4294967295)]
  [uint32]$OwnerPid
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class DshApprovalAlertsFlash
{
    private const uint GW_OWNER = 4;
    private const uint FLASHW_STOP = 0;
    private const uint FLASHW_ALL = 3;
    private const uint FLASHW_TIMERNOFG = 12;
    private static readonly List<IntPtr> targets = new List<IntPtr>();

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FLASHWINFO
    {
        public uint cbSize;
        public IntPtr hwnd;
        public uint dwFlags;
        public uint uCount;
        public uint dwTimeout;
    }

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    private static extern IntPtr GetWindow(IntPtr hWnd, uint command);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int capacity);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool FlashWindowEx(ref FLASHWINFO info);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    private delegate void CandidateVisitor(IntPtr hWnd);

    private static void VisitCandidates(uint ownerProcessId, CandidateVisitor visitor)
    {
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            if (!IsWindowVisible(hWnd)) return true;
            if (GetWindow(hWnd, GW_OWNER) != IntPtr.Zero) return true;

            uint processId;
            GetWindowThreadProcessId(hWnd, out processId);

            StringBuilder title = new StringBuilder(512);
            GetWindowText(hWnd, title, title.Capacity);
            if (title.Length == 0) return true;

            RECT rect;
            if (!GetWindowRect(hWnd, out rect)) return true;
            long width = (long)rect.Right - rect.Left;
            long height = (long)rect.Bottom - rect.Top;
            // A minimized window can report a tiny/off-screen rectangle. Its
            // taskbar button still exists and is exactly where the flash is
            // most useful, so only size-filter non-minimized windows.
            if (!IsIconic(hWnd) && (width < 200 || height < 150)) return true;

            // First preference: a visible top-level window owned by the
            // Desktop Host's parent process (the normal Electron layout).
            // Fallback: any visible top-level window whose title carries the
            // product name. This covers launchers that host the page in a
            // sibling browser process and the web UI open in a browser.
            bool ownedByParent = ownerProcessId != 0 && processId == ownerProcessId;
            bool titledForProduct = title.ToString().IndexOf("DeepSeek Harness", StringComparison.OrdinalIgnoreCase) >= 0;
            if (ownedByParent || titledForProduct) visitor(hWnd);
            return true;
        }, IntPtr.Zero);
    }

    private static List<IntPtr> FindTargets(uint ownerProcessId)
    {
        List<IntPtr> owned = new List<IntPtr>();
        List<IntPtr> titled = new List<IntPtr>();
        VisitCandidates(ownerProcessId, delegate(IntPtr hWnd)
        {
            uint processId;
            GetWindowThreadProcessId(hWnd, out processId);
            if (ownerProcessId != 0 && processId == ownerProcessId) owned.Add(hWnd);
            else titled.Add(hWnd);
        });
        return owned.Count > 0 ? owned : titled;
    }

    public static string Start(uint ownerProcessId)
    {
        List<IntPtr> found = FindTargets(ownerProcessId);
        if (found.Count == 0) return "NO_WINDOW";

        // Re-arm on every new request, including when the previous request is
        // still pending and the user has focused the window in the meantime.
        targets.Clear();
        targets.AddRange(found);

        int attempted = 0;
        IntPtr foreground = GetForegroundWindow();
        foreach (IntPtr hwnd in targets)
        {
            FLASHWINFO info = new FLASHWINFO();
            info.cbSize = (uint)Marshal.SizeOf(typeof(FLASHWINFO));
            info.hwnd = hwnd;
            info.dwFlags = FLASHW_ALL | FLASHW_TIMERNOFG;
            info.uCount = 0;
            info.dwTimeout = 0;
            // The BOOL result reports whether the window was active before the
            // call, not whether the request was accepted, so do not treat a
            // foreground target's false result as a failure.
            FlashWindowEx(ref info);
            attempted++;
        }
        return "FLASH " + attempted.ToString() + (foreground == targets[0] ? " (foreground)" : "");
    }

    public static string Stop()
    {
        int count = targets.Count;
        foreach (IntPtr hwnd in targets)
        {
            if (!IsWindow(hwnd)) continue;
            FLASHWINFO info = new FLASHWINFO();
            info.cbSize = (uint)Marshal.SizeOf(typeof(FLASHWINFO));
            info.hwnd = hwnd;
            info.dwFlags = FLASHW_STOP;
            info.uCount = 0;
            info.dwTimeout = 0;
            FlashWindowEx(ref info);
        }
        targets.Clear();
        return count == 0 ? "STOP_IDLE" : "STOP";
    }
}
'@

try {
  Add-Type -TypeDefinition $source -Language CSharp
  [Console]::Out.WriteLine('READY')
  [Console]::Out.Flush()

  while ($null -ne ($line = [Console]::In.ReadLine())) {
    $command = $line.Trim().ToUpperInvariant()
    if ($command -eq 'QUIT') { break }
    if ($command -eq 'START') {
      $reply = [DshApprovalAlertsFlash]::Start($OwnerPid)
    } elseif ($command -eq 'STOP') {
      $reply = [DshApprovalAlertsFlash]::Stop()
    } elseif ($command -eq 'PING') {
      $reply = 'PONG'
    } else {
      $reply = 'UNKNOWN'
    }
    [Console]::Out.WriteLine($reply)
    [Console]::Out.Flush()
  }
} catch {
  [Console]::Error.WriteLine($_.Exception.ToString())
  [Console]::Out.WriteLine('ERROR')
  [Console]::Out.Flush()
  exit 1
}
