using System.Collections.Concurrent;
using System.Drawing;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace SibaoCinema.Windows;

public sealed class WebFetchResponse
{
    public int status { get; set; }
    public string url { get; set; } = "";
    public string? location { get; set; }
    public string? contentType { get; set; }
    public string body { get; set; } = "";
    public string? error { get; set; }
}

public sealed class MainForm : Form
{
    private readonly WebView2 _webView = new();
    // 隐藏的同源天翼云盘 WebView2：与登录窗共享同一个 CoreWebView2Environment 和 Chromium HTTP/2 单长连接，
    // 彻底解决多线宽带 NAT 出口轮询触发天翼云盘 check ip error 的问题
    private readonly WebView2 _apiWebView = new();
    private readonly ConcurrentDictionary<int, TaskCompletionSource<WebFetchResponse>> _apiPending = new();
    private int _apiSeq;
    private readonly SemaphoreSlim _apiReloadLock = new(1, 1);
    private TaskCompletionSource<bool> _apiReadyTcs = new(TaskCreationOptions.RunContinuationsAsynchronously);

    private readonly string _dataRoot;
    private readonly string _coversDir;
    private readonly CookieVault _vault;
    private readonly Cloud189Bridge _bridge;
    private CoreWebView2Environment? _env;
    private Icon? _appIcon;

    private bool _isFullscreen;
    private FormBorderStyle _prevBorderStyle;
    private FormWindowState _prevWindowState;
    private Rectangle _prevBounds;

    private bool _isMiniWindow;
    private FormBorderStyle _miniPrevBorderStyle = FormBorderStyle.Sizable;
    private FormWindowState _miniPrevWindowState = FormWindowState.Normal;
    private Rectangle _miniPrevBounds;
    private Size _miniPrevMinSize = new Size(920, 620);
    private Rectangle _lastMiniBounds;

    public CoreWebView2? CoreWebView => _webView.CoreWebView2;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    private const int WM_NCLBUTTONDOWN = 0x00A1;
    private const int HTCAPTION = 2;
    private const int HTLEFT = 10;
    private const int HTRIGHT = 11;
    private const int HTTOP = 12;
    private const int HTTOPLEFT = 13;
    private const int HTTOPRIGHT = 14;
    private const int HTBOTTOM = 15;
    private const int HTBOTTOMLEFT = 16;
    private const int HTBOTTOMRIGHT = 17;

    public MainForm()
    {
        _dataRoot = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "SibaoCinema"
        );
        _coversDir = Path.Combine(_dataRoot, "covers");
        Directory.CreateDirectory(_dataRoot);
        Directory.CreateDirectory(_coversDir);

        _vault = new CookieVault(_dataRoot);
        _bridge = new Cloud189Bridge(this, _vault, _coversDir);

        Text = "四宝影院";
        Size = new Size(1280, 820);
        MinimumSize = new Size(920, 620);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(16, 26, 38);
        ForeColor = Color.White;
        KeyPreview = true;

        _appIcon = LoadEmbeddedIcon();
        if (_appIcon != null) Icon = _appIcon;

        _apiWebView.Size = new Size(1, 1);
        _apiWebView.Location = new Point(-20, -20);
        _apiWebView.TabStop = false;

        _webView.Dock = DockStyle.Fill;
        _webView.DefaultBackgroundColor = Color.FromArgb(16, 26, 38);

        Controls.Add(_webView);
        Controls.Add(_apiWebView);
        _apiWebView.SendToBack();

        Shown += async (_, _) => await InitializeAsync();
        FormClosed += (_, _) => _bridge.Shutdown();
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        try
        {
            int dark = 1;
            DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
        }
        catch { }
    }

    private static Icon? LoadEmbeddedIcon()
    {
        try
        {
            using var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("SibaoCinema.app.ico");
            if (s != null) return new Icon(s);
        }
        catch { }
        return null;
    }

    private string ExtractEmbeddedWebAssets()
    {
        using var resStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("SibaoCinema.www.zip")
            ?? throw new InvalidOperationException("缺少内嵌前端资源 SibaoCinema.www.zip");

        using var ms = new MemoryStream();
        resStream.CopyTo(ms);
        var bytes = ms.ToArray();
        var hash = Convert.ToHexString(SHA256.HashData(bytes))[..12].ToLowerInvariant();

        var wwwBase = Path.Combine(_dataRoot, "www");
        var targetDir = Path.Combine(wwwBase, hash);
        var marker = Path.Combine(targetDir, ".ready");

        if (!File.Exists(marker))
        {
            if (Directory.Exists(targetDir)) Directory.Delete(targetDir, true);
            Directory.CreateDirectory(targetDir);
            ms.Position = 0;
            using (var zip = new ZipArchive(ms, ZipArchiveMode.Read))
            {
                zip.ExtractToDirectory(targetDir, overwriteFiles: true);
            }
            File.WriteAllText(marker, DateTime.UtcNow.ToString("O"));

            // 清理旧版本解压残留（保留最近 2 份）
            try
            {
                var dirs = new DirectoryInfo(wwwBase).GetDirectories()
                    .OrderByDescending(d => d.LastWriteTimeUtc)
                    .Skip(2);
                foreach (var old in dirs)
                {
                    try { old.Delete(true); } catch { }
                }
            }
            catch { }
        }

        return targetDir;
    }

    private async Task InitializeAsync()
    {
        try
        {
            var wwwDir = await Task.Run(ExtractEmbeddedWebAssets);
            var wvUserData = Path.Combine(_dataRoot, "WebView2");
            Directory.CreateDirectory(wvUserData);

            var options = new CoreWebView2EnvironmentOptions
            {
                // 强制直连本机网络、完全绕过系统代理（避免 Clash 等代理导致天翼云盘 check ip error 掉线，同时视频播放不走代理流量）
                AdditionalBrowserArguments = "--autoplay-policy=no-user-gesture-required --no-proxy-server",
            };
            _env = await CoreWebView2Environment.CreateAsync(null, wvUserData, options);
            await _webView.EnsureCoreWebView2Async(_env);

            var core = _webView.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsSwipeNavigationEnabled = false;
            core.Settings.IsPinchZoomEnabled = false;
            core.Settings.AreDevToolsEnabled = true;

            // 启动时把持久化 30 天 Cookie 恢复回 WebView2，再反向合并 WebView2 已有 Cookie
            _vault.RestoreToWebView(core.CookieManager);
            await _vault.MergeFromWebViewAsync(core.CookieManager);

            // 映射本地静态前端与封面磁盘缓存目录到离线 HTTPS 虚拟域
            core.SetVirtualHostNameToFolderMapping(
                "app.sibaocinema.local",
                wwwDir,
                CoreWebView2HostResourceAccessKind.Allow
            );
            core.SetVirtualHostNameToFolderMapping(
                "covers.sibaocinema.local",
                _coversDir,
                CoreWebView2HostResourceAccessKind.Allow
            );

            await core.AddScriptToExecuteOnDocumentCreatedAsync(Cloud189Bridge.PreloadBridgeScript);

            core.WebMessageReceived += (_, args) =>
            {
                try
                {
                    var raw = args.TryGetWebMessageAsString();
                    if (!string.IsNullOrEmpty(raw))
                    {
                        _bridge.HandleMessage(raw);
                    }
                }
                catch { }
            };

            core.ContainsFullScreenElementChanged += (_, _) =>
            {
                SetFullscreen(core.ContainsFullScreenElement);
            };

            core.NewWindowRequested += (_, args) =>
            {
                // 外部链接交给系统默认浏览器打开，避免弹出杂乱子窗口
                args.Handled = true;
                try
                {
                    if (!string.IsNullOrWhiteSpace(args.Uri) &&
                        (args.Uri.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                         args.Uri.StartsWith("http://", StringComparison.OrdinalIgnoreCase)))
                    {
                        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
                        {
                            FileName = args.Uri,
                            UseShellExecute = true,
                        });
                    }
                }
                catch { }
            };

            // 先立刻渲染本地前端界面（零白屏秒开已缓存片库），同时后台并行预热隐藏天翼 API WebView2
            core.Navigate("https://app.sibaocinema.local/index.html");
            _ = InitCloudApiWebViewAsync();
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                this,
                "启动四宝影院失败，请确认系统已安装 Microsoft Edge WebView2 Runtime。\n\n详情：" + ex.Message,
                "四宝影院启动异常",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
        }
    }

    public void SetFullscreen(bool on)
    {
        if (on && _isMiniWindow)
        {
            SetMiniWindow(false);
        }
        if (on == _isFullscreen) return;
        _isFullscreen = on;
        if (on)
        {
            _prevBorderStyle = FormBorderStyle;
            _prevWindowState = WindowState;
            _prevBounds = Bounds;
            WindowState = FormWindowState.Normal;
            FormBorderStyle = FormBorderStyle.None;
            Bounds = Screen.FromControl(this).Bounds;
            TopMost = false;
        }
        else
        {
            FormBorderStyle = _prevBorderStyle == FormBorderStyle.None ? FormBorderStyle.Sizable : _prevBorderStyle;
            Bounds = _prevBounds.Width > 200 ? _prevBounds : new Rectangle(100, 100, 1280, 820);
            WindowState = _prevWindowState;
        }
    }

    public bool SetMiniWindow(bool on, int aspectW = 16, int aspectH = 9)
    {
        if (on)
        {
            if (_isFullscreen)
            {
                SetFullscreen(false);
            }
            if (_isMiniWindow)
            {
                TopMost = true;
                return true;
            }

            _miniPrevBorderStyle = FormBorderStyle;
            _miniPrevWindowState = WindowState;
            _miniPrevBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            _miniPrevMinSize = MinimumSize;
            _isMiniWindow = true;

            var work = Screen.FromControl(this).WorkingArea;
            Rectangle target;
            if (_lastMiniBounds.Width >= 320 && _lastMiniBounds.Height >= 180
                && Screen.AllScreens.Any(s => s.WorkingArea.IntersectsWith(_lastMiniBounds)))
            {
                target = _lastMiniBounds;
            }
            else
            {
                double ratio = (aspectW > 0 && aspectH > 0) ? (double)aspectW / aspectH : (16.0 / 9.0);
                ratio = Math.Clamp(ratio, 0.75, 2.35);
                int w = Math.Clamp((int)Math.Round(512 * (DeviceDpi / 96.0)), 380, Math.Max(420, (int)(work.Width * 0.42)));
                int h = Math.Clamp((int)Math.Round(w / ratio), 200, Math.Max(220, (int)(work.Height * 0.48)));
                int x = Math.Max(work.Left + 16, work.Right - w - 24);
                int y = Math.Max(work.Top + 16, work.Bottom - h - 24);
                target = new Rectangle(x, y, w, h);
            }

            WindowState = FormWindowState.Normal;
            MinimumSize = new Size(320, 180);
            FormBorderStyle = FormBorderStyle.None;
            Bounds = target;
            TopMost = true;

            try
            {
                int round = 2; // DWMWCP_ROUND (Windows 11 圆角)
                DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int));
            }
            catch { }

            EmitPipChangeEvent(true);
            return true;
        }
        else
        {
            if (!_isMiniWindow) return false;
            _lastMiniBounds = Bounds;
            _isMiniWindow = false;
            TopMost = false;
            MinimumSize = _miniPrevMinSize.Width > 0 ? _miniPrevMinSize : new Size(920, 620);
            FormBorderStyle = _miniPrevBorderStyle == FormBorderStyle.None ? FormBorderStyle.Sizable : _miniPrevBorderStyle;
            Bounds = _miniPrevBounds.Width > 300 ? _miniPrevBounds : new Rectangle(100, 100, 1280, 820);
            WindowState = _miniPrevWindowState;
            EmitPipChangeEvent(false);
            return false;
        }
    }

    public void StartWindowDrag()
    {
        if (!_isMiniWindow || IsDisposed) return;
        try
        {
            ReleaseCapture();
            SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
        }
        catch { }
    }

    public void StartWindowResize(string edge)
    {
        if (!_isMiniWindow || IsDisposed) return;
        int ht = edge switch
        {
            "se" => HTBOTTOMRIGHT,
            "sw" => HTBOTTOMLEFT,
            "ne" => HTTOPRIGHT,
            "nw" => HTTOPLEFT,
            "e" => HTRIGHT,
            "w" => HTLEFT,
            "s" => HTBOTTOM,
            "n" => HTTOP,
            _ => HTBOTTOMRIGHT,
        };
        try
        {
            ReleaseCapture();
            SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)ht, IntPtr.Zero);
        }
        catch { }
    }

    private void EmitPipChangeEvent(bool active)
    {
        try
        {
            var script = $"window.dispatchEvent(new CustomEvent('jyc-pip-change', {{ detail: {{ active: {(active ? "true" : "false")}, closed: false, mode: 'desktop' }} }}));";
            _ = _webView.CoreWebView2?.ExecuteScriptAsync(script);
        }
        catch { }
    }

    private async Task InitCloudApiWebViewAsync()
    {
        if (_env == null)
        {
            _apiReadyTcs.TrySetResult(false);
            return;
        }
        try
        {
            await _apiWebView.EnsureCoreWebView2Async(_env);
            var apiCore = _apiWebView.CoreWebView2;
            apiCore.Settings.UserAgent = Cloud189Bridge.DesktopUserAgent;
            apiCore.Settings.AreDefaultContextMenusEnabled = false;
            apiCore.Settings.IsStatusBarEnabled = false;
            apiCore.IsMuted = true;

            apiCore.WebMessageReceived += (_, args) =>
            {
                try
                {
                    var raw = args.TryGetWebMessageAsString();
                    if (string.IsNullOrEmpty(raw)) return;
                    using var doc = JsonDocument.Parse(raw);
                    var root = doc.RootElement;
                    int id = root.GetProperty("id").GetInt32();
                    if (_apiPending.TryRemove(id, out var tcs))
                    {
                        var resp = new WebFetchResponse
                        {
                            status = root.TryGetProperty("status", out var st) ? st.GetInt32() : 0,
                            url = root.TryGetProperty("url", out var u) ? (u.GetString() ?? "") : "",
                            location = root.TryGetProperty("location", out var l) && l.ValueKind == JsonValueKind.String ? l.GetString() : null,
                            contentType = root.TryGetProperty("contentType", out var ct) && ct.ValueKind == JsonValueKind.String ? ct.GetString() : null,
                            body = root.TryGetProperty("body", out var b) ? (b.GetString() ?? "") : "",
                            error = root.TryGetProperty("error", out var er) && er.ValueKind == JsonValueKind.String ? er.GetString() : null,
                        };
                        tcs.TrySetResult(resp);
                    }
                }
                catch { }
            };

            await ReloadCloudApiPageAsync();
        }
        catch
        {
            _apiReadyTcs.TrySetResult(false);
        }
    }

    public async Task ReloadCloudApiPageAsync(string targetUrl = "https://cloud.189.cn/web/main/")
    {
        await _apiReloadLock.WaitAsync();
        try
        {
            var navDone = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            await RunOnUiAsync(() =>
            {
                var apiCore = _apiWebView.CoreWebView2;
                if (apiCore == null)
                {
                    navDone.TrySetResult(false);
                    return Task.CompletedTask;
                }
                void OnNav(object? s, CoreWebView2NavigationCompletedEventArgs e)
                {
                    apiCore.NavigationCompleted -= OnNav;
                    navDone.TrySetResult(e.IsSuccess);
                }
                apiCore.NavigationCompleted += OnNav;
                apiCore.Navigate(targetUrl);
                return Task.CompletedTask;
            });

            var winner = await Task.WhenAny(navDone.Task, Task.Delay(5000));
            // 留短暂停顿让官方页面可能发生的 SSO/Cookie 写入落地，并实时持久化到 cookies.json
            await Task.Delay(winner == navDone.Task ? 120 : 300);
            await RunOnUiAsync(async () =>
            {
                if (_apiWebView.CoreWebView2 != null)
                {
                    await _vault.MergeFromWebViewAsync(_apiWebView.CoreWebView2.CookieManager);
                }
            });
            _apiReadyTcs.TrySetResult(true);
        }
        finally
        {
            _apiReloadLock.Release();
        }
    }

    public async Task<List<StoredCookie>> ExportCookiesAsync()
    {
        await RunOnUiAsync(async () =>
        {
            var cm = _apiWebView.CoreWebView2?.CookieManager ?? _webView.CoreWebView2?.CookieManager;
            if (cm != null)
            {
                await _vault.MergeFromWebViewAsync(cm);
            }
        });
        return _vault.ExportCookies();
    }

    public async Task<int> ImportCookiesAsync(List<StoredCookie> cookies, bool clearFirst)
    {
        int imported = 0;
        await RunOnUiAsync(() =>
        {
            var cm = _apiWebView.CoreWebView2?.CookieManager ?? _webView.CoreWebView2?.CookieManager;
            imported = _vault.ImportCookies(cookies, clearFirst, cm);
            return Task.CompletedTask;
        });
        return imported;
    }

    /// <summary>
    /// 在隐藏 WebView2 内走官方 loginUrl SSO 跳转链：
    /// 若已勾选「30天内自动登录」（保有 SSON Cookie），即使重启 App 后多线出口 IP 变动，
    /// 也会由浏览器引擎自动无感跳回 cloud.189.cn/web/main/ 并签发绑定到当前新 IP 的 COOKIE_LOGIN_USER。
    /// </summary>
    public async Task<bool> SilentSsoRenewInCloudWebViewAsync()
    {
        await _apiReloadLock.WaitAsync();
        try
        {
            var settled = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            EventHandler<CoreWebView2NavigationCompletedEventArgs>? navHandler = null;
            await RunOnUiAsync(() =>
            {
                var apiCore = _apiWebView.CoreWebView2;
                if (apiCore == null)
                {
                    settled.TrySetResult(false);
                    return Task.CompletedTask;
                }
                _vault.RestoreToWebView(apiCore.CookieManager);
                navHandler = (_, _) =>
                {
                    var cur = apiCore.Source ?? "";
                    if (cur.Contains("cloud.189.cn/web/main", StringComparison.OrdinalIgnoreCase))
                    {
                        settled.TrySetResult(true);
                    }
                    else if (cur.Contains("cloud.189.cn/web/login", StringComparison.OrdinalIgnoreCase))
                    {
                        settled.TrySetResult(false);
                    }
                };
                apiCore.NavigationCompleted += navHandler;
                apiCore.Navigate("https://cloud.189.cn/api/portal/loginUrl.action?redirectURL=https%3A%2F%2Fcloud.189.cn%2Fweb%2Fmain%2F");
                return Task.CompletedTask;
            });

            var winner = await Task.WhenAny(settled.Task, Task.Delay(7500));
            bool ok = winner == settled.Task && settled.Task.Result;
            await Task.Delay(ok ? 120 : 300);
            await RunOnUiAsync(async () =>
            {
                var apiCore = _apiWebView.CoreWebView2;
                if (apiCore != null)
                {
                    if (navHandler != null) apiCore.NavigationCompleted -= navHandler;
                    await _vault.MergeFromWebViewAsync(apiCore.CookieManager);
                }
            });
            _apiReadyTcs.TrySetResult(true);
            return ok;
        }
        finally
        {
            _apiReloadLock.Release();
        }
    }

    public async Task<WebFetchResponse> FetchInCloudWebViewAsync(
        string url,
        string method,
        Dictionary<string, string>? headers,
        string? body,
        int timeoutMs = 20000)
    {
        await Task.WhenAny(_apiReadyTcs.Task, Task.Delay(8000));

        int id = Interlocked.Increment(ref _apiSeq);
        var tcs = new TaskCompletionSource<WebFetchResponse>(TaskCreationOptions.RunContinuationsAsynchronously);
        _apiPending[id] = tcs;

        var reqSpec = JsonSerializer.Serialize(new
        {
            id,
            url,
            method = string.IsNullOrWhiteSpace(method) ? "GET" : method.ToUpperInvariant(),
            headers = headers ?? new Dictionary<string, string>(),
            body,
        });

        var script = $$"""
            (function(spec){
              var opts = {
                method: spec.method,
                credentials: 'include',
                redirect: 'follow',
                headers: {}
              };
              if (spec.headers) {
                for (var k in spec.headers) {
                  var kl = k.toLowerCase();
                  if (kl === 'referer' || kl === 'user-agent' || kl === 'cookie' || kl === 'host' || kl === 'origin') continue;
                  opts.headers[k] = spec.headers[k];
                }
              }
              if (spec.body !== null && spec.body !== undefined && spec.method !== 'GET' && spec.method !== 'HEAD') {
                opts.body = spec.body;
              }
              fetch(spec.url, opts).then(function(r){
                return r.text().then(function(txt){
                  window.chrome.webview.postMessage(JSON.stringify({
                    id: spec.id,
                    status: r.status,
                    url: r.url || spec.url,
                    contentType: r.headers.get('content-type') || '',
                    body: txt
                  }));
                });
              }).catch(function(err){
                window.chrome.webview.postMessage(JSON.stringify({
                  id: spec.id,
                  status: 0,
                  url: spec.url,
                  body: '',
                  error: String(err && err.message ? err.message : err)
                }));
              });
            })({{reqSpec}});
            """;

        RunOnUi(() =>
        {
            try
            {
                if (_apiWebView.CoreWebView2 == null)
                {
                    if (_apiPending.TryRemove(id, out var p))
                        p.TrySetResult(new WebFetchResponse { status = 0, url = url, error = "API WebView2 未就绪" });
                    return;
                }
                _ = _apiWebView.CoreWebView2.ExecuteScriptAsync(script);
            }
            catch (Exception ex)
            {
                if (_apiPending.TryRemove(id, out var p))
                    p.TrySetResult(new WebFetchResponse { status = 0, url = url, error = ex.Message });
            }
        });

        var done = await Task.WhenAny(tcs.Task, Task.Delay(Math.Clamp(timeoutMs, 5000, 60000)));
        if (done != tcs.Task)
        {
            _apiPending.TryRemove(id, out _);
            return new WebFetchResponse { status = 0, url = url, error = "请求超时" };
        }
        return await tcs.Task;
    }

    public async Task<bool> ShowLoginDialogAsync(string? url, Func<Task<bool>> verifyLoggedInAsync)
    {
        bool ok = await RunOnUiAsync(() =>
        {
            if (_env == null) return Task.FromResult(false);
            using var dlg = new LoginForm(_env, _vault, verifyLoggedInAsync, url, _appIcon);
            dlg.ShowDialog(this);
            return Task.FromResult(dlg.LoginCompleted);
        });
        if (ok)
        {
            // 登录成功后刷新隐藏同源页面，确保其 HTTP/2 长连接立刻接管最新登录态
            await ReloadCloudApiPageAsync();
        }
        return ok;
    }

    public void RunOnUi(Action action)
    {
        if (IsDisposed) return;
        if (InvokeRequired)
        {
            try { BeginInvoke(action); } catch { }
        }
        else
        {
            action();
        }
    }

    public Task<T> RunOnUiAsync<T>(Func<Task<T>> func)
    {
        if (IsDisposed) return Task.FromResult(default(T)!);
        var tcs = new TaskCompletionSource<T>();
        if (InvokeRequired)
        {
            BeginInvoke(async () =>
            {
                try { tcs.SetResult(await func()); }
                catch (Exception ex) { tcs.SetException(ex); }
            });
        }
        else
        {
            _ = InvokeOnUiCurrentAsync(func, tcs);
        }
        return tcs.Task;
    }

    private static async Task InvokeOnUiCurrentAsync<T>(Func<Task<T>> func, TaskCompletionSource<T> tcs)
    {
        try { tcs.SetResult(await func()); }
        catch (Exception ex) { tcs.SetException(ex); }
    }

    public Task RunOnUiAsync(Func<Task> func)
    {
        return RunOnUiAsync<bool>(async () =>
        {
            await func();
            return true;
        });
    }
}
