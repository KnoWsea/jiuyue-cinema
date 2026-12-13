package com.jiuyue.cinema.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

/**
 * 内嵌天翼云盘官方登录页（v1.0.2）：
 * - 用户本人扫码 / 短信 / 密码登录，登录成功跳转到 /web/main 后自动返回 App；
 * - 显式处理 ColorOS / Android 15 顶部状态栏避让（WindowInsets + status_bar_height 双保险）；
 * - 竖屏手机关闭 wideViewPort（使用真实屏宽），并定位官方登录框 #udb_login / .login-pannel 居中按屏宽缩放，
 *   彻底消除桌面 1280px 布局导致的右侧白条与二维码截断。
 */
public class LoginActivity extends Activity {

    public static final String EXTRA_URL = "url";
    static final String DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    private static final String LOGIN_URL = "https://cloud.189.cn/web/login.html";

    // 竖屏手机专用：把官方登录卡片 #udb_login / .login-pannel 居中并按真实屏宽缩放，不触碰表单或验证逻辑
    private static final String PORTRAIT_CENTER_JS =
        "(function(){"
            + "if(window.__jycFixTimer)return;"
            + "function apply(){"
            + "  var vp=document.querySelector('meta[name=\"viewport\"]');"
            + "  if(!vp){vp=document.createElement('meta');vp.name='viewport';document.head.appendChild(vp);}"
            + "  vp.content='width=device-width,initial-scale=1.0,maximum-scale=2.0,user-scalable=yes';"
            + "  var iframe=document.getElementById('udb_login')||document.querySelector('.login-pannel iframe')||document.querySelector('iframe[src*=\"e.189.cn\"],iframe[src*=\"login\"]');"
            + "  var panel=document.querySelector('.login-pannel')||(iframe?iframe.parentElement:null);"
            + "  if(!panel)return false;"
            + "  var bg=document.getElementById('jyc-backdrop');"
            + "  if(!bg){bg=document.createElement('div');bg.id='jyc-backdrop';bg.style.cssText='position:fixed;inset:0;background:#FFF9F1;z-index:999990;pointer-events:none;';document.body.appendChild(bg);}"
            + "  var cur=panel.parentElement;"
            + "  while(cur&&cur!==document.documentElement){"
            + "    cur.style.setProperty('transform','none','important');"
            + "    cur.style.setProperty('filter','none','important');"
            + "    cur.style.setProperty('overflow','visible','important');"
            + "    cur.style.setProperty('z-index','auto','important');"
            + "    cur=cur.parentElement;"
            + "  }"
            + "  var vw=Math.min(window.innerWidth||360,document.documentElement.clientWidth||360);"
            + "  var cardW=400;"
            + "  var sc=Math.min(1,Math.max(0.72,(vw-16)/cardW));"
            + "  panel.style.cssText='position:fixed!important;top:24px!important;left:50%!important;right:auto!important;bottom:auto!important;width:400px!important;min-height:440px!important;height:auto!important;margin:0!important;padding:0!important;background:#ffffff!important;border-radius:20px!important;box-shadow:0 10px 28px rgba(61,38,28,0.14)!important;z-index:999999!important;overflow:hidden!important;transform-origin:top center!important;transform:translateX(-50%) scale('+sc.toFixed(3)+')!important;';"
            + "  var form=panel.querySelector('.login-form');"
            + "  if(form){form.style.cssText='width:400px!important;min-height:440px!important;height:auto!important;margin:0!important;background:#fff!important;border:0!important;overflow:visible!important;';}"
            + "  if(iframe){iframe.style.cssText='width:400px!important;height:440px!important;border:0!important;display:block!important;';}"
            + "  document.documentElement.style.setProperty('background','#FFF9F1','important');"
            + "  document.body.style.setProperty('background','#FFF9F1','important');"
            + "  document.body.style.setProperty('overflow','hidden','important');"
            + "  window.scrollTo(0,0);"
            + "  return true;"
            + "}"
            + "apply();"
            + "var n=0;"
            + "window.__jycFixTimer=setInterval(function(){n++;apply();if(n>30){clearInterval(window.__jycFixTimer);window.__jycFixTimer=0;}},350);"
            + "})();";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private WebView webView;
    private boolean finished = false;
    private boolean isPortrait = true;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        DisplayMetrics dm = getResources().getDisplayMetrics();
        isPortrait = dm.widthPixels < dm.heightPixels;

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.parseColor("#FFF3E4"));
        WindowInsetsControllerCompat insetsCtrl = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (insetsCtrl != null) {
            insetsCtrl.setAppearanceLightStatusBars(true);
        }

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#FFF9F1"));

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        final int padH = dp(12);
        final int padV = dp(10);
        final int fallbackTop = getFallbackStatusBarHeight();
        bar.setPadding(padH, padV + fallbackTop, padH, padV);
        bar.setBackgroundColor(Color.parseColor("#FFF3E4"));

        ViewCompat.setOnApplyWindowInsetsListener(root, (v, windowInsets) -> {
            Insets sys = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            int top = sys.top > 0 ? sys.top : fallbackTop;
            bar.setPadding(padH, padV + top, padH, padV);
            v.setPadding(0, 0, 0, sys.bottom);
            return windowInsets;
        });

        TextView title = new TextView(this);
        title.setText("登录天翼云盘 · 切出再切回不丢失");
        title.setTextColor(Color.parseColor("#3D261C"));
        title.setTextSize(15);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        bar.addView(title, tlp);

        Button reloadBtn = new Button(this);
        reloadBtn.setText("刷新");
        reloadBtn.setAllCaps(false);
        reloadBtn.setTextColor(Color.parseColor("#3D261C"));
        reloadBtn.setOnClickListener(v -> {
            if (webView != null) webView.reload();
        });
        bar.addView(reloadBtn);

        Button close = new Button(this);
        close.setText("关闭");
        close.setAllCaps(false);
        close.setTextColor(Color.parseColor("#3D261C"));
        close.setOnClickListener(v -> done(false));
        bar.addView(close);

        root.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#FFF9F1"));
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        // 竖屏手机禁用 wideViewPort（避免 980px 虚拟视口把页面挤偏），横屏/投影仪保留宽视口
        s.setUseWideViewPort(!isPortrait);
        s.setLoadWithOverviewMode(!isPortrait);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setUserAgentString(DESKTOP_UA);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, true);

        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return checkLoggedIn(request.getUrl().toString());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (checkLoggedIn(url)) return;
                if (isPortrait && url != null && url.contains("cloud.189.cn/web/login")) {
                    injectPortraitFix(view);
                    handler.postDelayed(() -> injectPortraitFix(webView), 500);
                }
            }
        });
        root.addView(webView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        setContentView(root);
        ViewCompat.requestApplyInsets(root);

        String url = getIntent().getStringExtra(EXTRA_URL);
        webView.loadUrl(url != null && !url.isEmpty() ? url : LOGIN_URL);
        webView.requestFocus();
    }

    private int getFallbackStatusBarHeight() {
        int resId = getResources().getIdentifier("status_bar_height", "dimen", "android");
        return resId > 0 ? getResources().getDimensionPixelSize(resId) : dp(28);
    }

    private void injectPortraitFix(WebView view) {
        if (finished || view == null) return;
        try {
            view.evaluateJavascript(PORTRAIT_CENTER_JS, null);
        } catch (Exception ignored) {}
    }

    private boolean checkLoggedIn(String url) {
        if (url != null && url.startsWith("https://cloud.189.cn/web/main")) {
            done(true);
            return true;
        }
        return false;
    }

    private void done(boolean ok) {
        if (finished) return;
        finished = true;
        handler.removeCallbacksAndMessages(null);
        CookieManager.getInstance().flush();
        setResult(ok ? RESULT_OK : RESULT_CANCELED);
        finish();
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && webView != null && webView.canGoBack()) {
            webView.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            done(false);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
            CookieManager.getInstance().flush();
            String currentUrl = webView.getUrl();
            if (currentUrl != null && currentUrl.startsWith("https://cloud.189.cn/web/main")) {
                done(true);
            }
        }
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
