using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Xml;

namespace Dphs.Documents
{
    // This entry point is compiled only by Build-Documents.ps1 -Test.
    // No installer registration, live data, notification or network access.
    internal static class Checks
    {
        private static int count;
        private static void Assert(bool condition, string message)
        {
            if (!condition) throw new InvalidOperationException(message);
            count++;
        }
        private static void Invalid(Action fn)
        {
            try { fn(); }
            catch (PortalError) { count++; return; }
            throw new Exception("Expected rejection");
        }
        private class Network : HttpMessageHandler
        {
            public int Calls, Reserved, Finished, Uploaded, Refreshed, Signups;
            public bool Interrupt, RejectToken, AlreadyPublished, Expired;
            public bool BadKey;
            protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken token)
            {
                Calls++;
                Assert(req.RequestUri.AbsoluteUri.StartsWith(Portal.Origin), "fixed project");
                Assert(req.Headers.GetValues("apikey").Single().StartsWith("sb_publishable_"), "publishable key");
                Assert(req.Method == HttpMethod.Post, "POST only");
                var route = req.RequestUri.PathAndQuery;
                if (route.StartsWith("/auth/v1/"))
                {
                    if (route == "/auth/v1/signup") Signups++;
                    else
                    {
                        Assert(route == "/auth/v1/token?grant_type=refresh_token" &&
                            (await req.Content.ReadAsStringAsync()).Contains("stub-refresh"), "refresh flow");
                        Refreshed++;
                    }
                    Assert(req.Headers.Authorization == null, "never send browser credentials");
                    return Respond(@"{""access_token"":""stub-" + Refreshed + @""",""refresh_token"":""stub-refresh"",""expires_in"":3600}");
                }
                Assert(req.Headers.Authorization.ToString() == "Bearer stub-" + Refreshed, "auth with helper's own token");
                if (RejectToken) { RejectToken = false; return new HttpResponseMessage(HttpStatusCode.Unauthorized); }
                if (route.StartsWith("/storage/"))
                {
                    Assert(route == "/storage/v1/object/files/a8888888-1111-4aaa-b111-333333333333.ppt", "reserved path only");
                    Assert(req.Headers.GetValues("x-upsert").Single() == "false", "insert only");
                    Assert((await req.Content.ReadAsByteArrayAsync()).SequenceEqual(new byte[] { 2, 4, 6 }), "bytes");
                    Uploaded++;
                    if (Interrupt) throw new HttpRequestException("simulated response loss");
                    return Respond("{}");
                }
                string body = await req.Content.ReadAsStringAsync();
                switch (route)
                {
                    case "/rest/v1/rpc/windows_start":
                        return Respond(@"{""request"":""abcdaaaa-5555-4999-8111-333333333333"",""code"":""D55555""}");
                    case "/rest/v1/rpc/windows_sync":
                        Assert(body.Contains("p_after") && body.Contains("p_ready"), "cursor and readiness");
                        if (Expired) return Respond(@"{""state"":""disconnected""}");
                        return Respond(@"{""state"":""connected"",""folders"":[{""id"":6,""name"":""26년 팀회의""}],""cursor"":9,""events"":[{""id"":991,""version"":1,""seq"":9,""actor"":""예시"",""category_id"":6,""category"":""팀회의""}]}");
                    case "/rest/v1/rpc/windows_reserve":
                        Reserved++;
                        Assert(!body.Contains("Users") && body.Contains("팀장 보고.ppt") && body.Contains("26년 팀회의") && body.Contains("p_size"), "basename only");
                        if (BadKey) return Respond(@"{""key"":""https://invalid.example/unexpected""}");
                        return Respond(@"{""key"":""a8888888-1111-4aaa-b111-333333333333.ppt"",""document"":" + (AlreadyPublished ? "509" : "null") + "}");
                    case "/rest/v1/rpc/windows_finish":
                        Finished++;
                        return Respond("509");
                    case "/rest/v1/rpc/windows_unlink": return Respond("true");
                    default: throw new Exception("unexpected request");
                }
            }
            private HttpResponseMessage Respond(string value)
            {
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(value, Encoding.UTF8, "application/json") };
            }
        }
        private static MemoryStream Bytes() { return new MemoryStream(new byte[] { 2, 4, 6 }); }
        private static async Task VerifyPortal()
        {
            var network = new Network();
            Credentials local = null;
            using (var portal = new Portal(null, x => local = x, network))
            {
                var challenge = await portal.Start();
                Assert(challenge.Link == Portal.Home + "#windows-pair=abcdaaaa-5555-4999-8111-333333333333", "link excludes code and token");
                Assert(challenge.code == "D55555" && network.Signups == 1, "one session");
                var sync = await portal.Sync(null, false);
                Assert(sync.Connected && sync.cursor == 9 && sync.events[0].id == 991, "projection");
                var prefs = new Preferences();
                Assert(prefs.Show(sync.events[0]) && !prefs.ShowNames, "private default");
                prefs.Muted = new long[] { 6 };
                Assert(!prefs.Show(sync.events[0]), "category opt-out");
                prefs.Alerts = false;
                Assert(!prefs.Show(new Notice()), "global opt-out");
                local.ExpiresTicks = 0;
                await Task.WhenAll(portal.Sync(9, true), portal.Sync(9, false));
                Assert(network.Refreshed == 1, "rotate once");
                network.RejectToken = true;
                await portal.Sync(9, false);
                Assert(network.Refreshed == 2, "401 recovery");
                var category = sync.folders.Single();
                var args = new[] { "--upload", "6", category.Stamp, @"C:\Users\demo\팀장 보고.ppt" };
                var job = Upload.FromArgs(args, "sample");
                Assert(job.Current("sample") && !job.Current("other"), "scope");
                job.Created -= TimeSpan.FromMinutes(7).Ticks;
                Assert(!job.Current("sample"), "no stale transfers");
                job.Created = DateTime.UtcNow.Ticks;
                int calls = network.Calls;
                Invalid(delegate { portal.Send(job, null, Bytes()).GetAwaiter().GetResult(); });
                Invalid(delegate { portal.Send(job, new Folder { id = 6, name = "팀회의록" }, Bytes()).GetAwaiter().GetResult(); });
                Invalid(delegate { portal.Send(job, category, new MemoryStream()).GetAwaiter().GetResult(); });
                Assert(calls == network.Calls, "no IO for invalid files");
                network.BadKey = true;
                Invalid(delegate { portal.Send(job, category, Bytes()).GetAwaiter().GetResult(); });
                Assert(network.Uploaded == 0, "untrusted storage path not sent");
                network.BadKey = false;
                Assert(await portal.Send(job, category, Bytes()) == 509, "registered");
                network.Interrupt = true;
                Assert(await portal.Send(job, category, Bytes()) == 509, "lost response reconciled");
                network.AlreadyPublished = true;
                Assert(await portal.Send(job, category, Bytes()) == 509 && network.Uploaded == 2 && network.Finished == 2, "no duplicate upload");
                Assert(await portal.Unlink(), "unlink");
                network.Expired = true;
                Assert(!(await portal.Sync(null, false)).Connected, "revocation");
            }
            Console.WriteLine("HTTP fixture requests: " + network.Calls);
        }
        private static void Render(Form window, string file)
        {
            using (window)
            using (var bitmap = new Bitmap(window.ClientSize.Width, window.ClientSize.Height))
            {
                var content = new Panel { Size = window.ClientSize, BackColor = Color.White, Font = window.Font };
                foreach (var control in window.Controls.Cast<Control>().ToArray()) content.Controls.Add(control);
                content.CreateControl();
                content.DrawToBitmap(bitmap, new Rectangle(Point.Empty, bitmap.Size));
                bitmap.Save(file, System.Drawing.Imaging.ImageFormat.Png);
                content.Dispose();
            }
        }
        [STAThread]
        public static void Main(string[] args)
        {
            try
            {
                VerifyPortal().GetAwaiter().GetResult();
                string dir = args[0];
                var invalid = new[] { @"~$file.doc", @"C:\~$file.doc", @"C:\A\..\B.pptx", @"\\server\data", @"C:\A.doc:hidden", "http://invalid" };
                foreach (var path in invalid) Invalid(delegate { Upload.ValidatePath(path); });
                var folders = new[] { "26년 팀회의", "26년 팀회의록", "26년 정책결정회의", "26년 확대간부회의",
                    "26년 월례회의", "공공어린이재활운영단", "R&D", "23년 공유", "24년 공유" }
                    .Select((name,i) => new Folder { name=name, id=i+11 }).ToArray();
                var labels = WindowsShell.Labels(folders);
                Assert(labels[0] == "팀회의" && labels[1] == "팀회의록" && labels[6] == "R&&D" && labels[7] != labels[8], "labels");
                var cmd = WindowsShell.UploadCommand(folders[0]);
                Assert(!cmd.Contains("팀회의") && cmd.Contains(" --upload 11 ") && cmd.EndsWith("\"%1\""), "no shell evaluation");
                string xml = Alerts.ToastXml("팀회의 & A", "<예시> \" 업로드", 71);
                var doc = new XmlDocument();
                doc.LoadXml(xml);
                Assert(doc.DocumentElement.GetAttribute("launch") == Portal.Home + "?view=files&document=71", "protocol activation");
                var testFile = Path.Combine(dir, Guid.NewGuid().ToString("N") + ".bin");
                try
                {
                    File.WriteAllText(testFile, "sample");
                    var upload = Upload.FromArgs(new[] { "--upload", "11", folders[0].Stamp, Path.GetFullPath(testFile) }, "test");
                    upload.RememberFile();
                    using (var stream = upload.Open()) Assert(stream.Length == 6, "unchanged local document");
                    File.AppendAllText(testFile, "updated");
                    Invalid(delegate { upload.Open().Dispose(); });
                    Vault.Save(testFile, new Credentials { refresh_token="local-secret-test" });
                    Assert(!Encoding.UTF8.GetString(File.ReadAllBytes(testFile)).Contains("local-secret-test") &&
                        Vault.Read<Credentials>(testFile).refresh_token == "local-secret-test", "DPAPI");
                    var bytes = File.ReadAllBytes(testFile);
                    bytes[bytes.Length-1] ^= 1;
                    File.WriteAllBytes(testFile, bytes);
                    bool rejected = false;
                    try { Vault.Read<Credentials>(testFile); }
                    catch (System.Security.Cryptography.CryptographicException) { rejected = true; }
                    Assert(rejected, "damaged credentials rejected");
                }
                finally { File.Delete(testFile); }
                var shortcut = Path.Combine(dir, "temporary-test.lnk");
                try
                {
                    WindowsShortcut.Create(shortcut, Application.ExecutablePath, "DPHS.Tests.Mock");
                    Assert(File.Exists(shortcut) && Encoding.Unicode.GetString(File.ReadAllBytes(shortcut)).Contains("DPHS.Tests.Mock"), "shortcut identity");
                }
                finally { File.Delete(shortcut); }
                Application.EnableVisualStyles();
                Render(new Setup(), Path.Combine(dir, "setup.png"));
                Render(new Options(new Preferences(), folders, delegate {}, delegate {}), Path.Combine(dir, "options.png"));
                Console.WriteLine("Windows checks passed: " + count + " (no live installation)");
            }
            catch (Exception ex) { Console.Error.WriteLine(ex); Environment.ExitCode = 1; }
        }
    }
}
