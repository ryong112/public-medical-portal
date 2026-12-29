using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Dphs.Documents
{
    internal sealed class Folder
    {
        public long id { get; set; }
        public string name { get; set; }
        public string Stamp { get { return Fingerprint(name); } }
        public static string Fingerprint(string value)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(value)), 0, 12).Replace("-", "");
        }
        public override string ToString() { return name; }
    }

    internal sealed class Notice
    {
        public long seq { get; set; }
        public long id { get; set; }
        public long? category_id { get; set; }
        public string category { get; set; }
        public string name { get; set; }
        public string actor { get; set; }
        public int version { get; set; }
    }

    internal sealed class Snapshot
    {
        public string state { get; set; }
        public long? cursor { get; set; }
        public Folder[] folders { get; set; }
        public Notice[] events { get; set; }
        public bool Connected { get { return state == "connected" && folders != null && events != null && cursor.HasValue; } }
    }

    internal sealed class Challenge
    {
        public string request { get; set; }
        public string code { get; set; }
        public string Link
        {
            get
            {
                Guid id;
                if (!Guid.TryParseExact(request, "D", out id) || !Regex.IsMatch(code ?? "", @"\A[A-F0-9]{6}\z"))
                    throw new PortalError("PC 연결 코드를 받지 못했습니다.");
                return Portal.Home + "#windows-pair=" + id.ToString("D");
            }
        }
    }

    internal sealed class Ticket
    {
        public string key { get; set; }
        public long? document { get; set; }
    }

    internal sealed class Credentials
    {
        public string access_token { get; set; }
        public string refresh_token { get; set; }
        public int expires_in { get; set; }
        public long ExpiresTicks { get; set; }
    }

    internal sealed class Preferences
    {
        public long? Cursor { get; set; }
        public bool Alerts { get; set; }
        public bool ShowNames { get; set; }
        public bool AutoStart { get; set; }
        public long[] Muted { get; set; }
        public string MenuStamp { get; set; }
        public Preferences() { AutoStart = Alerts = true; Muted = new long[0]; }
        public bool Show(Notice entry)
        {
            return Alerts && (!entry.category_id.HasValue || !Muted.Contains(entry.category_id.Value));
        }
    }

    internal sealed class Upload
    {
        public Guid Id { get; set; }
        public long Category { get; set; }
        public string Stamp { get; set; }
        public long Created { get; set; }
        public string FilePath { get; set; }
        public string Installation { get; set; }
        public long SelectedSize { get; set; }
        public long SelectedWrite { get; set; }

        public void RememberFile()
        {
            var file = new FileInfo(FilePath);
            if (!file.Exists || (file.Attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Device)) != 0)
                throw new PortalError("일반 파일을 선택해 주세요.");
            SelectedSize = file.Length;
            SelectedWrite = file.LastWriteTimeUtc.Ticks;
        }
        public static Upload FromArgs(string[] args, string installation)
        {
            long category;
            if (args.Length != 4 || args[0] != "--upload" || !long.TryParse(args[1], out category)
                || category < 1 || !Regex.IsMatch(args[2], @"\A[A-F0-9]{24}\z") || String.IsNullOrEmpty(installation))
                throw new PortalError("문서함 메뉴에서 분류를 다시 선택해 주세요.");
            ValidatePath(args[3]);
            return new Upload { Id = Guid.NewGuid(), Category = category, Stamp = args[2],
                Created = DateTime.UtcNow.Ticks, FilePath = args[3], Installation = installation };
        }
        public bool Current(string installation)
        {
            long age = DateTime.UtcNow.Ticks - Created;
            return !String.IsNullOrEmpty(installation) && Installation == installation
                && age >= 0 && age < TimeSpan.FromMinutes(5).Ticks;
        }
        public static void ValidatePath(string path)
        {
            if (String.IsNullOrEmpty(path) || !Regex.IsMatch(path, @"\A[a-zA-Z]:\\") || path.IndexOf(':',2) >= 0
                || !String.Equals(Path.GetFullPath(path), path, StringComparison.OrdinalIgnoreCase)
                || Path.GetFileName(path).StartsWith("~$", StringComparison.Ordinal)
                || path.Any(Char.IsControl))
                throw new PortalError("이 PC에 저장된 일반 파일을 선택해 주세요.");
        }
        public FileStream Open()
        {
            ValidatePath(FilePath);
            var drive = new DriveInfo(Path.GetPathRoot(FilePath));
            if ((drive.DriveType != DriveType.Fixed && drive.DriveType != DriveType.Removable) ||
                (File.GetAttributes(FilePath) & (FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Device)) != 0)
                throw new PortalError("공유 경로나 연결 파일은 이 PC에 저장한 뒤 선택해 주세요.");
            var stream = new FileStream(FilePath, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, true);
            try
            {
                if (stream.Length != SelectedSize || File.GetLastWriteTimeUtc(FilePath).Ticks != SelectedWrite)
                    throw new PortalError("선택한 뒤 파일이 변경됐습니다. 저장 후 다시 선택해 주세요.");
                return stream;
            }
            catch { stream.Dispose(); throw; }
        }
    }

    internal static class Vault
    {
        public static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DPHS-Documents");
        public static readonly string Token = Path.Combine(Root, "session.bin");
        public static readonly string Config = Path.Combine(Root, "preferences.bin");
        public static readonly string Queue = Path.Combine(Root, "queue");
        private static readonly byte[] Purpose = Encoding.UTF8.GetBytes("DPHS.Documents.v1");
        public static void Save<T>(string path, T item)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                var data = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(item));
                File.WriteAllBytes(temp, ProtectedData.Protect(data, Purpose, DataProtectionScope.CurrentUser));
                if (File.Exists(path)) File.Replace(temp, path, null);
                else File.Move(temp, path);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }
        public static T Read<T>(string path)
        {
            var bytes = ProtectedData.Unprotect(File.ReadAllBytes(path), Purpose, DataProtectionScope.CurrentUser);
            return new JavaScriptSerializer().Deserialize<T>(Encoding.UTF8.GetString(bytes));
        }
    }

    internal sealed class SessionExpired : PortalError
    {
        public SessionExpired() : base("Windows 연결이 만료됐습니다. 문서함 상단에서 기존 연결을 해제한 후 다시 연결하세요.") {}
    }

    internal class PortalError : Exception
    {
        public readonly int Status;
        public PortalError(string message, int status = 0) : base(message) { Status = status; }
        public static string Explain(Exception e)
        {
            if (e is PortalError) return e.Message;
            if (e is UnauthorizedAccessException) return "파일 또는 설정에 접근할 수 없습니다. PC의 사용 권한을 확인하세요.";
            if (e is IOException) return "파일을 열거나 저장할 수 없습니다. 저장 위치와 사용 중인 파일을 확인하세요.";
            if (e is CryptographicException) return "현재 Windows 계정으로 문서함을 다시 연결해 주세요.";
            if (e is HttpRequestException || e is TaskCanceledException)
                return "문서함 서버에 연결되지 않습니다. 인터넷 연결을 확인해 주세요.";
            return "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
        }
    }

    // This process has its own anonymous session. It never reads browser storage.
    internal sealed class Portal : IDisposable
    {
        public const string Home = "https://dphs2023.vercel.app/";
        public const string Origin = "https://gvezykqxlaemoebqwmtw.supabase.co/";
        public const long MaxBytes = 52428800;
        private readonly HttpClient client;
        private readonly Action<Credentials> save;
        private readonly SemaphoreSlim tokenLock = new SemaphoreSlim(1, 1);
        private Credentials token;
        private readonly string key;

        public Portal(Credentials existing, Action<Credentials> persist, HttpMessageHandler transport = null)
        {
            using (var text = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("portal.key")))
                key = text.ReadToEnd().Trim();
            if (!Regex.IsMatch(key, @"\Asb_publishable_[\w-]+\z")) throw new PortalError("설치 파일을 문서함에서 다시 받아 주세요.");
            client = new HttpClient(transport ?? new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false });
            client.Timeout = TimeSpan.FromMinutes(3);
            client.MaxResponseContentBufferSize = 1024 * 1024;
            client.BaseAddress = new Uri(Origin);
            client.DefaultRequestHeaders.Add("apikey", key);
            client.DefaultRequestHeaders.UserAgent.ParseAdd("DPHS-Documents/1.0");
            token = existing;
            save = persist;
        }
        public void Dispose() { client.Dispose(); }
        public static string Document(long id)
        {
            return Home + "?view=files" + (id > 0 ? "&document=" + id.ToString(System.Globalization.CultureInfo.InvariantCulture) : "");
        }
        private static HttpContent Json(object body)
        {
            return new StringContent(new JavaScriptSerializer().Serialize(body), Encoding.UTF8, "application/json");
        }
        private async Task<string> Post(string route, HttpContent content, bool authorized, bool upload)
        {
            using (var request = new HttpRequestMessage(HttpMethod.Post, route))
            using (var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(upload ? 180 : 15)))
            {
                request.Content = content;
                if (authorized) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token.access_token);
                if (upload) request.Headers.Add("x-upsert", "false");
                using (var response = await client.SendAsync(request, timeout.Token))
                {
                    int status = (int)response.StatusCode;
                    if (response.IsSuccessStatusCode) return await response.Content.ReadAsStringAsync();
                    if (status == 429) throw new PortalError("요청이 많습니다. 잠시 후 다시 시도하세요.", status);
                    if (status == 413) throw new PortalError("문서함의 파일 크기 제한을 초과했습니다.", status);
                    if ((status == 401 || status == 403 || status == 400) && route.StartsWith("auth/v1/token"))
                        throw new SessionExpired();
                    if (status == 401 || status == 403)
                        throw new PortalError("PC 연결 또는 문서함 기기 승인을 확인하세요.", status);
                    if (status == 400 && route.EndsWith("windows_reserve"))
                        throw new PortalError("분류, 파일 이름 또는 크기가 변경됐습니다. 다시 선택해 주세요.", status);
                    throw new PortalError("문서함 요청을 완료하지 못했습니다. (" + status + ")", status);
                }
            }
        }
        private async Task NewToken(string route, object body)
        {
            var value = new JavaScriptSerializer().Deserialize<Credentials>(await Post(route, Json(body), false, false));
            if (value == null || String.IsNullOrEmpty(value.access_token) || String.IsNullOrEmpty(value.refresh_token) || value.expires_in < 1)
                throw new PortalError("PC용 연결을 시작할 수 없습니다.");
            value.ExpiresTicks = DateTime.UtcNow.AddSeconds(value.expires_in).Ticks;
            token = value;
            save(value);
        }
        private async Task EnsureToken(string rejected = null)
        {
            await tokenLock.WaitAsync();
            try
            {
                if (token == null) throw new PortalError("문서함을 먼저 연결해 주세요.");
                if (token.ExpiresTicks < DateTime.UtcNow.AddSeconds(90).Ticks || token.access_token == rejected)
                    await NewToken("auth/v1/token?grant_type=refresh_token", new { refresh_token = token.refresh_token });
            }
            finally { tokenLock.Release(); }
        }
        private async Task<T> Rpc<T>(string name, object body)
        {
            await EnsureToken();
            string original = token.access_token;
            string route = "rest/v1/rpc/windows_" + name;
            try { return new JavaScriptSerializer().Deserialize<T>(await Post(route, Json(body), true, false)); }
            catch (PortalError ex) { if (ex.Status != 401) throw; }
            await EnsureToken(original);
            return new JavaScriptSerializer().Deserialize<T>(await Post(route, Json(body), true, false));
        }
        public async Task<Challenge> Start()
        {
            if (token == null) await NewToken("auth/v1/signup", new { data = new object() });
            return await Rpc<Challenge>("start", new object());
        }
        public async Task<Snapshot> Sync(long? after, bool ready)
        {
            var snapshot = await Rpc<Snapshot>("sync", new { p_after = after, p_ready = ready });
            if (snapshot == null || (!snapshot.Connected && snapshot.state != "pending" && snapshot.state != "disconnected"))
                throw new PortalError("문서함 응답을 확인할 수 없습니다.");
            return snapshot;
        }
        public Task<bool> Unlink() { return Rpc<bool>("unlink", new object()); }
        public async Task<long> Send(Upload job, Folder category, Stream input)
        {
            if (category == null || category.id != job.Category || category.Stamp != job.Stamp)
                throw new PortalError("문서 분류가 변경됐습니다. 파일을 우클릭해서 다시 선택해 주세요.");
            if (input.Length < 1 || input.Length > MaxBytes) throw new PortalError("빈 파일 또는 50 MB를 초과한 파일은 올릴 수 없습니다.");
            var ticket = await Rpc<Ticket>("reserve", new {
                p_id = job.Id.ToString("D"), p_category = category.id, p_expected = category.name,
                p_name = Path.GetFileName(job.FilePath), p_size = input.Length
            });
            if (ticket == null || !Regex.IsMatch(ticket.key ?? "", @"\A[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}(?:\.[a-z0-9]{1,12})?\z"))
                throw new PortalError("파일 저장 위치를 확인할 수 없습니다.");
            if (ticket.document > 0) return ticket.document.Value;
            // An interrupted response may still mean the server committed the bytes. Finalize the same reservation.
            Exception interrupted = null;
            try
            {
                var content = new StreamContent(input);
                content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
                content.Headers.ContentLength = input.Length;
                await Post("storage/v1/object/files/" + ticket.key, content, true, true);
            }
            catch (Exception ex) { interrupted = ex; }
            var parameter = new { p_id = job.Id.ToString("D") };
            long? result = null;
            bool retry = false;
            try { result = await Rpc<long?>("finish", parameter); }
            catch (Exception ex)
            {
                if (!(ex is HttpRequestException || ex is TaskCanceledException)) throw;
                retry = true;
            }
            if (retry) result = await Rpc<long?>("finish", parameter);
            if (result > 0) return result.Value;
            if (interrupted != null) throw interrupted;
            throw new PortalError("문서 등록을 확인하지 못했습니다. 문서함에서 등록 여부를 확인하세요.");
        }
    }
}
