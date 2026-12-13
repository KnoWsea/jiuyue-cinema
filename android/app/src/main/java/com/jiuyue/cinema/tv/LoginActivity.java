package com.jiuyue.cinema.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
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
 * 内嵌天翼云盘官方登录页：用户本人扫码 / 短信 / 密码登录（验证码、设备锁均由用户处理），
 * 登录成功跳转到 /web/main 后自动返回 App。登录 cookie 留在进程共享的 CookieManager 中，
 * 供 Cloud189Plugin 的原生请求复用；App 不接触、不保存任何账号密码。
 *
 * v1.0.1 修复：
 * 1. 适配 Android 15 边到边状态栏避让，顶栏不再与系统时间/电量重叠；
 * 2. 竖屏手机自动注入响应式布局样式，隐藏左侧桌面大插画并居中登录卡片，消除右侧白条与二维码截断。
 */
public class LoginActivity extends Activity {

    public static final String EXTRA_URL = "url";
    static final String DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    private static final String LOGIN_URL = "https://cloud.189.cn/web/login.html";

    // 仅调整登录页容器排版（隐藏左侧大插画、解除 overflow:hidden、居中并按屏宽自适应缩放登录卡片），不触碰任何表单/验证逻辑
    private static final String RESPONSIVE_FIX_JS =
        "(function(){"
            + "var vp=document.querySelector('meta[name=\"viewport\"]');"
            + "if(!vp){vp=document.createElement('meta');vp.name='viewport';document.head.appendChild(vp);}"
            + "vp.content='width=device-width,initial-scale=1.0,maximum-scale=2.0,user-scalable=yes';"
            + "var css="
            + "'html,body{width:100%!important;min-width:0!important;max-width:100vw!important;overflow-x:auto!important;background:#FFF9F1!important;}'"
            + "+'@media (max-width:900px){'"
            + "+'.index-header,.robot-bg,.behind-content,.footer,.announcement-container,.ad-box,.swiper-slide1-ad,.swiper-pagination,.follow-official-account{display:none!important;}'"
            + "+'#micro,.p-main,.ad-container,.lg-bg,.cloud-default-bg,.login-container,.main-contain{width:100%!important;min-width:0!important;max-width:100vw!important;height:auto!important;min-height:100vh!important;position:relative!important;overflow:visible!important;background:#FFF9F1!important;padding:0!important;margin:0!important;display:flex!important;flex-direction:column!important;align-items:center!important;justify-content:flex-start!important;}'"
            + "+'.login-pannel{position:relative!important;left:auto!important;right:auto!important;top:auto!important;bottom:auto!important;float:none!important;margin:16px auto!important;width:400px!important;height:auto!important;box-sizing:border-box!important;border-radius:18px!important;box-shadow:0 8px 24px rgba(61,38,28,0.10)!important;background:#fff!important;overflow:visible!important;transform-origin:top center!important;}'"
            + "+'.login-pannel .login-form,.login-form{width:400px!important;min-height:440px!important;height:auto!important;margin:0 auto!important;background:#fff!important;border:none!important;overflow:visible!important;}'"
            + "+'.login-pannel iframe,.login-form iframe,iframe{width:400px!important;min-height:440px!important;border:0!important;display:block!important;margin:0 auto!important;}'"
            + "+'}';"
            + "var st=document.getElementById('jyc-login-fix');"
            + "if(!st){st=document.createElement('style');st.id='jyc-login-fix';document.head.appendChild(st);}"
            + "st.textContent=css;"
            + "var p=document.querySelector('.login-pannel');"
            + "if(p&&window.innerWidth<=900){var sc=Math.min(1,(window.innerWidth-16)/400);p.style.transform='scale('+sc.toFixed(3)+')';}"
            + "window.scrollTo(0,0);"
            + "})();";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private WebView webView;
    private boolean finished = false;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), true);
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
        final int padH = dp(14);
        final int padV = dp(10);
        bar.setPadding(padH, padV, padH, padV);
        bar.setBackgroundColor(Color.parseColor("#FFF3E4"));

        // Android 15 (targetSdk 35) 强制边到边时自动补齐顶部状态栏安全区
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, windowInsets) -> {
            Insets sys = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            bar.setPadding(padH, padV + sys.top, padH, padV);
            v.setPadding(0, 0, 0, sys.bottom);
            return windowInsets;
        });

        TextView title = new TextView(this);
        title.setText("登录天翼云盘 · 成功后自动返回");
        title.setTextColor(Color.parseColor("#3D261C"));
        title.setTextSize(15);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        bar.addView(title, tlp);

        Button close = new Button(this);
        close.setText("关闭");
        close.setAllCaps(false);
        close.setTextColor(Color.parseColor("#3D261C"));
        close.setOnClickListener(v -> done(false));
        bar.addView(close);

        root.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        webView = new WebView(this);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(false);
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
                if (url != null && url.contains("cloud.189.cn/web/login")) {
                    injectResponsiveFix(view);
                    // Vue 异步挂载后再补注两次，确保样式生效
                    handler.postDelayed(() -> injectResponsiveFix(webView), 600);
                    handler.postDelayed(() -> injectResponsiveFix(webView), 1800);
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

    private void injectResponsiveFix(WebView view) {
        if (finished || view == null) return;
        try {
            view.evaluateJavascript(RESPONSIVE_FIX_JS, null);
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
