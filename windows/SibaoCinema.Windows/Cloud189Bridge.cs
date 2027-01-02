using System.Collections.Concurrent;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;

namespace SibaoCinema.Windows;

/// <summary>
/// Windows 桌面端原生桥（完全对齐 Android Cloud189Plugin.java）：
/// - openLogin / request / resolveRedirect / getCachedImagePath / cacheImage / clearImageCache
/// - logout / getEnv / setImmersive / setKeepScreenOn / setOrientation / setBrightness
/// </summary>
public sealed class Cloud189Bridge
{
    public const string DesktopUserAgent =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    private const long MaxImgCacheBytes = 500L * 1024L * 1024L;
    private const int MaxImgCacheFiles = 5000;
    private static readonly TimeSpan LruTouchInterval = TimeSpan.FromMinutes(10);
    private static readonly Regex SafeKeyRegex = new(@"[^a-zA-Z0-9._-]", RegexOptions.Compiled);

    private readonly MainForm _mainForm;
    private readonly CookieVault _vault;
    private readonly string _coversDir;
    private readonly string _logPath;
    private readonly HttpClient _http;
    private readonly LocalStreamProxy _streamProxy;
    private readonly DlnaCaster _dlna = new();
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _imgLocks = new(StringComparer.Ordinal);

    private void Log(string msg)
    {
        try
        {
            var line = $"[{DateTime.Now:HH:mm:ss.fff}] {msg}\r\n";
            File.AppendAllText(_logPath, line);
        }
        catch { }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern uint SetThreadExecutionState(uint esFlags);
    private const uint ES_CONTINUOUS = 0x80000000;
    private const uint ES_SYSTEM_REQUIRED = 0x00000001;
    private const uint ES_DISPLAY_REQUIRED = 0x00000002;

    public Cloud189Bridge(MainForm mainForm, CookieVault vault, string coversDir)
    {
        _mainForm = mainForm;
        _vault = vault;
        _coversDir = coversDir;
        _logPath = Path.Combine(Path.GetDirectoryName(_coversDir) ?? _coversDir, "bridge.log");
        Directory.CreateDirectory(_coversDir);

        var handler = new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            UseProxy = false,
            AutomaticDecompression = DecompressionMethods.All,
            PooledConnectionLifetime = TimeSpan.FromMinutes(3),
            MaxConnectionsPerServer = 16,
        };
        _http = new HttpClient(handler)
        {
            Timeout = Timeout.InfiniteTimeSpan,
        };
        var streamCacheDir = Path.Combine(Path.GetDirectoryName(_coversDir) ?? _coversDir, "stream_cache");
        _streamProxy = new LocalStreamProxy(_http, _vault, streamCacheDir, Log);
    }

    public void Shutdown()
    {
        try { _streamProxy.Dispose(); } catch { }
        try { _http.Dispose(); } catch { }
    }

    public const string PreloadBridgeScript = """
        (function(){
          if (window.__SIBAO_DESKTOP__) return;
          var seq = 0;
          var pending = new Map();
          window.__sibaoDesktopResolve = function(id, ok, payload) {
            var p = pending.get(id);
            if (!p) return;
            pending.delete(id);
            if (ok) p.resolve(payload);
            else p.reject(new Error(typeof payload === 'string' ? payload : (payload && payload.message) || '桌面端调用失败'));
          };
          function call(method, payload) {
            return new Promise(function(resolve, reject) {
              var id = ++seq;
              pending.set(id, { resolve: resolve, reject: reject });
              window.chrome.webview.postMessage(JSON.stringify({ id: id, method: method, payload: payload || {} }));
            });
          }
          window.__SIBAO_DESKTOP__ = {
            openLogin: function(opts) { return call('openLogin', opts); },
            request: function(opts) { return call('request', opts); },
            resolveRedirect: function(opts) { return call('resolveRedirect', opts); },
            prepareStream: function(opts) { return call('prepareStream', opts); },
            hasStreamChunks: function(opts) { return call('hasStreamChunks', opts); },
            getCachedImagePath: function(opts) { return call('getCachedImagePath', opts); },
            cacheImage: function(opts) { return call('cacheImage', opts); },
            clearImageCache: function() { return call('clearImageCache', {}); },
            logout: function() { return call('logout', {}); },
            exportCookies: function() { return call('exportCookies', {}); },
            importCookies: function(opts) { return call('importCookies', opts); },
            silentRenew: function() { return call('silentRenew', {}); },
            getEnv: function() { return call('getEnv', {}); },
            setImmersive: function(opts) { return call('setImmersive', opts); },
            setOrientation: function(opts) { return call('setOrientation', opts); },
            setKeepScreenOn: function(opts) { return call('setKeepScreenOn', opts); },
            setBrightness: function(opts) { return call('setBrightness', opts); },
            setPipState: function(opts) { return call('setPipState', opts); },
            enterPip: function(opts) { return call('enterPip', opts); },
            setMiniWindow: function(opts) { return call('setMiniWindow', opts); },
            startWindowDrag: function() { return call('startWindowDrag', {}); },
            startWindowResize: function(opts) { return call('startWindowResize', opts); },
            getLanStreamUrl: function(opts) { return call('getLanStreamUrl', opts); },
            registerCastSubtitle: function(opts) { return call('registerCastSubtitle', opts); },
            dlnaDiscover: function(opts) { return call('dlnaDiscover', opts); },
            dlnaCast: function(opts) { return call('dlnaCast', opts); },
            dlnaControl: function(opts) { return call('dlnaControl', opts); },
            dlnaStatus: function(opts) { return call('dlnaStatus', opts); },
            getRemoteServerInfo: function() { return call('getRemoteServerInfo', {}); },
            updateRemoteState: function(opts) { return call('updateRemoteState', opts); },
            scanLanRemotes: function(opts) { return call('scanLanRemotes', opts); },
            getNativePlaybackCaps: function() { return call('getNativePlaybackCaps', {}); },
            probeStream: function(opts) { return call('probeStream', opts); },
            stopTranscode: function(opts) { return call('stopTranscode', opts); }
          };
        })();
        """;

    public void HandleMessage(string rawJson)
    {
        int id = 0;
        string method = "";
        JsonElement payload = default;

        try
        {
            using var doc = JsonDocument.Parse(rawJson);
            var root = doc.RootElement;
            id = root.GetProperty("id").GetInt32();
            method = root.GetProperty("method").GetString() ?? "";
            if (root.TryGetProperty("payload", out var p))
            {
                payload = p.Clone();
            }
        }
        catch
        {
            return;
        }

        _ = Task.Run(async () =>
        {
            try
            {
                object? result = method switch
                {
                    "openLogin" => await HandleOpenLoginAsync(payload),
                    "request" => await HandleRequestAsync(payload),
                    "resolveRedirect" => await HandleResolveRedirectAsync(payload),
                    "prepareStream" => await HandlePrepareStreamAsync(payload),
                    "hasStreamChunks" => HandleHasStreamChunks(payload),
                    "getCachedImagePath" => HandleGetCachedImagePath(payload),
                    "cacheImage" => await HandleCacheImageAsync(payload),
                    "clearImageCache" => HandleClearImageCache(),
                    "logout" => await HandleLogoutAsync(),
                    "exportCookies" => await HandleExportCookiesAsync(),
                    "importCookies" => await HandleImportCookiesAsync(payload),
                    "silentRenew" => await HandleSilentRenewAsync(),
                    "getEnv" => await HandleGetEnvAsync(),
                    "setImmersive" => await HandleSetImmersiveAsync(payload),
                    "setKeepScreenOn" => HandleSetKeepScreenOn(payload),
                    "setOrientation" => new { },
                    "setBrightness" => new { },
                    "setPipState" => new { },
                    "enterPip" => await HandleSetMiniWindowAsync(payload, forceOn: true),
                    "setMiniWindow" => await HandleSetMiniWindowAsync(payload, forceOn: false),
                    "startWindowDrag" => await HandleStartWindowDragAsync(),
                    "startWindowResize" => await HandleStartWindowResizeAsync(payload),
                    "getLanStreamUrl" => new { url = "", lanIp = _dlna.GetPrimaryLanIp() },
                    "registerCastSubtitle" => new { url = "", lanIp = _dlna.GetPrimaryLanIp() },
                    "dlnaDiscover" => await HandleDlnaDiscoverAsync(payload),
                    "dlnaCast" => await HandleDlnaCastAsync(payload),
                    "dlnaControl" => await HandleDlnaControlAsync(payload),
                    "dlnaStatus" => await HandleDlnaStatusAsync(payload),
                    "getRemoteServerInfo" => new { lanIp = _dlna.GetPrimaryLanIp(), port = _streamProxy.Port, pairCode = "", deviceName = Environment.MachineName, isTv = false, lastRemoteActiveMs = 0L },
                    "updateRemoteState" => new { },
                    "scanLanRemotes" => await HandleScanLanRemotesAsync(payload),
                    "getNativePlaybackCaps" => _streamProxy.GetNativePlaybackCaps(),
                    "probeStream" => await HandleProbeStreamAsync(payload),
                    "stopTranscode" => HandleStopTranscode(payload),
                    _ => throw new InvalidOperationException($"未知方法: {method}"),
                };
                Reply(id, true, result);
            }
            catch (Exception ex)
            {
                Reply(id, false, ex.Message);
            }
        });
    }

    private void Reply(int id, bool ok, object? payload)
    {
        var payloadJson = JsonSerializer.Serialize(payload ?? new { });
        var script = $"window.__sibaoDesktopResolve({id}, {(ok ? "true" : "false")}, {payloadJson});";
        _mainForm.RunOnUi(() =>
        {
            try
            {
                _ = _mainForm.CoreWebView?.ExecuteScriptAsync(script);
            }
            catch { }
        });
    }

    private async Task<object> HandleExportCookiesAsync()
    {
        var list = await _mainForm.ExportCookiesAsync();
        Log($"exportCookies count={list.Count} hasSson={list.Any(c => c.Name.Equals("SSON", StringComparison.OrdinalIgnoreCase))}");
        return new
        {
            cookies = list.Select(c => new
            {
                name = c.Name,
                value = c.Value,
                domain = c.Domain,
                path = c.Path,
                secure = c.Secure,
                httpOnly = c.HttpOnly,
                expiresUnix = c.ExpiresUnix,
            }).ToList(),
        };
    }

    private async Task<object> HandleImportCookiesAsync(JsonElement payload)
    {
        bool clearFirst = GetBool(payload, "clearFirst", true);
        var incoming = new List<StoredCookie>();
        if (payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("cookies", out var arr) &&
            arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in arr.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var name = GetString(item, "name");
                var domain = GetString(item, "domain");
                if (string.IsNullOrWhiteSpace(name) || string.IsNullOrWhiteSpace(domain)) continue;
                long exp = 0;
                if (item.TryGetProperty("expiresUnix", out var expEl))
                {
                    if (expEl.ValueKind == JsonValueKind.Number && expEl.TryGetInt64(out var v)) exp = v;
                }
                incoming.Add(new StoredCookie
                {
                    Name = name!,
                    Value = GetString(item, "value") ?? "",
                    Domain = domain!,
                    Path = GetString(item, "path") ?? "/",
                    Secure = GetBool(item, "secure", true),
                    HttpOnly = GetBool(item, "httpOnly", false),
                    ExpiresUnix = exp,
                });
            }
        }
        int imported = await _mainForm.ImportCookiesAsync(incoming, clearFirst);
        Log($"importCookies count={imported} clearFirst={clearFirst}");
        return new { imported };
    }

    private async Task<object> HandleSilentRenewAsync()
    {
        bool ok = await _mainForm.SilentSsoRenewInCloudWebViewAsync();
        if (!ok)
        {
            ok = await VerifyLoggedInAsync();
        }
        Log($"silentRenew -> {ok}");
        return new { renewed = ok };
    }

    private object HandleHasStreamChunks(JsonElement payload)
    {
        var key = GetString(payload, "key");
        var list = new List<long>();
        if (payload.ValueKind == JsonValueKind.Object &&
            payload.TryGetProperty("chunks", out var arr) &&
            arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var el in arr.EnumerateArray())
            {
                if (el.ValueKind == JsonValueKind.Number && el.TryGetInt64(out var idx)) list.Add(idx);
            }
        }
        var (allHit, hitCount, total) = _streamProxy.CheckCachedChunks(key ?? "", list);
        return new { allHit, hitCount, total };
    }

    private async Task<object> HandlePrepareStreamAsync(JsonElement payload)
    {
        var key = GetString(payload, "key");
        var url = GetString(payload, "url");
        if (string.IsNullOrWhiteSpace(key) || string.IsNullOrWhiteSpace(url))
            throw new ArgumentException("缺少 key 或 url");

        long totalSize = 0;
        long warmupOffsetBytes = 0;
        double warmupResumeRatio = 0;
        if (payload.ValueKind == JsonValueKind.Object)
        {
            if (payload.TryGetProperty("totalSize", out var tsEl) && tsEl.ValueKind == JsonValueKind.Number && tsEl.TryGetInt64(out var v))
                totalSize = v;
            if (payload.TryGetProperty("warmupOffsetBytes", out var offEl) && offEl.ValueKind == JsonValueKind.Number && offEl.TryGetInt64(out var ov))
                warmupOffsetBytes = ov;
            if (payload.TryGetProperty("warmupResumeRatio", out var ratEl) && ratEl.ValueKind == JsonValueKind.Number && ratEl.TryGetDouble(out var rv))
                warmupResumeRatio = rv;
        }
        bool warmup = GetBool(payload, "warmup", false);
        int warmupHeadChunks = GetInt(payload, "warmupHeadChunks", 0);
        int warmupResumeChunks = GetInt(payload, "warmupResumeChunks", 0);
        bool backgroundPriority = GetBool(payload, "backgroundPriority", false);
        string? fileName = GetString(payload, "fileName");

        var (proxyUrl, resolvedSize, ct, cachedHeadChunks) = await _streamProxy.PrepareStreamAsync(
            key!,
            url!,
            totalSize,
            warmup,
            warmupHeadChunks,
            warmupOffsetBytes,
            warmupResumeChunks,
            backgroundPriority,
            warmupResumeRatio,
            fileName);
        return new { proxyUrl, totalSize = resolvedSize, contentType = ct, cachedHeadChunks };
    }

    private async Task<object> HandleProbeStreamAsync(JsonElement payload)
    {
        var key = GetString(payload, "key") ?? "";
        var info = await _streamProxy.ProbeStreamAsync(key);
        return info ?? (object)new { };
    }

    private object HandleStopTranscode(JsonElement payload)
    {
        var key = GetString(payload, "key");
        _streamProxy.StopTranscode(key);
        return new { ok = true };
    }

    private async Task<object> HandleOpenLoginAsync(JsonElement payload)
    {
        string? url = GetString(payload, "url");
        Log($"openLogin start url={url ?? "(default)"}");
        bool completed = await _mainForm.ShowLoginDialogAsync(url, VerifyLoggedInAsync);
        Log($"openLogin done completed={completed}");
        return new { completed };
    }

    public async Task<bool> VerifyLoggedInAsync()
    {
        try
        {
            // 使用共享 CoreWebView2Environment 的同源隐藏 WebView2 校验（与登录窗同 IP、同 HTTP/2 连接池）
            var url = $"https://cloud.189.cn/api/open/user/getUserInfoForPortal.action?noCache={Random.Shared.NextDouble()}";
            var r = await _mainForm.FetchInCloudWebViewAsync(url, "GET", new Dictionary<string, string>
            {
                ["Accept"] = "application/json;charset=UTF-8",
            }, null, 10000);
            if (r.status == 400 && r.body.Contains("check ip error", StringComparison.OrdinalIgnoreCase))
            {
                await _mainForm.ReloadCloudApiPageAsync();
                r = await _mainForm.FetchInCloudWebViewAsync(url, "GET", new Dictionary<string, string>
                {
                    ["Accept"] = "application/json;charset=UTF-8",
                }, null, 10000);
            }
            if (r.status != 200 || string.IsNullOrWhiteSpace(r.body) || r.body.TrimStart().StartsWith('<'))
            {
                Log($"verify fail status={r.status} err={r.error ?? "-"} body={(r.body.Length > 120 ? r.body[..120] : r.body)}");
                return false;
            }
            using var doc = JsonDocument.Parse(r.body);
            if (doc.RootElement.TryGetProperty("res_code", out var rc))
            {
                return rc.ValueKind == JsonValueKind.Number && rc.GetInt32() == 0;
            }
            return doc.RootElement.TryGetProperty("loginName", out _);
        }
        catch (Exception ex)
        {
            Log($"verify ex: {ex.Message}");
            return false;
        }
    }

    private async Task<object> HandleRequestAsync(JsonElement payload)
    {
        var url = GetString(payload, "url");
        if (string.IsNullOrWhiteSpace(url)) throw new ArgumentException("缺少 url");

        var methodStr = GetString(payload, "method") ?? "GET";
        var follow = GetBool(payload, "followRedirects", true);
        var timeoutMs = GetInt(payload, "timeout", 20000);
        var body = GetString(payload, "body");
        var headers = GetHeaders(payload);

        // 对 cloud.189.cn 业务接口统一走同源隐藏 WebView2 的 fetch()（原生 Chromium HTTP/2 单连接多路复用），
        // 彻底避免公司多线宽带多 TCP 出口轮询触发天翼云盘 check ip error！
        var firstUri = new Uri(url!);
        if (firstUri.Host.Equals("cloud.189.cn", StringComparison.OrdinalIgnoreCase))
        {
            if (firstUri.AbsolutePath.Contains("loginUrl.action", StringComparison.OrdinalIgnoreCase))
            {
                Log("silentRenew via SilentSsoRenewInCloudWebViewAsync");
                await _mainForm.SilentSsoRenewInCloudWebViewAsync();
                return new { status = 200, url = "https://cloud.189.cn/web/main/", location = (string?)null, contentType = "text/html", body = "ok" };
            }

            var wr = await _mainForm.FetchInCloudWebViewAsync(url!, methodStr, headers, body, timeoutMs);
            if (wr.status == 400 && wr.body.Contains("check ip error", StringComparison.OrdinalIgnoreCase))
            {
                Log($"wv check ip error on {firstUri.AbsolutePath}, running SilentSsoRenewInCloudWebViewAsync...");
                await _mainForm.SilentSsoRenewInCloudWebViewAsync();
                wr = await _mainForm.FetchInCloudWebViewAsync(url!, methodStr, headers, body, timeoutMs);
            }
            if (!string.IsNullOrEmpty(wr.error))
            {
                Log($"wv fetch err {firstUri.AbsolutePath}: {wr.error}");
                throw new InvalidOperationException("网络请求失败：" + wr.error);
            }
            if (wr.status >= 300 || wr.body.Contains("InvalidSessionKey", StringComparison.OrdinalIgnoreCase))
            {
                var sn = wr.body.Length > 180 ? wr.body[..180] : wr.body;
                Log($"wv {methodStr} {firstUri.AbsolutePath} -> {wr.status} body={sn.Replace('\r', ' ').Replace('\n', ' ')}");
            }
            return new
            {
                status = wr.status,
                url = wr.url,
                location = wr.location,
                contentType = wr.contentType,
                body = wr.body,
            };
        }

        var current = url!;
        using var cts = new CancellationTokenSource(Math.Clamp(timeoutMs, 3000, 60000));

        for (int hops = 0; hops <= 10; hops++)
        {
            var uri = new Uri(current);
            var httpMethod = new HttpMethod(methodStr.ToUpperInvariant());
            using var req = BuildRequest(httpMethod, uri, headers, hops == 0 ? body : null);
            using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseContentRead, cts.Token);
            IngestCookiesToAll(uri, resp);

            int code = (int)resp.StatusCode;
            string? loc = resp.Headers.Location != null
                ? (resp.Headers.Location.IsAbsoluteUri ? resp.Headers.Location.ToString() : new Uri(uri, resp.Headers.Location).ToString())
                : null;

            if (follow && loc != null && code >= 300 && code < 400 && hops < 10)
            {
                current = loc;
                if (code == 302 || code == 303) methodStr = "GET";
                continue;
            }

            var bytes = await resp.Content.ReadAsByteArrayAsync(cts.Token);
            var text = Encoding.UTF8.GetString(bytes);
            var ct = resp.Content.Headers.ContentType?.ToString();
            if (code >= 300 || text.Contains("InvalidSessionKey", StringComparison.OrdinalIgnoreCase) || text.Contains("errorCode", StringComparison.OrdinalIgnoreCase))
            {
                var snippet = text.Length > 180 ? text[..180] : text;
                Log($"req {methodStr} {uri.Host}{uri.AbsolutePath} -> {code} loc={loc ?? "-"} body={snippet.Replace('\r', ' ').Replace('\n', ' ')}");
            }

            return new
            {
                status = code,
                url = current,
                location = loc,
                contentType = ct,
                body = text,
            };
        }

        throw new InvalidOperationException("重定向次数过多");
    }

    private async Task<object> HandleResolveRedirectAsync(JsonElement payload)
    {
        var url = GetString(payload, "url");
        if (string.IsNullOrWhiteSpace(url)) throw new ArgumentException("缺少 url");

        // 快速重试机制：4.5s -> 7.5s -> 12s，避免单次天翼 CDN 跳转卡顿白等 18 秒直接报错
        int[] timeouts = [4500, 7500, 12000];
        Exception? lastEx = null;
        for (int attempt = 0; attempt < timeouts.Length; attempt++)
        {
            try
            {
                var current = url!;
                using var cts = new CancellationTokenSource(TimeSpan.FromMilliseconds(timeouts[attempt]));
                for (int i = 0; i < 6; i++)
                {
                    var uri = new Uri(current);
                    var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
                    {
                        ["Range"] = "bytes=0-0",
                    };
                    using var req = BuildRequest(HttpMethod.Get, uri, headers, null);
                    using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token);
                    IngestCookiesToAll(uri, resp);

                    int code = (int)resp.StatusCode;
                    string? loc = resp.Headers.Location != null
                        ? (resp.Headers.Location.IsAbsoluteUri ? resp.Headers.Location.ToString() : new Uri(uri, resp.Headers.Location).ToString())
                        : null;

                    if (code >= 300 && code < 400 && loc != null)
                    {
                        current = loc;
                        continue;
                    }

                    string? cr = resp.Content.Headers.ContentRange?.ToString();
                    if (code == 200 || code == 206)
                    {
                        return new
                        {
                            status = code,
                            url = current,
                            contentRange = cr,
                        };
                    }
                    throw new InvalidOperationException($"播放地址不可用（HTTP {code}）");
                }
                throw new InvalidOperationException("跳转次数过多");
            }
            catch (Exception ex) when (attempt < timeouts.Length - 1)
            {
                lastEx = ex;
                Log($"resolveRedirect retry#{attempt + 1}: {ex.Message}");
                await Task.Delay(120 * (attempt + 1));
            }
        }
        throw lastEx ?? new InvalidOperationException("解析播放地址失败");
    }

    private object HandleGetCachedImagePath(JsonElement payload)
    {
        var key = GetString(payload, "key");
        if (string.IsNullOrWhiteSpace(key)) return new { hit = false };

        var file = FindCachedImageFile(key!);
        if (file != null && file.Exists && file.Length > 128)
        {
            try
            {
                if (DateTime.UtcNow - file.LastWriteTimeUtc > LruTouchInterval)
                    file.LastWriteTimeUtc = DateTime.UtcNow;
            }
            catch { }
            return new
            {
                hit = true,
                path = $"https://covers.sibaocinema.local/{Uri.EscapeDataString(file.Name)}",
                size = file.Length,
            };
        }
        return new { hit = false };
    }

    private async Task<object> HandleCacheImageAsync(JsonElement payload)
    {
        var key = GetString(payload, "key");
        var url = GetString(payload, "url");
        if (string.IsNullOrWhiteSpace(key) || string.IsNullOrWhiteSpace(url))
            throw new ArgumentException("缺少 key 或 url");

        var safe = SanitizeKey(key!);
        var sem = _imgLocks.GetOrAdd(safe, _ => new SemaphoreSlim(1, 1));
        await sem.WaitAsync();
        try
        {
            var existing = FindCachedImageFile(key!);
            if (existing != null && existing.Exists && existing.Length > 128)
            {
                try { existing.LastWriteTimeUtc = DateTime.UtcNow; } catch { }
                return new
                {
                    path = $"https://covers.sibaocinema.local/{Uri.EscapeDataString(existing.Name)}",
                    size = existing.Length,
                    cached = true,
                };
            }

            string current = url!;
            HttpResponseMessage? finalResp = null;
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(18));

            try
            {
                for (int hops = 0; hops < 6; hops++)
                {
                    var uri = new Uri(current);
                    using var req = BuildRequest(HttpMethod.Get, uri, null, null);
                    var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token);
                    int code = (int)resp.StatusCode;
                    string? loc = resp.Headers.Location != null
                        ? (resp.Headers.Location.IsAbsoluteUri ? resp.Headers.Location.ToString() : new Uri(uri, resp.Headers.Location).ToString())
                        : null;
                    if (code >= 300 && code < 400 && loc != null)
                    {
                        resp.Dispose();
                        current = loc;
                        continue;
                    }
                    finalResp = resp;
                    break;
                }

                if (finalResp == null || !finalResp.IsSuccessStatusCode)
                {
                    int code = finalResp != null ? (int)finalResp.StatusCode : 0;
                    throw new InvalidOperationException($"下载封面失败（HTTP {code}）");
                }

                var ct = finalResp.Content.Headers.ContentType?.MediaType?.ToLowerInvariant() ?? "";
                string ext = ".jpg";
                if (ct.Contains("png")) ext = ".png";
                else if (ct.Contains("webp")) ext = ".webp";
                else if (ct.Contains("gif")) ext = ".gif";

                var destPath = Path.Combine(_coversDir, safe + ext);
                var tmpPath = Path.Combine(_coversDir, $"{safe}.tmp_{Guid.NewGuid():N}");

                long total = 0;
                try
                {
                    await using (var src = await finalResp.Content.ReadAsStreamAsync(cts.Token))
                    await using (var dst = File.Create(tmpPath))
                    {
                        var buf = new byte[16384];
                        int n;
                        while ((n = await src.ReadAsync(buf, cts.Token)) > 0)
                        {
                            await dst.WriteAsync(buf.AsMemory(0, n), cts.Token);
                            total += n;
                            if (total > 12L * 1024L * 1024L)
                                throw new InvalidOperationException("图片过大");
                        }
                    }

                    if (total < 128)
                    {
                        try { File.Delete(tmpPath); } catch { }
                        throw new InvalidOperationException("封面内容无效");
                    }

                    File.Move(tmpPath, destPath, overwrite: true);
                    TrimImageCacheDir();

                    return new
                    {
                        path = $"https://covers.sibaocinema.local/{Uri.EscapeDataString(safe + ext)}",
                        size = total,
                        cached = false,
                    };
                }
                catch
                {
                    try { if (File.Exists(tmpPath)) File.Delete(tmpPath); } catch { }
                    throw;
                }
            }
            finally
            {
                finalResp?.Dispose();
            }
        }
        finally
        {
            sem.Release();
        }
    }

    private object HandleClearImageCache()
    {
        int removed = 0;
        try
        {
            foreach (var f in Directory.EnumerateFiles(_coversDir))
            {
                try { File.Delete(f); removed++; } catch { }
            }
        }
        catch { }
        return new { removed };
    }

    private async Task<object> HandleLogoutAsync()
    {
        Log("logout called");
        await _mainForm.RunOnUiAsync(() =>
        {
            _vault.ClearAll(_mainForm.CoreWebView?.CookieManager);
            return Task.CompletedTask;
        });
        await _mainForm.ReloadCloudApiPageAsync("https://cloud.189.cn/web/login.html");
        return new { };
    }

    private Task<object> HandleGetEnvAsync()
    {
        return _mainForm.RunOnUiAsync<object>(() =>
        {
            var sz = _mainForm.ClientSize;
            float dpi = _mainForm.DeviceDpi / 96f;
            return Task.FromResult<object>(new
            {
                isTv = false,
                isDesktop = true,
                hasTouch = false,
                model = $"Windows Desktop ({Environment.OSVersion.Version.Major}.{Environment.OSVersion.Version.Minor})",
                sdk = 34,
                widthPx = Math.Max(1024, sz.Width),
                heightPx = Math.Max(640, sz.Height),
                density = dpi <= 0 ? 1.0f : dpi,
                supportsPip = true,
            });
        });
    }

    private async Task<object> HandleSetImmersiveAsync(JsonElement payload)
    {
        bool on = GetBool(payload, "on", false);
        await _mainForm.RunOnUiAsync(() =>
        {
            _mainForm.SetFullscreen(on);
            return Task.CompletedTask;
        });
        return new { };
    }

    private async Task<object> HandleSetMiniWindowAsync(JsonElement payload, bool forceOn)
    {
        bool on = forceOn || GetBool(payload, "on", false);
        int w = GetInt(payload, "width", 16);
        int h = GetInt(payload, "height", 9);
        bool active = false;
        await _mainForm.RunOnUiAsync(() =>
        {
            active = _mainForm.SetMiniWindow(on, w, h);
            return Task.CompletedTask;
        });
        return new { entered = active, active };
    }

    private async Task<object> HandleStartWindowDragAsync()
    {
        await _mainForm.RunOnUiAsync(() =>
        {
            _mainForm.StartWindowDrag();
            return Task.CompletedTask;
        });
        return new { };
    }

    private async Task<object> HandleStartWindowResizeAsync(JsonElement payload)
    {
        string edge = GetString(payload, "edge") ?? "se";
        await _mainForm.RunOnUiAsync(() =>
        {
            _mainForm.StartWindowResize(edge);
            return Task.CompletedTask;
        });
        return new { };
    }

    private async Task<object> HandleDlnaDiscoverAsync(JsonElement payload)
    {
        int timeoutMs = GetInt(payload, "timeoutMs", 2400);
        var list = await _dlna.DiscoverAsync(timeoutMs);
        return new
        {
            devices = list.Select(d => new
            {
                id = d.Id,
                name = d.Name,
                manufacturer = d.Manufacturer,
                host = d.Host,
            }).ToList(),
            lanIp = _dlna.GetPrimaryLanIp(),
        };
    }

    private async Task<object> HandleDlnaCastAsync(JsonElement payload)
    {
        string deviceId = GetString(payload, "deviceId") ?? "";
        string url = GetString(payload, "url") ?? "";
        string title = GetString(payload, "title") ?? "四宝影院";
        int startPosition = GetInt(payload, "startPosition", 0);
        string subtitleUrl = GetString(payload, "subtitleUrl") ?? "";
        bool ok = await _dlna.CastMediaAsync(deviceId, url, title, startPosition, subtitleUrl);
        return new { ok };
    }

    private async Task<object> HandleDlnaControlAsync(JsonElement payload)
    {
        string deviceId = GetString(payload, "deviceId") ?? "";
        string action = GetString(payload, "action") ?? "";
        int value = GetInt(payload, "value", 0);
        bool ok = action switch
        {
            "play" => await _dlna.PlayAsync(deviceId),
            "pause" => await _dlna.PauseAsync(deviceId),
            "stop" => await _dlna.StopAsync(deviceId),
            "seek" => await _dlna.SeekAsync(deviceId, value),
            "volume" => await _dlna.SetVolumeAsync(deviceId, value),
            _ => false,
        };
        return new { ok };
    }

    private async Task<object> HandleDlnaStatusAsync(JsonElement payload)
    {
        string deviceId = GetString(payload, "deviceId") ?? "";
        var st = await _dlna.GetStatusAsync(deviceId);
        return new
        {
            state = st.State,
            position = st.Position,
            duration = st.Duration,
            volume = st.Volume,
        };
    }

    private object HandleSetKeepScreenOn(JsonElement payload)
    {
        bool on = GetBool(payload, "on", false);
        try
        {
            SetThreadExecutionState(on ? (ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED) : ES_CONTINUOUS);
        }
        catch { }
        return new { };
    }

    private HttpRequestMessage BuildRequest(
        HttpMethod method,
        Uri uri,
        Dictionary<string, string>? customHeaders,
        string? body)
    {
        var req = new HttpRequestMessage(method, uri);
        req.Headers.TryAddWithoutValidation("User-Agent", DesktopUserAgent);

        bool hasReferer = false;
        string? contentType = null;
        if (customHeaders != null)
        {
            foreach (var kv in customHeaders)
            {
                if (kv.Key.Equals("Referer", StringComparison.OrdinalIgnoreCase)) hasReferer = true;
                if (kv.Key.Equals("Content-Type", StringComparison.OrdinalIgnoreCase))
                {
                    contentType = kv.Value;
                    continue;
                }
                req.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
            }
        }
        if (!hasReferer && uri.Host.EndsWith("189.cn", StringComparison.OrdinalIgnoreCase))
        {
            req.Headers.TryAddWithoutValidation("Referer", "https://cloud.189.cn/web/main/");
        }

        // 只向 189.cn 域附带登录 Cookie，避免泄漏给第三方 CDN
        if (uri.Host.EndsWith("189.cn", StringComparison.OrdinalIgnoreCase))
        {
            var cookieHeader = _vault.GetCookieHeader(uri);
            if (!string.IsNullOrEmpty(cookieHeader))
            {
                req.Headers.TryAddWithoutValidation("Cookie", cookieHeader);
            }
        }

        if (body != null && method != HttpMethod.Get && method != HttpMethod.Head)
        {
            req.Content = new StringContent(body, Encoding.UTF8, contentType ?? "application/x-www-form-urlencoded");
        }

        return req;
    }

    private void IngestCookiesToAll(Uri uri, HttpResponseMessage resp)
    {
        _vault.IngestResponseHeaders(uri, resp, sc =>
        {
            _mainForm.RunOnUi(() =>
            {
                try
                {
                    var cm = _mainForm.CoreWebView?.CookieManager;
                    if (cm == null) return;
                    var wvCookie = cm.CreateCookie(sc.Name, sc.Value, sc.Domain, sc.Path);
                    wvCookie.IsSecure = sc.Secure;
                    wvCookie.IsHttpOnly = sc.HttpOnly;
                    wvCookie.Expires = DateTimeOffset.FromUnixTimeSeconds(sc.ExpiresUnix).UtcDateTime;
                    cm.AddOrUpdateCookie(wvCookie);
                }
                catch { }
            });
        });
    }

    private async Task<object> HandleScanLanRemotesAsync(JsonElement payload)
    {
        int targetPort = GetInt(payload, "port", 19847);
        string lanIp = _dlna.GetPrimaryLanIp();
        var hits = new ConcurrentBag<object>();
        if (!string.IsNullOrEmpty(lanIp) && Regex.IsMatch(lanIp, @"^\d+\.\d+\.\d+\.\d+$"))
        {
            string prefix = lanIp[..(lanIp.LastIndexOf('.') + 1)];
            using var sem = new SemaphoreSlim(32, 32);
            var tasks = Enumerable.Range(1, 254).Select(async i =>
            {
                string ip = prefix + i;
                if (ip == lanIp) return;
                await sem.WaitAsync();
                try
                {
                    using var cts = new CancellationTokenSource(550);
                    using var resp = await _http.GetAsync($"http://{ip}:{targetPort}/remote/ping", cts.Token);
                    if (!resp.IsSuccessStatusCode) return;
                    var text = await resp.Content.ReadAsStringAsync(cts.Token);
                    using var doc = JsonDocument.Parse(text);
                    if (doc.RootElement.TryGetProperty("app", out var appProp) && appProp.GetString() == "sibao-cinema")
                    {
                        hits.Add(new
                        {
                            host = ip,
                            port = doc.RootElement.TryGetProperty("port", out var pp) ? pp.GetInt32() : targetPort,
                            device = doc.RootElement.TryGetProperty("device", out var dp) ? (dp.GetString() ?? "四宝投影仪") : "四宝投影仪",
                            isTv = doc.RootElement.TryGetProperty("isTv", out var tvp) && tvp.GetBoolean(),
                        });
                    }
                }
                catch { }
                finally { sem.Release(); }
            });
            await Task.WhenAll(tasks);
        }
        return new { lanIp, devices = hits.ToArray() };
    }

    private static string SanitizeKey(string key)
    {
        var s = SafeKeyRegex.Replace(key, "_");
        return s.Length > 96 ? s[..96] : s;
    }

    private FileInfo? FindCachedImageFile(string key)
    {
        var safe = SanitizeKey(key);
        foreach (var ext in new[] { ".jpg", ".png", ".webp", ".gif" })
        {
            var p = Path.Combine(_coversDir, safe + ext);
            var fi = new FileInfo(p);
            if (fi.Exists && fi.Length > 128) return fi;
        }
        return null;
    }

    private void TrimImageCacheDir()
    {
        try
        {
            var dir = new DirectoryInfo(_coversDir);
            var files = dir.GetFiles().Where(f => !f.Name.Contains(".tmp_", StringComparison.Ordinal)).ToList();
            long total = files.Sum(f => f.Length);
            if (files.Count <= MaxImgCacheFiles && total <= MaxImgCacheBytes) return;

            files.Sort((a, b) => a.LastWriteTimeUtc.CompareTo(b.LastWriteTimeUtc));
            int remain = files.Count;
            foreach (var f in files)
            {
                if (remain <= MaxImgCacheFiles - 200 && total <= MaxImgCacheBytes * 85 / 100) break;
                long len = f.Length;
                try
                {
                    f.Delete();
                    total -= len;
                    remain--;
                }
                catch { }
            }
        }
        catch { }
    }

    private static string? GetString(JsonElement obj, string prop)
    {
        if (obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(prop, out var v) && v.ValueKind == JsonValueKind.String)
            return v.GetString();
        return null;
    }

    private static bool GetBool(JsonElement obj, string prop, bool fallback)
    {
        if (obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(prop, out var v))
        {
            if (v.ValueKind == JsonValueKind.True) return true;
            if (v.ValueKind == JsonValueKind.False) return false;
        }
        return fallback;
    }

    private static int GetInt(JsonElement obj, string prop, int fallback)
    {
        if (obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(prop, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var n))
            return n;
        return fallback;
    }

    private static Dictionary<string, string> GetHeaders(JsonElement obj)
    {
        var dict = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty("headers", out var h) && h.ValueKind == JsonValueKind.Object)
        {
            foreach (var p in h.EnumerateObject())
            {
                if (p.Value.ValueKind == JsonValueKind.String)
                {
                    var val = p.Value.GetString();
                    if (val != null) dict[p.Name] = val;
                }
            }
        }
        return dict;
    }
}
