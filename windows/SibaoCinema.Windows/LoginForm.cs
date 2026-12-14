using System.Drawing;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace SibaoCinema.Windows;

/// <summary>
/// 内嵌天翼云盘官方登录弹窗（共享同一 CoreWebView2Environment，登录完成后自动提取全部 Cookie 并关闭）。
/// </summary>
public sealed class LoginForm : Form
{
    private const string DefaultLoginUrl = "https://cloud.189.cn/web/login.html";

    // 把天翼云盘官方登录卡片精准居中，方便勾选「30天内自动登录」与扫码/密码登录
    private const string LoginCenterJs = """
        (function(){
          if(window.__jycWinFixTimer) return;
          function apply(){
            var iframe=document.getElementById('udb_login')||document.querySelector('.login-pannel iframe')||document.querySelector('iframe[src*="e.189.cn"],iframe[src*="login"]');
            var panel=document.querySelector('.login-pannel')||(iframe?iframe.parentElement:null);
            if(!panel) return false;
            var bg=document.getElementById('jyc-backdrop');
            if(!bg){
              bg=document.createElement('div');
              bg.id='jyc-backdrop';
              bg.style.cssText='position:fixed;inset:0;background:#101A26;z-index:999990;pointer-events:none;';
              document.body.appendChild(bg);
            }
            var cur=panel.parentElement;
            while(cur&&cur!==document.documentElement){
              cur.style.setProperty('transform','none','important');
              cur.style.setProperty('filter','none','important');
              cur.style.setProperty('overflow','visible','important');
              cur.style.setProperty('z-index','auto','important');
              cur=cur.parentElement;
            }
            panel.style.cssText='position:fixed!important;top:50%!important;left:50%!important;right:auto!important;bottom:auto!important;width:410px!important;min-height:460px!important;height:auto!important;margin:0!important;padding:0!important;background:#ffffff!important;border-radius:18px!important;box-shadow:0 16px 40px rgba(0,0,0,0.45)!important;z-index:999999!important;overflow:hidden!important;transform:translate(-50%,-50%)!important;';
            var form=panel.querySelector('.login-form');
            if(form){form.style.cssText='width:410px!important;min-height:460px!important;height:auto!important;margin:0!important;background:#fff!important;border:0!important;overflow:visible!important;';}
            if(iframe){iframe.style.cssText='width:410px!important;height:460px!important;border:0!important;display:block!important;';}
            document.documentElement.style.setProperty('background','#101A26','important');
            document.body.style.setProperty('background','#101A26','important');
            document.body.style.setProperty('overflow','hidden','important');
            return true;
          }
          apply();
          var n=0;
          window.__jycWinFixTimer=setInterval(function(){
            n++; apply();
            if(n>35){ clearInterval(window.__jycWinFixTimer); window.__jycWinFixTimer=0; }
          },300);
        })();
        """;

    private readonly CoreWebView2Environment _env;
    private readonly CookieVault _vault;
    private readonly Func<Task<bool>> _verifyLoggedInAsync;
    private readonly string _startUrl;
    private readonly WebView2 _webView = new();
    private readonly System.Windows.Forms.Timer _pollTimer = new();
    private bool _checking;
    private bool _finishing;
    private bool _completed;
    private bool _closing;

    public bool LoginCompleted => _completed;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    public LoginForm(
        CoreWebView2Environment env,
        CookieVault vault,
        Func<Task<bool>> verifyLoggedInAsync,
        string? url,
        Icon? appIcon)
    {
        _env = env;
        _vault = vault;
        _verifyLoggedInAsync = verifyLoggedInAsync;
        _startUrl = string.IsNullOrWhiteSpace(url) ? DefaultLoginUrl : url!;

        Text = "登录天翼云盘 · 四宝影院";
        Size = new Size(520, 620);
        MinimumSize = new Size(460, 560);
        StartPosition = FormStartPosition.CenterParent;
        BackColor = Color.FromArgb(16, 26, 38);
        ForeColor = Color.White;
        if (appIcon != null) Icon = appIcon;

        var topBar = new Panel
        {
            Dock = DockStyle.Top,
            Height = 46,
            BackColor = Color.FromArgb(22, 35, 51),
            Padding = new Padding(14, 8, 12, 8),
        };

        var hintLabel = new Label
        {
            Text = "建议勾选「30天内自动登录」再扫码或密码登录，成功后自动返回",
            ForeColor = Color.FromArgb(226, 232, 240),
            Font = new Font("Microsoft YaHei UI", 9.2f, FontStyle.Bold),
            AutoSize = false,
            Dock = DockStyle.Fill,
            TextAlign = ContentAlignment.MiddleLeft,
        };

        var refreshBtn = new Button
        {
            Text = "刷新",
            Dock = DockStyle.Right,
            Width = 64,
            FlatStyle = FlatStyle.Flat,
            BackColor = Color.FromArgb(40, 58, 80),
            ForeColor = Color.White,
            Font = new Font("Microsoft YaHei UI", 8.8f, FontStyle.Bold),
            Cursor = Cursors.Hand,
        };
        refreshBtn.FlatAppearance.BorderSize = 0;
        refreshBtn.Click += (_, _) => _webView.CoreWebView2?.Reload();

        topBar.Controls.Add(hintLabel);
        topBar.Controls.Add(refreshBtn);

        _webView.Dock = DockStyle.Fill;
        _webView.DefaultBackgroundColor = Color.FromArgb(16, 26, 38);

        Controls.Add(_webView);
        Controls.Add(topBar);

        _pollTimer.Interval = 1400;
        _pollTimer.Tick += async (_, _) =>
        {
            try { await CheckLoginStateAsync(); } catch { }
        };

        Shown += async (_, _) =>
        {
            try { await InitWebViewAsync(); } catch (Exception ex) { Program.LogCrash("LoginShown", ex); }
        };
        FormClosing += (_, _) =>
        {
            _closing = true;
            _pollTimer.Stop();
        };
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

    private async Task InitWebViewAsync()
    {
        try
        {
            await _webView.EnsureCoreWebView2Async(_env);
            if (_closing || IsDisposed) return;
            var core = _webView.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.UserAgent = Cloud189Bridge.DesktopUserAgent;

            core.NavigationCompleted += async (_, _) =>
            {
                if (_closing || _completed || IsDisposed) return;
                try
                {
                    var cur = core.Source ?? "";
                    if (cur.Contains("cloud.189.cn/web/login", StringComparison.OrdinalIgnoreCase))
                    {
                        await core.ExecuteScriptAsync(LoginCenterJs);
                    }
                    else if (cur.Contains("cloud.189.cn/web/main", StringComparison.OrdinalIgnoreCase))
                    {
                        await FinishIfLoggedInAsync();
                    }
                }
                catch { }
            };

            core.SourceChanged += async (_, _) =>
            {
                if (_closing || _completed || IsDisposed) return;
                try
                {
                    var cur = core.Source ?? "";
                    if (cur.Contains("cloud.189.cn/web/main", StringComparison.OrdinalIgnoreCase))
                    {
                        await FinishIfLoggedInAsync();
                    }
                }
                catch { }
            };

            core.Navigate(_startUrl);
            _pollTimer.Start();
        }
        catch (Exception ex)
        {
            Program.LogCrash("LoginInit", ex);
            if (!_closing && !IsDisposed)
            {
                MessageBox.Show(this, "无法打开天翼云盘登录页：" + ex.Message, "登录失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                DialogResult = DialogResult.Cancel;
                Close();
            }
        }
    }

    private async Task CheckLoginStateAsync()
    {
        if (_checking || _finishing || _completed || _closing || IsDisposed || _webView.CoreWebView2 == null) return;
        _checking = true;
        try
        {
            var cur = _webView.CoreWebView2.Source ?? "";
            var cookies = await _webView.CoreWebView2.CookieManager.GetCookiesAsync("https://cloud.189.cn/");
            if (_closing || _completed || IsDisposed) return;
            bool hasAuthCookie = cookies.Any(c =>
                (c.Name.Equals("COOKIE_LOGIN_USER", StringComparison.OrdinalIgnoreCase) ||
                 c.Name.Equals("SESSION", StringComparison.OrdinalIgnoreCase)) &&
                !string.IsNullOrWhiteSpace(c.Value));

            if (hasAuthCookie || cur.Contains("cloud.189.cn/web/main", StringComparison.OrdinalIgnoreCase))
            {
                await FinishIfLoggedInAsync();
            }
        }
        catch
        {
            // ignore transient poll error
        }
        finally
        {
            _checking = false;
        }
    }

    private async Task FinishIfLoggedInAsync()
    {
        if (_finishing || _completed || _closing || IsDisposed || _webView.CoreWebView2 == null) return;
        _finishing = true;
        try
        {
            await _vault.MergeFromWebViewAsync(_webView.CoreWebView2.CookieManager);
            if (_closing || _completed || IsDisposed) return;
            bool ok = await _verifyLoggedInAsync();
            if (ok && !_completed && !_closing && !IsDisposed)
            {
                _completed = true;
                _closing = true;
                _pollTimer.Stop();
                DialogResult = DialogResult.OK;
                Close();
            }
        }
        catch (Exception ex)
        {
            Program.LogCrash("LoginFinish", ex);
        }
        finally
        {
            _finishing = false;
        }
    }
}
