using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Security;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Windows.Data.Xml.Dom;
using Windows.UI.Notifications;

namespace Dphs.Documents
{
    internal static class WindowsShell
    {
        public const string Title = "공공의료지원과 문서함";
        public const string AppId = "DPHS.Portal.Documents";
        public static readonly string Installed = Path.Combine(Vault.Root, "DPHS-Documents.exe");
        private static readonly string Shortcut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), Title + " 알림.lnk");
        private const string Settings = @"Software\DPHS\Documents";
        private const string Commands = @"Software\Classes\DPHS.Documents.Commands";
        private const string Menu = @"Software\Classes\*\shell\DPHS.Documents";
        private const string Run = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string Removal = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\DPHS.Documents";
        private static string Exe { get { return "\"" + Installed + "\""; } }
        public static bool Local { get { return String.Equals(Application.ExecutablePath, Installed, StringComparison.OrdinalIgnoreCase); } }
        public static string Installation
        {
            get { using (var key = Registry.CurrentUser.OpenSubKey(Settings)) return key == null ? null : key.GetValue("Installation") as string; }
        }
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        public static extern int SetCurrentProcessExplicitAppUserModelID(string id);
        [DllImport("shell32.dll")]
        private static extern void SHChangeNotify(int change, uint flags, IntPtr item1, IntPtr item2);
        private static void RefreshExplorer() { SHChangeNotify(0x08000000, 0x2000, IntPtr.Zero, IntPtr.Zero); }

        public static void Visit(string address)
        {
            if (!address.StartsWith(Portal.Home, StringComparison.Ordinal)) throw new PortalError("문서함 주소를 확인해 주세요.");
            try { Process.Start(new ProcessStartInfo(address) { UseShellExecute = true }); }
            catch { throw new PortalError("기본 브라우저를 열 수 없습니다. 연결 주소를 복사해 승인된 브라우저에서 열어 주세요."); }
        }
        public static void StartInstalled(string command)
        {
            Process.Start(new ProcessStartInfo(Installed, command) { UseShellExecute = false, WorkingDirectory = Vault.Root });
        }
        public static string UploadCommand(Folder folder)
        {
            return Exe + " --upload " + folder.id.ToString(CultureInfo.InvariantCulture) + " " + folder.Stamp + " \"%1\"";
        }
        public static string Label(string name)
        {
            return Regex.Replace(name, @"[\p{Cc}\p{Cf}]", " ").Trim().Replace("&", "&&");
        }
        public static string[] Labels(Folder[] folders)
        {
            string[] names = folders.Select(f => Label(f.name)).ToArray();
            string[] shortNames = names.Select(x => Regex.Replace(x, @"^(?:20)?[0-9]{2}년\s+", "")).ToArray();
            return shortNames.Select((s,i) => s.Length > 0 && !s.StartsWith("@") && shortNames.Count(x => x == s) == 1
                ? s : (names[i].StartsWith("@") ? "분류 · " : "") + names[i]).ToArray();
        }
        public static void UpdateMenu(Folder[] folders, Preferences prefs, bool force = false)
        {
            string stamp = Folder.Fingerprint(String.Join("|", folders.Select(f => f.id + ":" + f.Stamp)));
            if (!force && stamp == prefs.MenuStamp) return;
            string[] names = Labels(folders);
            using (var list = Registry.CurrentUser.CreateSubKey(Commands + @"\shell"))
            {
                var keep = new HashSet<string>();
                for (int i = 0; i < folders.Length; i++)
                {
                    string index = "folder" + i.ToString("D5", CultureInfo.InvariantCulture);
                    keep.Add(index);
                    using (var verb = list.CreateSubKey(index))
                    {
                        verb.SetValue("MUIVerb", names[i]);
                        verb.SetValue("MultiSelectModel", "Document");
                        using (var command = verb.CreateSubKey("command")) command.SetValue("", UploadCommand(folders[i]));
                    }
                }
                foreach (string old in list.GetSubKeyNames())
                    if (old.StartsWith("folder") && !keep.Contains(old)) list.DeleteSubKeyTree(old, false);
            }
            if (folders.Length > 0)
                using (var menu = Registry.CurrentUser.CreateSubKey(Menu))
                {
                    menu.SetValue("MUIVerb", Title + "에 넣기");
                    menu.SetValue("Icon", Exe + ",0");
                    menu.SetValue("MultiSelectModel", "Document");
                    menu.SetValue("ExtendedSubCommandsKey", "DPHS.Documents.Commands");
                }
            else Registry.CurrentUser.DeleteSubKeyTree(Menu, false);
            prefs.MenuStamp = stamp;
            RefreshExplorer();
        }
        public static void StartWithWindows(bool enabled)
        {
            using (var key = Registry.CurrentUser.CreateSubKey(Run))
            {
                if (enabled) key.SetValue(AppId, Exe + " --tray");
                else key.DeleteValue(AppId, false);
            }
        }
        public static void Register(Preferences prefs, Folder[] folders, Credentials session)
        {
            Directory.CreateDirectory(Vault.Root);
            if (!Local)
            {
                if (File.Exists(Installed) && (File.GetAttributes(Installed) & FileAttributes.ReparsePoint) != 0)
                    throw new PortalError("기존 설치 위치를 확인하세요.");
                File.Copy(Application.ExecutablePath, Installed, true);
            }
            Vault.Save(Vault.Token, session);
            WindowsShortcut.Create(Shortcut, Installed, AppId);
            using (var app = Registry.CurrentUser.CreateSubKey(Removal))
            {
                app.SetValue("DisplayName", Title + " 알림");
                app.SetValue("DisplayIcon", Exe + ",0");
                app.SetValue("DisplayVersion", Application.ProductVersion);
                app.SetValue("InstallLocation", Vault.Root);
                app.SetValue("UninstallString", Exe + " --remove");
                app.SetValue("NoModify", 1);
                app.SetValue("NoRepair", 1);
            }
            UpdateMenu(folders, prefs, true);
            StartWithWindows(prefs.AutoStart);
            Vault.Save(Vault.Config, prefs);
            using (var key = Registry.CurrentUser.CreateSubKey(Settings))
                key.SetValue("Installation", Guid.NewGuid().ToString("N"));
        }
        public static void ClearQueue()
        {
            if (!Directory.Exists(Vault.Queue)) return;
            foreach (var file in Directory.GetFiles(Vault.Queue, "*.job"))
            {
                Guid id;
                if (Guid.TryParseExact(Path.GetFileNameWithoutExtension(file), "N", out id)) File.Delete(file);
            }
        }
        public static void Deactivate()
        {
            StartWithWindows(false);
            Registry.CurrentUser.DeleteSubKeyTree(Menu, false);
            Registry.CurrentUser.DeleteSubKeyTree(Commands, false);
            RefreshExplorer();
            try { ToastNotificationManager.History.Clear(AppId); } catch { /* Older Windows builds. */ }
            File.Delete(Vault.Token);
            ClearQueue();
            Registry.CurrentUser.DeleteSubKeyTree(Settings, false);
        }
        public static void Remove()
        {
            Deactivate();
            File.Delete(Shortcut);
            File.Delete(Vault.Config);
            Registry.CurrentUser.DeleteSubKeyTree(Removal, false);
            if (!Local && File.Exists(Installed)) File.Delete(Installed);
        }
    }

    // Per-user Start menu link gives the unpackaged Win32 app a stable identity for Windows notifications.
    internal static class WindowsShortcut
    {
        [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
        private class ShellLink { }
        [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface ILink
        {
            void GetPath(); void GetIdList(); void SetIdList(); void GetDescription();
            void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string value);
            void GetWorkingDirectory();
            void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string value);
            void GetArguments();
            void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string value);
            void GetHotkey(); void SetHotkey(); void GetShowCmd(); void SetShowCmd(); void GetIconLocation();
            void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string value, int index);
            void SetRelativePath(); void Resolve();
            void SetPath([MarshalAs(UnmanagedType.LPWStr)] string value);
        }
        [StructLayout(LayoutKind.Sequential, Pack=4)]
        private struct Key { public Guid format; public uint id; }
        [StructLayout(LayoutKind.Sequential)]
        private struct Prop { public ushort kind, a, b, c; public IntPtr data, tail; }
        [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IStore
        {
            void GetCount(); void GetAt(); void GetValue(); void SetValue(ref Key key, ref Prop value); void Commit();
        }
        public static void Create(string path, string target, string appId)
        {
            var link = (ILink)new ShellLink();
            try
            {
                link.SetPath(target);
                link.SetWorkingDirectory(Path.GetDirectoryName(target));
                link.SetArguments("--settings");
                link.SetIconLocation(target, 0);
                link.SetDescription(WindowsShell.Title + " 알림 및 우클릭 업로드 설정");
                var store = (IStore)link;
                var key = new Key { format = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), id = 5 };
                var value = new Prop { kind = 31, data = Marshal.StringToCoTaskMemUni(appId) };
                try { store.SetValue(ref key, ref value); }
                finally { Marshal.FreeCoTaskMem(value.data); }
                // Protocol-only activation. No COM server or custom URL scheme is installed.
                key.id = 26;
                value = new Prop { kind = 72, data = Marshal.AllocCoTaskMem(16) };
                try
                {
                    Marshal.Copy(new Guid("F59AC51D-28AF-44D8-84CA-01D0F903A76C").ToByteArray(), 0, value.data, 16);
                    store.SetValue(ref key, ref value);
                }
                finally { Marshal.FreeCoTaskMem(value.data); }
                store.Commit();
                ((IPersistFile)link).Save(path, true);
            }
            finally { Marshal.FinalReleaseComObject(link); }
        }
    }

    internal static class Alerts
    {
        private static string Clean(string text)
        {
            text = Regex.Replace(text ?? "", @"[\p{Cc}\p{Cf}]", " ").Trim();
            if (text.Length > 95) text = text.Substring(0, Char.IsHighSurrogate(text[94]) ? 94 : 95) + "…";
            return SecurityElement.Escape(text);
        }
        public static string ToastXml(string title, string body, long id)
        {
            return "<toast activationType=\"protocol\" launch=\"" + SecurityElement.Escape(Portal.Document(id))
                + "\"><visual><binding template=\"ToastGeneric\"><text>" + Clean(title) + "</text><text>"
                + Clean(body) + "</text></binding></visual></toast>";
        }
        public static bool Show(string title, string body, long id)
        {
            try
            {
                var xml = new XmlDocument();
                xml.LoadXml(ToastXml(title, body, id));
                var notifier = ToastNotificationManager.CreateToastNotifier(WindowsShell.AppId);
                if (notifier.Setting == NotificationSetting.Enabled)
                    notifier.Show(new ToastNotification(xml) { ExpirationTime = DateTimeOffset.Now.AddHours(4) });
                return true;
            }
            catch { return false; }
        }
    }
}
