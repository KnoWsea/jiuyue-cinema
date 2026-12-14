using System.Drawing;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace SibaoCinema.Windows;

public sealed class MainForm : Form
{
    private readonly WebView2 _webView = new();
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

    public CoreWebView2? CoreWebView => _webView.CoreWebView2;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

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

        _webView.Dock = DockStyle.Fill;
        _webView.DefaultBackgroundColor = Color.FromArgb(16, 26, 38);
        Controls.Add(_webView);

        Shown += async (_, _) => await InitializeAsync();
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

            core.Navigate("https://app.sibaocinema.local/index.html");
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

    public Task<bool> ShowLoginDialogAsync(string? url, Func<Task<bool>> verifyLoggedInAsync)
    {
        return RunOnUiAsync(() =>
        {
            if (_env == null) return Task.FromResult(false);
            using var dlg = new LoginForm(_env, _vault, verifyLoggedInAsync, url, _appIcon);
            dlg.ShowDialog(this);
            return Task.FromResult(dlg.LoginCompleted);
        });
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
