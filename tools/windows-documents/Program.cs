using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Security.Principal;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

[assembly: AssemblyTitle("공공의료지원과 문서함 알림")]
[assembly: AssemblyDescription("Windows 문서함 알림 및 탐색기 업로드")]
[assembly: AssemblyProduct("공공의료지원과 문서함")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace Dphs.Documents
{
    internal static class Program
    {
        private static readonly string Prefix = @"Local\DPHS.Documents." + WindowsIdentity.GetCurrent().User.Value;
        public static void Error(string message)
        {
            MessageBox.Show(message, WindowsShell.Title, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        [STAThread]
        private static void Main(string[] args)
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            WindowsShell.SetCurrentProcessExplicitAppUserModelID(WindowsShell.AppId);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.ThreadException += delegate(object sender, ThreadExceptionEventArgs e) { Error(PortalError.Explain(e.Exception)); };
            try { Run(args); }
            catch (Exception ex) { Error(PortalError.Explain(ex)); }
        }
        private static void Run(string[] args)
        {
            string command = args.Length == 0 ? "--settings" : args[0];
            bool upload = command == "--upload";
            bool remove = command == "--remove";
            bool tray = command == "--tray";
            if (!upload && !remove && !tray && command != "--settings" && command != "--installed") return;
            if (!WindowsShell.Local && args.Length > 0) return;
            if (upload)
            {
                var job = Upload.FromArgs(args, WindowsShell.Installation);
                job.RememberFile();
                Vault.Save(Path.Combine(Vault.Queue, job.Id.ToString("N") + ".job"), job);
            }
            bool created;
            string start = null;
            using (var gate = new Mutex(true, Prefix + ".main", out created))
            using (var settings = new EventWaitHandle(false, EventResetMode.AutoReset, Prefix + ".settings"))
            using (var uninstall = new EventWaitHandle(false, EventResetMode.AutoReset, Prefix + ".remove"))
            {
                if (!created)
                {
                    if (remove) uninstall.Set();
                    else if (!upload && !tray) settings.Set();
                    return;
                }
                try
                {
                    bool installed = File.Exists(WindowsShell.Installed) && File.Exists(Vault.Token) && !String.IsNullOrEmpty(WindowsShell.Installation);
                    if (!installed && remove)
                    {
                        if (AskRemove()) { WindowsShell.Remove(); FinishRemoval(); }
                        return;
                    }
                    if (!installed)
                    {
                        if (tray || command == "--installed") return;
                        if (upload) throw new PortalError("문서함을 다시 연결한 뒤 파일을 선택해 주세요.");
                        using (var window = new Setup())
                        {
                            Application.Run(window);
                            if (window.Installed) start = "--installed";
                        }
                    }
                    else if (!WindowsShell.Local) start = "--settings";
                    else using (var context = new Resident(command, settings, uninstall)) Application.Run(context);
                }
                finally { gate.ReleaseMutex(); }
            }
            if (start != null)
            {
                try { WindowsShell.StartInstalled(start); }
                catch { throw new PortalError("설정은 저장됐지만 알림 프로그램을 시작하지 못했습니다. 시작 메뉴에서 문서함 알림을 여세요."); }
            }
        }
        public static bool AskRemove()
        {
            return MessageBox.Show("이 Windows 계정의 알림, 우클릭 메뉴와 저장된 연결 정보를 제거할까요?\r\n문서함 파일과 브라우저 기기 승인은 유지됩니다.",
                WindowsShell.Title, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        }
        public static void FinishRemoval()
        {
            string detail = "";
            if (WindowsShell.Local)
            {
                // A running Win32 image is locked. Discard the inactive image in the user's temporary directory.
                try { File.Move(WindowsShell.Installed, Path.Combine(Path.GetTempPath(), "DPHS-Documents-" + Guid.NewGuid().ToString("N") + ".removed")); }
                catch { detail = "\r\n창을 닫은 뒤 남은 실행 파일을 삭제할 수 있습니다.\r\n" + WindowsShell.Installed; }
            }
            MessageBox.Show("문서함 알림과 우클릭 메뉴를 제거했습니다." + detail, WindowsShell.Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
    }

    internal sealed class Resident : ApplicationContext
    {
        private readonly NotifyIcon icon;
        private readonly System.Windows.Forms.Timer tick;
        private readonly EventWaitHandle showSignal, removeSignal;
        private readonly Preferences prefs;
        private readonly Portal api;
        private readonly string installation;
        private readonly string command;
        private readonly ToolStripMenuItem status;
        private bool running, closing, initial = true, firstTick = true, removePending, exitPending;
        private bool knownOffline;
        private long lastDocument;
        private DateTime next = DateTime.MinValue;
        private Folder[] folders = new Folder[0];
        private Options options;
        private int failures;

        public Resident(string initialCommand, EventWaitHandle settings, EventWaitHandle remove)
        {
            command = initialCommand;
            showSignal = settings; removeSignal = remove;
            installation = WindowsShell.Installation;
            prefs = File.Exists(Vault.Config) ? Vault.Read<Preferences>(Vault.Config) : new Preferences();
            api = new Portal(Vault.Read<Credentials>(Vault.Token), value => Vault.Save(Vault.Token, value));
            status = new ToolStripMenuItem("연결 확인 중…") { Enabled = false };
            var menu = new ContextMenuStrip();
            menu.Items.Add(status);
            menu.Items.Add("문서함 열기", null, delegate { Visit(0); });
            menu.Items.Add("알림 설정", null, delegate { Settings(); });
            menu.Items.Add("지금 동기화", null, delegate { next = DateTime.MinValue; });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("연결 해제 및 제거", null, delegate { removePending = true; });
            menu.Items.Add("종료", null, delegate { exitPending = true; });
            icon = new NotifyIcon { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath),
                Visible = true, Text = WindowsShell.Title, ContextMenuStrip = menu };
            icon.DoubleClick += delegate { Settings(); };
            icon.BalloonTipClicked += delegate { Visit(lastDocument); };
            tick = new System.Windows.Forms.Timer { Interval = 500 };
            tick.Tick += async delegate { await Tick(); };
            tick.Start();
        }
        private void Visit(long id)
        {
            try { WindowsShell.Visit(Portal.Document(id)); }
            catch (Exception ex) { Program.Error(PortalError.Explain(ex)); }
        }
        private void Settings()
        {
            if (closing) return;
            if (options == null || options.IsDisposed)
                options = new Options(prefs, folders, delegate { Notify("문서함 알림 테스트", "새 자료가 올라오면 이곳에 알려 드립니다.", 0); },
                    delegate { removePending = true; });
            options.Status(status.Text, folders);
            options.Present();
        }
        private void SetStatus(string value)
        {
            status.Text = value;
            if (options != null && !options.IsDisposed) options.Status(value, folders);
        }
        private void Notify(string title, string text, long document)
        {
            if (Alerts.Show(title, text, document)) return;
            lastDocument = document;
            icon.ShowBalloonTip(5000, title, text, ToolTipIcon.Info);
        }
        private void Present(Snapshot snapshot)
        {
            var entries = snapshot.events.Where(prefs.Show).ToArray();
            if (entries.Length > 3)
            {
                Notify("새 자료 " + entries.Length + "건", "문서함에서 새로 올라온 자료를 확인하세요.", 0);
                return;
            }
            foreach (var entry in entries)
            {
                string title = entry.category + (entry.version > 1 ? " · 새 버전" : " · 새 자료");
                string text = prefs.ShowNames ? entry.actor + " · " + entry.name : entry.actor + " 님이 자료를 올렸습니다.";
                Notify(title, text, entry.id);
            }
        }
        private async Task Remove()
        {
            removePending = false;
            if (!Program.AskRemove()) return;
            SetStatus("문서함 연결 해제 중…");
            try { await api.Unlink(); }
            catch
            {
                if (MessageBox.Show("서버에 연결되지 않아 PC에서만 제거할 수 있습니다. 문서함 상단 Windows 설정에서도 연결을 해제해 주세요.\r\n지금 PC에서 제거할까요?",
                    WindowsShell.Title, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
                { next = DateTime.MinValue; return; }
            }
            WindowsShell.Remove();
            Program.FinishRemoval();
            Stop();
        }
        private void Stop()
        {
            closing = true;
            if (options != null && !options.IsDisposed) options.Close();
            tick.Stop();
            icon.Visible = false;
            ExitThread();
        }
        private void Disconnected()
        {
            WindowsShell.Deactivate();
            Notify("문서함 연결이 해제됐습니다", "우클릭 메뉴와 알림을 중지했습니다. 다시 사용하려면 시작 메뉴에서 문서함 알림을 여세요.", 0);
            Stop();
        }
        private async Task<bool> Sync()
        {
            var snapshot = await api.Sync(prefs.Cursor, initial);
            if (!snapshot.Connected) { Disconnected(); return false; }
            folders = snapshot.folders;
            string previous = prefs.MenuStamp;
            WindowsShell.UpdateMenu(folders, prefs, initial);
            if (prefs.Cursor != snapshot.cursor || previous != prefs.MenuStamp)
            {
                prefs.Cursor = snapshot.cursor;
                Vault.Save(Vault.Config, prefs);
            }
            Present(snapshot);
            failures = 0;
            SetStatus("연결됨  ·  " + folders.Length + "개 분류  ·  " + DateTime.Now.ToString("HH:mm") + " 확인");
            if (knownOffline) { knownOffline = false; tick.Interval = 500; }
            if (initial && command == "--installed")
                Notify("문서함 연결 완료", "파일을 우클릭해 원하는 분류에 바로 올릴 수 있습니다.", 0);
            initial = false;
            next = DateTime.UtcNow.AddSeconds(30);
            return true;
        }
        private async Task FileJob(string path)
        {
            Upload job;
            try
            {
                job = Vault.Read<Upload>(path);
                if (!job.Current(installation)) throw new PortalError("오래된 요청은 보내지 않았습니다. 파일을 다시 선택해 주세요.");
                if (!await Sync()) { Program.Error("연결이 해제되어 파일을 보내지 않았습니다."); return; }
                var folder = folders.FirstOrDefault(f => f.id == job.Category && f.Stamp == job.Stamp);
                if (folder == null) throw new PortalError("분류가 변경됐습니다. 우클릭 메뉴에서 다시 선택해 주세요.");
                SetStatus(folder.name + "에 올리는 중…");
                using (var input = job.Open())
                {
                    long document = await api.Send(job, folder, input);
                    SetStatus(folder.name + " · 업로드 완료");
                    Notify(folder.name + " · 업로드 완료", prefs.ShowNames ? Path.GetFileName(job.FilePath) : "파일을 문서함에 등록했습니다.", document);
                }
            }
            catch (SessionExpired) { throw; }
            catch (Exception ex)
            {
                SetStatus("전송 결과를 확인해 주세요.");
                Program.Error("업로드 완료를 확인하지 못했습니다.\r\n" + PortalError.Explain(ex) + "\r\n다시 올리기 전에 문서함을 확인해 주세요.");
            }
            finally { File.Delete(path); }
        }
        private async Task Tick()
        {
            if (running || closing) return;
            running = true;
            try
            {
                bool first = firstTick;
                firstTick = false;
                if (exitPending) { Stop(); return; }
                if (removePending || removeSignal.WaitOne(0) || (first && command == "--remove")) { await Remove(); return; }
                if (showSignal.WaitOne(0) || (first && command == "--settings")) Settings();
                string path = Directory.Exists(Vault.Queue) ? Directory.EnumerateFiles(Vault.Queue, "*.job").FirstOrDefault() : null;
                if (path != null) await FileJob(path);
                else if (DateTime.UtcNow >= next) await Sync();
            }
            catch (Exception ex)
            {
                if (ex is SessionExpired)
                {
                    WindowsShell.Deactivate();
                    Program.Error(ex.Message);
                    Stop();
                    return;
                }
                knownOffline = true;
                tick.Interval = 1000;
                string message = PortalError.Explain(ex);
                SetStatus(message);
                if (++failures == 1 && (command == "--installed" || options != null))
                    Notify("문서함 연결을 다시 확인합니다", message, 0);
                next = DateTime.UtcNow.AddSeconds(Math.Min(180, failures * 30));
            }
            finally { running = false; }
        }
        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                tick.Dispose();
                icon.ContextMenuStrip.Dispose();
                icon.Dispose();
                api.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
