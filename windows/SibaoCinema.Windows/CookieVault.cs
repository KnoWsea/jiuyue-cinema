using System.Net;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace SibaoCinema.Windows;

public sealed class StoredCookie
{
    public string Name { get; set; } = "";
    public string Value { get; set; } = "";
    public string Domain { get; set; } = "";
    public string Path { get; set; } = "/";
    public bool Secure { get; set; }
    public bool HttpOnly { get; set; }
    public long ExpiresUnix { get; set; }
}

/// <summary>
/// 持久化天翼云盘 Cookie（对齐 Android Cloud189Plugin.COOKIE_PREFS）：
/// - 同步读取 WebView2 CookieManager 中含 HttpOnly 的全部登录 Cookie
/// - 落盘到 %LOCALAPPDATA%\SibaoCinema\cookies.json，重启后自动恢复 30 天登录态
/// - 为原生 HttpClient 请求注入匹配域名的 Cookie，并实时回写 Set-Cookie
/// </summary>
public sealed class CookieVault
{
    private readonly object _lock = new();
    private readonly string _filePath;
    private readonly Dictionary<string, StoredCookie> _cookies = new(StringComparer.OrdinalIgnoreCase);

    private static readonly string[] WatchOrigins =
    {
        "https://cloud.189.cn/",
        "https://api.cloud.189.cn/",
        "https://e.189.cn/",
        "https://open.e.189.cn/",
    };

    public CookieVault(string dataRoot)
    {
        Directory.CreateDirectory(dataRoot);
        _filePath = Path.Combine(dataRoot, "cookies.json");
        LoadFromDisk();
    }

    private static string MakeKey(string domain, string path, string name)
        => $"{domain.Trim().TrimStart('.').ToLowerInvariant()}|{(string.IsNullOrEmpty(path) ? "/" : path)}|{name}";

    private void LoadFromDisk()
    {
        try
        {
            if (!File.Exists(_filePath)) return;
            var json = File.ReadAllText(_filePath);
            var list = JsonSerializer.Deserialize<List<StoredCookie>>(json);
            if (list == null) return;
            var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            lock (_lock)
            {
                _cookies.Clear();
                foreach (var c in list)
                {
                    if (string.IsNullOrWhiteSpace(c.Name) || string.IsNullOrWhiteSpace(c.Domain)) continue;
                    if (c.ExpiresUnix > 0 && c.ExpiresUnix < now) continue;
                    _cookies[MakeKey(c.Domain, c.Path, c.Name)] = c;
                }
            }
        }
        catch
        {
            // ignore corrupted vault
        }
    }

    private void SaveToDiskLocked()
    {
        try
        {
            var list = _cookies.Values.ToList();
            var json = JsonSerializer.Serialize(list, new JsonSerializerOptions { WriteIndented = true });
            var tmp = _filePath + ".tmp";
            File.WriteAllText(tmp, json);
            File.Move(tmp, _filePath, overwrite: true);
        }
        catch
        {
            // ignore disk write errors
        }
    }

    public async Task MergeFromWebViewAsync(CoreWebView2CookieManager cm)
    {
        var collected = new List<StoredCookie>();
        var thirtyDays = DateTimeOffset.UtcNow.AddDays(30).ToUnixTimeSeconds();
        foreach (var origin in WatchOrigins)
        {
            try
            {
                var list = await cm.GetCookiesAsync(origin);
                foreach (var c in list)
                {
                    if (string.IsNullOrWhiteSpace(c.Name)) continue;
                    long exp = thirtyDays;
                    if (!c.IsSession && c.Expires > DateTime.UnixEpoch.AddYears(1))
                    {
                        try { exp = new DateTimeOffset(c.Expires.ToUniversalTime()).ToUnixTimeSeconds(); } catch { exp = thirtyDays; }
                    }
                    collected.Add(new StoredCookie
                    {
                        Name = c.Name,
                        Value = c.Value,
                        Domain = string.IsNullOrWhiteSpace(c.Domain) ? new Uri(origin).Host : c.Domain,
                        Path = string.IsNullOrWhiteSpace(c.Path) ? "/" : c.Path,
                        Secure = c.IsSecure,
                        HttpOnly = c.IsHttpOnly,
                        ExpiresUnix = exp,
                    });
                }
            }
            catch
            {
                // ignore single origin error
            }
        }

        if (collected.Count == 0) return;

        lock (_lock)
        {
            foreach (var c in collected)
            {
                _cookies[MakeKey(c.Domain, c.Path, c.Name)] = c;
            }
            SaveToDiskLocked();
        }
    }

    public void RestoreToWebView(CoreWebView2CookieManager cm)
    {
        List<StoredCookie> snapshot;
        lock (_lock)
        {
            snapshot = _cookies.Values.ToList();
        }
        var fallbackExp = DateTime.UtcNow.AddDays(30);
        foreach (var c in snapshot)
        {
            try
            {
                var wvCookie = cm.CreateCookie(c.Name, c.Value, c.Domain, string.IsNullOrEmpty(c.Path) ? "/" : c.Path);
                wvCookie.IsSecure = c.Secure;
                wvCookie.IsHttpOnly = c.HttpOnly;
                wvCookie.Expires = c.ExpiresUnix > 0
                    ? DateTimeOffset.FromUnixTimeSeconds(c.ExpiresUnix).UtcDateTime
                    : fallbackExp;
                cm.AddOrUpdateCookie(wvCookie);
            }
            catch
            {
                // ignore invalid cookie
            }
        }
    }

    public string? GetCookieHeader(Uri uri)
    {
        var host = uri.Host.ToLowerInvariant();
        var reqPath = string.IsNullOrEmpty(uri.AbsolutePath) ? "/" : uri.AbsolutePath;
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();

        var pairs = new Dictionary<string, string>(StringComparer.Ordinal);
        lock (_lock)
        {
            foreach (var c in _cookies.Values)
            {
                if (c.ExpiresUnix > 0 && c.ExpiresUnix < now) continue;
                var d = c.Domain.Trim().ToLowerInvariant();
                bool domainMatch;
                if (d.StartsWith('.'))
                {
                    var bare = d.TrimStart('.');
                    domainMatch = host == bare || host.EndsWith("." + bare, StringComparison.Ordinal);
                }
                else
                {
                    domainMatch = host == d || host.EndsWith("." + d, StringComparison.Ordinal);
                }
                if (!domainMatch) continue;

                var p = string.IsNullOrEmpty(c.Path) ? "/" : c.Path;
                if (!reqPath.StartsWith(p, StringComparison.Ordinal)) continue;
                if (c.Secure && !string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase)) continue;

                pairs[c.Name] = c.Value;
            }
        }

        if (pairs.Count == 0) return null;
        return string.Join("; ", pairs.Select(kv => $"{kv.Key}={kv.Value}"));
    }

    public void IngestResponseHeaders(Uri uri, HttpResponseMessage resp, Action<StoredCookie>? onCookie = null)
    {
        if (!resp.Headers.TryGetValues("Set-Cookie", out var setCookies)) return;

        var thirtyDays = DateTimeOffset.UtcNow.AddDays(30).ToUnixTimeSeconds();
        var updated = new List<StoredCookie>();

        foreach (var raw in setCookies)
        {
            var parts = raw.Split(';');
            if (parts.Length == 0) continue;
            var first = parts[0].Trim();
            var eq = first.IndexOf('=');
            if (eq <= 0) continue;

            var name = first[..eq].Trim();
            var value = first[(eq + 1)..].Trim();
            var domain = uri.Host;
            var path = "/";
            var secure = string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase);
            var httpOnly = false;
            long expiresUnix = thirtyDays;
            bool deleteIt = false;

            for (int i = 1; i < parts.Length; i++)
            {
                var attr = parts[i].Trim();
                if (attr.Equals("Secure", StringComparison.OrdinalIgnoreCase)) { secure = true; continue; }
                if (attr.Equals("HttpOnly", StringComparison.OrdinalIgnoreCase)) { httpOnly = true; continue; }
                var aEq = attr.IndexOf('=');
                if (aEq <= 0) continue;
                var k = attr[..aEq].Trim();
                var v = attr[(aEq + 1)..].Trim();
                if (k.Equals("Domain", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrWhiteSpace(v))
                {
                    domain = v;
                }
                else if (k.Equals("Path", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrWhiteSpace(v))
                {
                    path = v;
                }
                else if (k.Equals("Max-Age", StringComparison.OrdinalIgnoreCase) && long.TryParse(v, out var ma))
                {
                    if (ma <= 0) deleteIt = true;
                    else expiresUnix = DateTimeOffset.UtcNow.AddSeconds(ma).ToUnixTimeSeconds();
                }
                else if (k.Equals("Expires", StringComparison.OrdinalIgnoreCase) && DateTimeOffset.TryParse(v, out var dt))
                {
                    if (dt <= DateTimeOffset.UtcNow) deleteIt = true;
                    else expiresUnix = dt.ToUnixTimeSeconds();
                }
            }

            lock (_lock)
            {
                var key = MakeKey(domain, path, name);
                if (deleteIt)
                {
                    _cookies.Remove(key);
                }
                else
                {
                    var sc = new StoredCookie
                    {
                        Name = name,
                        Value = value,
                        Domain = domain,
                        Path = path,
                        Secure = secure,
                        HttpOnly = httpOnly,
                        ExpiresUnix = expiresUnix,
                    };
                    _cookies[key] = sc;
                    updated.Add(sc);
                }
            }
        }

        lock (_lock)
        {
            SaveToDiskLocked();
        }

        if (onCookie != null)
        {
            foreach (var sc in updated) onCookie(sc);
        }
    }

    public List<StoredCookie> ExportCookies()
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        lock (_lock)
        {
            return _cookies.Values
                .Where(c => !string.IsNullOrWhiteSpace(c.Name)
                            && !string.IsNullOrWhiteSpace(c.Domain)
                            && c.Domain.Contains("189.cn", StringComparison.OrdinalIgnoreCase)
                            && (c.ExpiresUnix <= 0 || c.ExpiresUnix >= now))
                .Select(c => new StoredCookie
                {
                    Name = c.Name,
                    Value = c.Value,
                    Domain = c.Domain,
                    Path = string.IsNullOrEmpty(c.Path) ? "/" : c.Path,
                    Secure = c.Secure,
                    HttpOnly = c.HttpOnly,
                    ExpiresUnix = c.ExpiresUnix,
                })
                .ToList();
        }
    }

    public int ImportCookies(IEnumerable<StoredCookie> incoming, bool clearFirst, CoreWebView2CookieManager? cm)
    {
        if (clearFirst)
        {
            ClearAll(cm);
        }

        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var thirtyDays = DateTimeOffset.UtcNow.AddDays(30).ToUnixTimeSeconds();
        var count = 0;

        lock (_lock)
        {
            foreach (var raw in incoming)
            {
                if (raw == null || string.IsNullOrWhiteSpace(raw.Name) || string.IsNullOrWhiteSpace(raw.Domain))
                    continue;
                if (!raw.Domain.Contains("189.cn", StringComparison.OrdinalIgnoreCase))
                    continue;
                var exp = raw.ExpiresUnix > 0 ? raw.ExpiresUnix : thirtyDays;
                if (exp < now) continue;

                var sc = new StoredCookie
                {
                    Name = raw.Name.Trim(),
                    Value = raw.Value ?? "",
                    Domain = raw.Domain.Trim(),
                    Path = string.IsNullOrWhiteSpace(raw.Path) ? "/" : raw.Path.Trim(),
                    Secure = raw.Secure,
                    HttpOnly = raw.HttpOnly,
                    ExpiresUnix = exp,
                };
                _cookies[MakeKey(sc.Domain, sc.Path, sc.Name)] = sc;
                count++;
            }
            SaveToDiskLocked();
        }

        if (cm != null)
        {
            RestoreToWebView(cm);
        }

        return count;
    }

    public void ClearAll(CoreWebView2CookieManager? cm)
    {
        lock (_lock)
        {
            _cookies.Clear();
            try
            {
                if (File.Exists(_filePath)) File.Delete(_filePath);
            }
            catch
            {
                // ignore
            }
        }
        try
        {
            cm?.DeleteAllCookies();
        }
        catch
        {
            // ignore
        }
    }
}
