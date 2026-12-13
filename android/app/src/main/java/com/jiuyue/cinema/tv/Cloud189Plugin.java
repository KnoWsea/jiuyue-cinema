package com.jiuyue.cinema.tv;

import android.app.Activity;
import android.app.UiModeManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.os.Build;
import android.util.DisplayMetrics;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import androidx.activity.result.ActivityResult;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 天翼云盘网页版接口桥：
 * - openLogin：打开内嵌官方登录页（用户本人完成登录与验证）
 * - request：带上 CookieManager 中的登录 cookie 发起原生请求（不受 WebView 跨域限制）
 * - resolveRedirect：把一次性的播放地址解析为可反复拖动的 CDN 地址（只消耗一次跳转）
 * - logout / getEnv / setImmersive / setOrientation / setKeepScreenOn
 */
@CapacitorPlugin(name = "Cloud189")
public class Cloud189Plugin extends Plugin {

    private static final ExecutorService IO = Executors.newFixedThreadPool(4);
    static final String COOKIE_PREFS = "jyc_cloud_cookie_vault";
    private static final String KEY_CLOUD_COOKIE = "cloud_189_cookie";
    private static final String KEY_API_COOKIE = "api_189_cookie";
    private static final String KEY_SSO_COOKIE = "sso_e189_cookie";

    @Override
    public void load() {
        super.load();
        restorePersistedCookies(getContext());
    }

    /**
     * 解决 Android CookieManager 在杀进程/退出 App 后自动清空无 Max-Age 的 Session Cookie（COOKIE_LOGIN_USER / SESSION）问题：
     * 登录成功与每次接口回写时，把有效 Cookie 持久化到私有 SharedPreferences，并在冷启动时带 Max-Age=30天 恢复回 CookieManager。
     */
    static void persistCookies(Context ctx) {
        if (ctx == null) return;
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.flush();
            SharedPreferences sp = ctx.getSharedPreferences(COOKIE_PREFS, Context.MODE_PRIVATE);
            SharedPreferences.Editor ed = sp.edit();
            String cCloud = cm.getCookie("https://cloud.189.cn/");
            if (cCloud != null && !cCloud.trim().isEmpty()) {
                ed.putString(KEY_CLOUD_COOKIE, cCloud);
            }
            String cApi = cm.getCookie("https://api.cloud.189.cn/");
            if (cApi != null && !cApi.trim().isEmpty()) {
                ed.putString(KEY_API_COOKIE, cApi);
            }
            String cSso = cm.getCookie("https://open.e.189.cn/");
            if (cSso != null && !cSso.trim().isEmpty()) {
                ed.putString(KEY_SSO_COOKIE, cSso);
            }
            ed.apply();
        } catch (Exception ignored) {}
    }

    static void restorePersistedCookies(Context ctx) {
        if (ctx == null) return;
        try {
            SharedPreferences sp = ctx.getSharedPreferences(COOKIE_PREFS, Context.MODE_PRIVATE);
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            restoreOneOrigin(cm, "https://cloud.189.cn/", sp.getString(KEY_CLOUD_COOKIE, null));
            restoreOneOrigin(cm, "https://api.cloud.189.cn/", sp.getString(KEY_API_COOKIE, null));
            restoreOneOrigin(cm, "https://open.e.189.cn/", sp.getString(KEY_SSO_COOKIE, null));
            cm.flush();
        } catch (Exception ignored) {}
    }

    private static void restoreOneOrigin(CookieManager cm, String origin, String saved) {
        if (saved == null || saved.trim().isEmpty()) return;
        String current = cm.getCookie(origin);
        String[] parts = saved.split(";");
        for (String p : parts) {
            String kv = p.trim();
            int eq = kv.indexOf('=');
            if (eq <= 0) continue;
            String name = kv.substring(0, eq).trim();
            // 仅补回当前 CookieManager 缺失的 Cookie（不覆盖已有的更新 Cookie）
            if (current == null || !current.contains(name + "=")) {
                cm.setCookie(origin, kv + "; Path=/; Max-Age=2592000; Secure");
            }
        }
    }

    static void clearPersistedCookies(Context ctx) {
        if (ctx == null) return;
        try {
            ctx.getSharedPreferences(COOKIE_PREFS, Context.MODE_PRIVATE).edit().clear().apply();
        } catch (Exception ignored) {}
    }

    @PluginMethod
    public void openLogin(PluginCall call) {
        Intent intent = new Intent(getContext(), LoginActivity.class);
        String url = call.getString("url");
        if (url != null) intent.putExtra(LoginActivity.EXTRA_URL, url);
        startActivityForResult(call, intent, "onLoginResult");
    }

    @ActivityCallback
    private void onLoginResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        boolean ok = result.getResultCode() == Activity.RESULT_OK;
        if (ok) {
            persistCookies(getContext());
        }
        JSObject res = new JSObject();
        res.put("completed", ok);
        call.resolve(res);
    }

    @PluginMethod
    public void request(PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("缺少 url");
            return;
        }
        final String method = call.getString("method", "GET");
        final boolean follow = Boolean.TRUE.equals(call.getBoolean("followRedirects", true));
        final int timeout = call.getInt("timeout", 20000);
        final JSObject headers = call.getObject("headers", new JSObject());
        final String body = call.getString("body");

        IO.execute(() -> {
            HttpURLConnection conn = null;
            try {
                String current = url;
                int hops = 0;
                while (true) {
                    conn = open(current, method, timeout, headers);
                    if (body != null && !"GET".equalsIgnoreCase(method)) {
                        conn.setDoOutput(true);
                        conn.getOutputStream().write(body.getBytes("UTF-8"));
                    }
                    int code = conn.getResponseCode();
                    storeCookies(current, conn);
                    String loc = conn.getHeaderField("Location");
                    if (follow && loc != null && code >= 300 && code < 400 && hops < 6) {
                        current = new URL(new URL(current), loc).toString();
                        conn.disconnect();
                        hops++;
                        continue;
                    }
                    JSObject res = new JSObject();
                    res.put("status", code);
                    res.put("url", current);
                    if (loc != null) res.put("location", new URL(new URL(current), loc).toString());
                    res.put("contentType", conn.getContentType());
                    res.put("body", readBody(conn, code));
                    call.resolve(res);
                    return;
                }
            } catch (Exception e) {
                call.reject("网络请求失败：" + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    /**
     * 只请求 1 个字节，跟随跳转到最终可读取的地址（天翼 CDN），返回该地址。
     * 播放器随后直接对 CDN 地址做 Range 拖动，不再消耗一次性播放地址的跳转次数。
     */
    @PluginMethod
    public void resolveRedirect(PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("缺少 url");
            return;
        }
        IO.execute(() -> {
            String current = url;
            try {
                for (int i = 0; i < 6; i++) {
                    JSObject h = new JSObject();
                    h.put("Range", "bytes=0-0");
                    HttpURLConnection conn = open(current, "GET", 15000, h);
                    int code = conn.getResponseCode();
                    String loc = conn.getHeaderField("Location");
                    if (code >= 300 && code < 400 && loc != null) {
                        current = new URL(new URL(current), loc).toString();
                        conn.disconnect();
                        continue;
                    }
                    String cr = conn.getHeaderField("Content-Range");
                    conn.disconnect();
                    JSObject res = new JSObject();
                    res.put("status", code);
                    res.put("url", current);
                    if (cr != null) res.put("contentRange", cr);
                    if (code == 200 || code == 206) {
                        call.resolve(res);
                    } else {
                        call.reject("播放地址不可用（HTTP " + code + "）", String.valueOf(code));
                    }
                    return;
                }
                call.reject("跳转次数过多");
            } catch (Exception e) {
                call.reject("解析播放地址失败：" + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void logout(PluginCall call) {
        clearPersistedCookies(getContext());
        CookieManager cm = CookieManager.getInstance();
        cm.removeAllCookies(ok -> {
            cm.flush();
            call.resolve();
        });
    }

    @PluginMethod
    public void getEnv(PluginCall call) {
        Context ctx = getContext();
        boolean tv = false;
        try {
            UiModeManager ui = (UiModeManager) ctx.getSystemService(Context.UI_MODE_SERVICE);
            tv = ui != null && ui.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
        } catch (Exception ignored) {}
        PackageManager pm = ctx.getPackageManager();
        boolean leanback = pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK);
        boolean touch = pm.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN);
        DisplayMetrics dm = ctx.getResources().getDisplayMetrics();
        JSObject res = new JSObject();
        res.put("isTv", tv || leanback);
        res.put("hasTouch", touch);
        res.put("model", Build.MANUFACTURER + " " + Build.MODEL);
        res.put("sdk", Build.VERSION.SDK_INT);
        res.put("widthPx", dm.widthPixels);
        res.put("heightPx", dm.heightPixels);
        res.put("density", dm.density);
        call.resolve(res);
    }

    @PluginMethod
    public void setImmersive(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", true));
        Activity act = getActivity();
        act.runOnUiThread(() -> {
            Window w = act.getWindow();
            WindowInsetsControllerCompat c = WindowCompat.getInsetsController(w, w.getDecorView());
            if (on) {
                c.hide(WindowInsetsCompat.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            } else {
                c.show(WindowInsetsCompat.Type.systemBars());
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setOrientation(PluginCall call) {
        final String mode = call.getString("mode", "auto");
        Activity act = getActivity();
        act.runOnUiThread(() -> {
            if ("landscape".equals(mode)) {
                act.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            } else if ("portrait".equals(mode)) {
                act.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
            } else {
                act.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setKeepScreenOn(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", true));
        Activity act = getActivity();
        act.runOnUiThread(() -> {
            if (on) act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }

    @PluginMethod
    public void setBrightness(PluginCall call) {
        final float level = call.getFloat("level", -1f);
        Activity act = getActivity();
        act.runOnUiThread(() -> {
            WindowManager.LayoutParams lp = act.getWindow().getAttributes();
            lp.screenBrightness = level < 0f
                ? WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
                : Math.max(0.05f, Math.min(1f, level));
            act.getWindow().setAttributes(lp);
            call.resolve();
        });
    }

    // ---------------------------------------------------------------------

    private HttpURLConnection open(String url, String method, int timeout, JSObject headers) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setRequestMethod(method);
        conn.setConnectTimeout(timeout);
        conn.setReadTimeout(timeout);
        conn.setRequestProperty("User-Agent", LoginActivity.DESKTOP_UA);
        conn.setRequestProperty("Accept-Encoding", "identity");
        String cookie = CookieManager.getInstance().getCookie(url);
        if ((cookie == null || cookie.isEmpty()) && url.contains("189.cn")) {
            restorePersistedCookies(getContext());
            cookie = CookieManager.getInstance().getCookie(url);
        }
        if (cookie != null && !cookie.isEmpty()) conn.setRequestProperty("Cookie", cookie);
        if (headers != null) {
            Iterator<String> keys = headers.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String v = headers.getString(k);
                if (v != null) conn.setRequestProperty(k, v);
            }
        }
        return conn;
    }

    private void storeCookies(String url, HttpURLConnection conn) {
        try {
            Map<String, List<String>> fields = conn.getHeaderFields();
            CookieManager cm = CookieManager.getInstance();
            boolean changed = false;
            for (Map.Entry<String, List<String>> e : fields.entrySet()) {
                if (e.getKey() != null && "set-cookie".equalsIgnoreCase(e.getKey())) {
                    for (String c : e.getValue()) {
                        cm.setCookie(url, c);
                        changed = true;
                    }
                }
            }
            if (changed) {
                persistCookies(getContext());
            }
        } catch (Exception ignored) {}
    }

    private String readBody(HttpURLConnection conn, int code) {
        try {
            InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            if (in == null) return "";
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            int total = 0;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
                total += n;
                if (total > 8 * 1024 * 1024) break;
            }
            in.close();
            return out.toString("UTF-8");
        } catch (Exception e) {
            return "";
        }
    }
}
