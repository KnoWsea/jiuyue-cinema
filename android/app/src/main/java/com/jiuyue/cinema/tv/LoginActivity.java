package com.jiuyue.cinema.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.UiModeManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Typeface;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

/**
 * 内嵌天翼云盘官方登录页：
 * - 手机竖屏：禁用 wideViewPort + 居中缩放 #udb_login 登录框，避让顶部状态栏，切出再切回不丢失；
 * - 投影仪 / TV 版：内置遥控器虚拟鼠标指针，方向键移动、确认键直接点击跨域 iframe 内的「30天内自动登录」复选框、扫码/密码切换与刷新二维码。
 */
public class LoginActivity extends Activity {

    public static final String EXTRA_URL = "url";
    static final String DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    private static final String LOGIN_URL = "https://cloud.189.cn/web/login.html";

    // 通用居中放大脚本（手机竖屏 + 投影仪横屏均生效）：
    // 把官方登录卡片 #udb_login / .login-pannel 精准居中并按屏宽自适应缩放，彻底消除右侧二维码截断与留白
    private static final String LOGIN_CENTER_JS =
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
            + "  if(!bg){bg=document.createElement('div');bg.id='jyc-backdrop';bg.style.cssText='position:fixed;top:0;right:0;bottom:0;left:0;background:#FFF9F1;z-index:999990;pointer-events:none;';document.body.appendChild(bg);}"
            + "  var cur=panel.parentElement;"
            + "  while(cur&&cur!==document.documentElement){"
            + "    cur.style.setProperty('transform','none','important');"
            + "    cur.style.setProperty('filter','none','important');"
            + "    cur.style.setProperty('overflow','visible','important');"
            + "    cur.style.setProperty('z-index','auto','important');"
            + "    cur=cur.parentElement;"
            + "  }"
            + "  var vw=Math.min(window.innerWidth||360,document.documentElement.clientWidth||360);"
            + "  var vh=Math.min(window.innerHeight||500,document.documentElement.clientHeight||500);"
            + "  var cardW=400,cardH=440;"
            + "  var isLand=vw>vh;"
            + "  var sc=isLand?Math.min(1.18,Math.max(0.72,Math.min((vw-48)/cardW,(vh-28)/cardH))):Math.min(1,Math.max(0.72,(vw-16)/cardW));"
            + "  var topPx=isLand?Math.max(8,Math.round((vh-cardH*sc)/2)):24;"
            + "  panel.style.cssText='position:fixed!important;top:'+topPx+'px!important;left:50%!important;right:auto!important;bottom:auto!important;width:400px!important;min-height:440px!important;height:auto!important;margin:0!important;padding:0!important;background:#ffffff!important;border-radius:20px!important;box-shadow:0 12px 32px rgba(61,38,28,0.16)!important;z-index:999999!important;overflow:hidden!important;transform-origin:top center!important;transform:translateX(-50%) scale('+sc.toFixed(3)+')!important;';"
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
    private CursorOverlayView cursorView;
    private boolean finished = false;
    private boolean isPortrait = true;
    private boolean virtualMouseEnabled = false;
    private float cursorX = -1f;
    private float cursorY = -1f;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        DisplayMetrics dm = getResources().getDisplayMetrics();
        isPortrait = dm.widthPixels < dm.heightPixels;
        virtualMouseEnabled = detectTvOrNoTouch();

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
        final int padV = dp(8);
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
        title.setText(
            virtualMouseEnabled
                ? "遥控鼠标已开启：方向键移动指针 · 确认键点击「30天内自动登录」再扫码 · 菜单键刷新 · 返回键退出"
                : "登录天翼云盘 · 切出再切回不丢失"
        );
        title.setTextColor(Color.parseColor("#3D261C"));
        title.setTextSize(virtualMouseEnabled ? 13 : 15);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        bar.addView(title, tlp);

        if (!virtualMouseEnabled) {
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
        }

        root.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        FrameLayout webContainer = new FrameLayout(this);
        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#FFF9F1"));
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        // 统一关闭 wideViewPort，直接按真实视口居中渲染登录卡片，彻底避免 1280px 桌面版把右侧二维码挤出屏幕
        s.setUseWideViewPort(false);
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
                    injectCenterFix(view);
                    handler.postDelayed(() -> injectCenterFix(webView), 500);
                    handler.postDelayed(() -> injectCenterFix(webView), 1200);
                }
            }
        });
        webContainer.addView(webView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        if (virtualMouseEnabled) {
            cursorView = new CursorOverlayView(this);
            webContainer.addView(cursorView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            webContainer.post(() -> {
                int w = webContainer.getWidth();
                int h = webContainer.getHeight();
                if (w > 0 && h > 0) {
                    // 登录卡片已居中展示，默认初始位置停在居中卡片左下方的「30天内自动登录」附近
                    cursorX = w * 0.44f;
                    cursorY = h * 0.76f;
                    cursorView.setCursorPos(cursorX, cursorY);
                }
            });
        }

        root.addView(webContainer, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        setContentView(root);
        ViewCompat.requestApplyInsets(root);

        String url = getIntent().getStringExtra(EXTRA_URL);
        webView.loadUrl(url != null && !url.isEmpty() ? url : LOGIN_URL);
        webView.requestFocus();
    }

    private boolean detectTvOrNoTouch() {
        try {
            if (getPackageName() != null && getPackageName().endsWith(".tvbox")) return true;
        } catch (Exception ignored) {}
        try {
            UiModeManager ui = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
            if (ui != null && ui.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) return true;
        } catch (Exception ignored) {}
        PackageManager pm = getPackageManager();
        if (pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)) return true;
        return !pm.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (virtualMouseEnabled && webView != null && cursorView != null) {
            int code = event.getKeyCode();
            if (code == KeyEvent.KEYCODE_DPAD_UP
                || code == KeyEvent.KEYCODE_DPAD_DOWN
                || code == KeyEvent.KEYCODE_DPAD_LEFT
                || code == KeyEvent.KEYCODE_DPAD_RIGHT) {
                if (event.getAction() == KeyEvent.ACTION_DOWN) {
                    int repeat = event.getRepeatCount();
                    // 短按 16dp 精准对准小复选框，长按平滑加速至 36dp 快速移动
                    float stepPx = dp(repeat < 2 ? 16 : (repeat < 6 ? 26 : 36));
                    moveVirtualCursor(code, stepPx);
                }
                return true;
            }
            if (code == KeyEvent.KEYCODE_DPAD_CENTER || code == KeyEvent.KEYCODE_ENTER) {
                if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                    simulateTapAtCursor();
                }
                return true;
            }
            if (code == KeyEvent.KEYCODE_MENU) {
                if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                    webView.reload();
                }
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    private void moveVirtualCursor(int keyCode, float stepPx) {
        int w = webView.getWidth();
        int h = webView.getHeight();
        if (w <= 0 || h <= 0) return;
        if (cursorX < 0 || cursorY < 0) {
            cursorX = w * 0.66f;
            cursorY = h * 0.62f;
        }
        float margin = dp(4);
        if (keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
            if (cursorX <= margin + dp(12)) {
                webView.scrollBy(-dp(48), 0);
            }
            cursorX = Math.max(margin, cursorX - stepPx);
        } else if (keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
            if (cursorX >= w - margin - dp(12)) {
                webView.scrollBy(dp(48), 0);
            }
            cursorX = Math.min(w - margin, cursorX + stepPx);
        } else if (keyCode == KeyEvent.KEYCODE_DPAD_UP) {
            if (cursorY <= margin + dp(12)) {
                webView.scrollBy(0, -dp(48));
            }
            cursorY = Math.max(margin, cursorY - stepPx);
        } else if (keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
            if (cursorY >= h - margin - dp(12)) {
                webView.scrollBy(0, dp(48));
            }
            cursorY = Math.min(h - margin, cursorY + stepPx);
        }
        cursorView.setCursorPos(cursorX, cursorY);
    }

    private void simulateTapAtCursor() {
        if (webView == null || cursorX < 0 || cursorY < 0) return;
        cursorView.triggerClickPulse();
        long downTime = SystemClock.uptimeMillis();
        MotionEvent down = MotionEvent.obtain(downTime, downTime, MotionEvent.ACTION_DOWN, cursorX, cursorY, 0);
        webView.dispatchTouchEvent(down);
        down.recycle();
        handler.postDelayed(() -> {
            if (webView == null || finished) return;
            long upTime = SystemClock.uptimeMillis();
            MotionEvent up = MotionEvent.obtain(downTime, upTime, MotionEvent.ACTION_UP, cursorX, cursorY, 0);
            webView.dispatchTouchEvent(up);
            up.recycle();
        }, 45);
    }

    private int getFallbackStatusBarHeight() {
        int resId = getResources().getIdentifier("status_bar_height", "dimen", "android");
        return resId > 0 ? getResources().getDimensionPixelSize(resId) : dp(28);
    }

    private void injectCenterFix(WebView view) {
        if (finished || view == null) return;
        try {
            view.evaluateJavascript(LOGIN_CENTER_JS, null);
        } catch (Exception ignored) {}
    }

    private volatile boolean verifyingLogin = false;

    private boolean checkLoggedIn(String url) {
        if (url == null || !url.startsWith("https://cloud.189.cn/web/main")) {
            return false;
        }
        if (finished || verifyingLogin) return true;
        verifyingLogin = true;
        CookieManager.getInstance().flush();
        new Thread(() -> {
            boolean valid = verifySessionValid();
            handler.post(() -> {
                verifyingLogin = false;
                if (finished) return;
                if (valid) {
                    done(true);
                } else {
                    // 残留失效 Cookie 触发的假跳转：清空 Cookie 并留在官方登录页，绝不秒关死循环
                    Cloud189Plugin.clearPersistedCookies(getApplicationContext());
                    CookieManager cm = CookieManager.getInstance();
                    cm.removeAllCookies(removed -> {
                        cm.flush();
                        if (!finished && webView != null) {
                            webView.loadUrl(LOGIN_URL);
                        }
                    });
                }
            });
        }).start();
        return true;
    }

    private boolean verifySessionValid() {
        java.net.HttpURLConnection conn = null;
        try {
            String api = "https://cloud.189.cn/api/open/user/getUserInfoForPortal.action?noCache=" + System.currentTimeMillis();
            conn = (java.net.HttpURLConnection) new java.net.URL(api).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setRequestProperty("User-Agent", DESKTOP_UA);
            conn.setRequestProperty("Accept", "application/json;charset=UTF-8");
            conn.setRequestProperty("Referer", "https://cloud.189.cn/web/main/");
            String cookie = CookieManager.getInstance().getCookie(api);
            if (cookie != null && !cookie.isEmpty()) {
                conn.setRequestProperty("Cookie", cookie);
            }
            int code = conn.getResponseCode();
            if (code != 200) return false;
            java.io.InputStream in = conn.getInputStream();
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) != -1) bos.write(buf, 0, n);
            in.close();
            String body = bos.toString("UTF-8").trim();
            if (body.isEmpty() || body.startsWith("<")) return false;
            return body.contains("\"res_code\":0") || body.contains("\"res_code\": 0") || body.contains("\"loginName\"");
        } catch (Exception ignored) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void done(boolean ok) {
        if (finished) return;
        finished = true;
        handler.removeCallbacksAndMessages(null);
        CookieManager.getInstance().flush();
        if (ok) {
            Cloud189Plugin.persistCookies(getApplicationContext());
        }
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

    /** 醒目的高对比度红色箭头鼠标指针 + 点击波纹提示 */
    private final class CursorOverlayView extends View {
        private final Paint fillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint strokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pulsePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path arrowPath = new Path();
        private float cx = -100f;
        private float cy = -100f;
        private boolean pulsing = false;

        CursorOverlayView(Context ctx) {
            super(ctx);
            setClickable(false);
            setFocusable(false);
            fillPaint.setStyle(Paint.Style.FILL);
            fillPaint.setColor(Color.parseColor("#D9534F"));
            strokePaint.setStyle(Paint.Style.STROKE);
            strokePaint.setStrokeWidth(dp(2));
            strokePaint.setColor(Color.WHITE);
            strokePaint.setStrokeJoin(Paint.Join.ROUND);
            pulsePaint.setStyle(Paint.Style.STROKE);
            pulsePaint.setStrokeWidth(dp(3));
            pulsePaint.setColor(Color.parseColor("#FFD666"));
        }

        void setCursorPos(float x, float y) {
            this.cx = x;
            this.cy = y;
            invalidate();
        }

        void triggerClickPulse() {
            pulsing = true;
            invalidate();
            handler.postDelayed(() -> {
                pulsing = false;
                invalidate();
            }, 220);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            if (cx < 0 || cy < 0) return;
            float s = dp(1);
            if (pulsing) {
                canvas.drawCircle(cx, cy, 16f * s, pulsePaint);
            }
            // 针尖精准落在 (cx, cy)
            arrowPath.reset();
            arrowPath.moveTo(cx, cy);
            arrowPath.lineTo(cx, cy + 28f * s);
            arrowPath.lineTo(cx + 8f * s, cy + 21f * s);
            arrowPath.lineTo(cx + 15f * s, cy + 31f * s);
            arrowPath.lineTo(cx + 20f * s, cy + 28f * s);
            arrowPath.lineTo(cx + 13f * s, cy + 18f * s);
            arrowPath.lineTo(cx + 23f * s, cy + 17f * s);
            arrowPath.close();

            canvas.drawPath(arrowPath, fillPaint);
            canvas.drawPath(arrowPath, strokePaint);
        }
    }
}
