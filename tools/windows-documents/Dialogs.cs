using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Dphs.Documents
{
    internal class Window : Form
    {
        protected static readonly Color Ink = Color.FromArgb(23, 46, 62);
        protected static readonly Color Subtle = Color.FromArgb(67, 88, 104);
        protected static readonly Color Accent = Color.FromArgb(10, 112, 99);
        protected static readonly Color Tint = Color.FromArgb(231, 243, 241);
        protected Window(int height)
        {
            AutoScaleDimensions = new SizeF(96, 96);
            AutoScaleMode = AutoScaleMode.Dpi;
            Text = WindowsShell.Title;
            ClientSize = new Size(468, height);
            BackColor = Color.White;
            ForeColor = Ink;
            Font = new Font("맑은 고딕", 10, FontStyle.Regular);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        }
        protected Label Note(string text, int y, int height, float size = 10, bool bold = false)
        {
            var control = new Label { Left = 26, Top = y, Width = 416, Height = height, Text = text, UseMnemonic = false,
                TextAlign = ContentAlignment.MiddleLeft, ForeColor = bold ? Ink : Subtle,
                Font = new Font(Font.FontFamily, size, bold ? FontStyle.Bold : FontStyle.Regular) };
            Controls.Add(control);
            return control;
        }
        protected Button ActionButton(string text, int x, int y, int width, bool primary, EventHandler click)
        {
            var button = new Button { Text = text, Left = x, Top = y, Height = 42, Width = width, FlatStyle = FlatStyle.Flat,
                BackColor = primary ? Accent : Tint, ForeColor = primary ? Color.White : Ink, Cursor = Cursors.Hand,
                Font = new Font(Font.FontFamily, 10, FontStyle.Bold), UseVisualStyleBackColor = false };
            button.FlatAppearance.BorderSize = 0;
            button.Click += click;
            Controls.Add(button);
            return button;
        }
        protected CheckBox Toggle(string text, int y, bool enabled)
        {
            var check = new CheckBox { Text = text, Left = 28, Top = y, Height = 30, Width = 414, Checked = enabled };
            Controls.Add(check);
            return check;
        }
        public void Present()
        {
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Show();
            Activate();
        }
    }

    internal sealed class Setup : Window
    {
        private readonly Label code, details;
        private readonly CheckBox auto;
        private readonly Button revisit, copy;
        private readonly Portal api;
        private readonly Timer poll = new Timer { Interval = 2200 };
        private Credentials session;
        private Challenge request;
        private DateTime deadline;
        private bool active, registering;
        public bool Installed { get; private set; }

        public Setup() : base(425)
        {
            Text += " · Windows 연결";
            Note("문서함을 이 PC에 연결", 20, 40, 17, true);
            Note("문서함과 아래 코드가 같을 때만 브라우저에서 연결하세요.\r\n연결하면 우클릭 업로드와 새 자료 알림이 설치됩니다.", 67, 53);
            code = Note("연결 준비 중", 136, 70, 21, true);
            code.TextAlign = ContentAlignment.MiddleCenter;
            code.ForeColor = Accent; code.BackColor = Tint;
            details = Note("승인된 문서함을 여는 중입니다.", 214, 64, 9.5f);
            auto = Toggle("Windows 로그인 시 알림 프로그램 시작", 284, true);
            copy = ActionButton("연결 주소 복사", 26, 323, 157, false, Copy);
            revisit = ActionButton("문서함 다시 열기", 193, 323, 249, true, OpenPortal);
            copy.Enabled = revisit.Enabled = false;
            Note("원하지 않으면 이 창을 닫으세요. 관리자 권한이 필요 없습니다.", 374, 35, 9);
            api = new Portal(null, value => session = value);
            Shown += async delegate { await Begin(); };
            poll.Tick += async delegate { await Check(); };
            FormClosing += delegate(object sender, FormClosingEventArgs e) { if (registering) e.Cancel = true; };
            FormClosed += delegate { poll.Dispose(); api.Dispose(); };
        }
        private void Copy(object sender, EventArgs e)
        {
            try { Clipboard.SetText(request.Link); details.Text = "주소를 복사했습니다. 기기 승인을 받은 브라우저에 붙여 넣으세요."; }
            catch { details.Text = "주소를 복사할 수 없습니다. 잠시 후 다시 시도하세요."; }
        }
        private async void OpenPortal(object sender, EventArgs e)
        {
            if (request == null || DateTime.UtcNow >= deadline) { await Begin(); return; }
            try { WindowsShell.Visit(request.Link); }
            catch (Exception ex) { details.Text = PortalError.Explain(ex); }
        }
        private void Failed(string message)
        {
            poll.Stop();
            details.Text = message;
            code.Text = "다시 연결";
            request = null;
            copy.Enabled = false; revisit.Enabled = true; auto.Enabled = true;
            revisit.Text = "새 연결 요청";
        }
        private async Task Begin()
        {
            if (active || registering) return;
            active = true;
            poll.Stop();
            copy.Enabled = revisit.Enabled = false;
            code.Text = "연결 준비 중";
            try
            {
                request = await api.Start();
                if (IsDisposed) return;
                if (request == null || request.Link.Length < 1) throw new PortalError("연결 코드를 다시 요청하세요.");
                deadline = DateTime.UtcNow.AddMinutes(5);
                code.Text = request.code;
                details.Text = "코드는 5분 동안 유효합니다. 승인받은 브라우저가 다르면 ‘연결 주소 복사’를 눌러 그 브라우저에서 열어 주세요.";
                revisit.Text = "문서함 다시 열기";
                copy.Enabled = revisit.Enabled = true;
                poll.Start();
                OpenPortal(this, EventArgs.Empty);
            }
            catch (Exception ex) { if (!IsDisposed) Failed(PortalError.Explain(ex)); }
            finally { active = false; }
        }
        private async Task Check()
        {
            if (active || registering || request == null) return;
            if (DateTime.UtcNow >= deadline) { Failed("코드가 만료됐습니다. 새 연결을 요청해 주세요."); return; }
            active = true;
            string failed = null;
            try
            {
                var snapshot = await api.Sync(null, false);
                if (IsDisposed || request == null || snapshot.state == "pending") return;
                if (!snapshot.Connected) { Failed("연결이 취소되었거나 만료되었습니다."); return; }
                poll.Stop();
                registering = true;
                auto.Enabled = copy.Enabled = revisit.Enabled = false;
                code.Text = "연결 중";
                details.Text = "탐색기 메뉴와 알림 설정을 저장하고 있습니다.";
                var prefs = new Preferences { AutoStart = auto.Checked, Cursor = snapshot.cursor };
                WindowsShell.Register(prefs, snapshot.folders, session);
                Installed = true;
                registering = false;
                Close();
            }
            catch (Exception ex)
            {
                if (IsDisposed) return;
                if (registering)
                {
                    failed = "설치를 완료하지 못했습니다. " + PortalError.Explain(ex);
                }
                else details.Text = PortalError.Explain(ex) + " 다시 확인 중입니다.";
            }
            finally { active = false; }
            if (failed != null)
            {
                try { await api.Unlink(); } catch { }
                try { WindowsShell.Remove(); } catch { }
                registering = false;
                Failed(failed);
            }
        }
    }

    internal sealed class Options : Window
    {
        private readonly Label detail;
        private readonly CheckBox notify, names, auto;
        private readonly CheckedListBox folders;
        private readonly Preferences prefs;
        public Options(Preferences preferences, Folder[] categories, Action test, Action remove) : base(556)
        {
            prefs = preferences;
            Text += " · 알림 설정";
            Note("문서함 알림 설정", 15, 42, 17, true);
            detail = Note("분류를 확인하는 중입니다.", 59, 42, 9.5f);
            notify = Toggle("팀원이 올린 새 자료 알림 받기", 109, prefs.Alerts);
            names = Toggle("알림에 파일명도 표시", 142, prefs.ShowNames);
            auto = Toggle("Windows 로그인 시 알림 프로그램 시작", 175, prefs.AutoStart);
            Note("알림 받을 문서 분류", 216, 28, 10, true);
            folders = new CheckedListBox { Left = 28, Top = 251, Width = 412, Height = 155,
                CheckOnClick = true, BorderStyle = BorderStyle.FixedSingle, IntegralHeight = false,
                ForeColor = Ink, HorizontalScrollbar = true };
            Controls.Add(folders);
            AddCategories(categories);
            names.Enabled = folders.Enabled = notify.Checked;
            notify.CheckedChanged += delegate { names.Enabled = folders.Enabled = notify.Checked; };
            Note("파일 우클릭 → 공공의료지원과 문서함에 넣기 → 분류 선택\r\nWindows 11에서는 먼저 ‘더 많은 옵션 표시’를 열어 주세요.", 412, 57, 9.5f);
            ActionButton("연결 해제 및 제거", 26, 486, 156, false, delegate { remove(); });
            ActionButton("알림 테스트", 192, 486, 112, false, delegate { test(); });
            AcceptButton = ActionButton("저장", 314, 486, 128, true, Save);
        }
        public void Status(string text, Folder[] categories)
        {
            detail.Text = text;
            if (folders.Items.Count == 0) AddCategories(categories);
        }
        private void AddCategories(Folder[] categories)
        {
            foreach (var item in categories) folders.Items.Add(item, !prefs.Muted.Contains(item.id));
        }
        private void Save(object sender, EventArgs e)
        {
            try
            {
                WindowsShell.StartWithWindows(auto.Checked);
                prefs.AutoStart = auto.Checked; prefs.Alerts = notify.Checked; prefs.ShowNames = names.Checked;
                if (folders.Items.Count > 0)
                    prefs.Muted = folders.Items.Cast<Folder>().Except(folders.CheckedItems.Cast<Folder>()).Select(x => x.id).ToArray();
                Vault.Save(Vault.Config, prefs);
                Close();
            }
            catch (Exception ex) { detail.Text = PortalError.Explain(ex); }
        }
    }
}
