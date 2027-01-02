package com.jiuyue.cinema.tv;

import android.app.Activity;
import android.app.UiModeManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.result.ActivityResult;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.Comparator;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/**
 * 天翼云盘网页版接口桥：
 * - openLogin：打开内嵌官方登录页（用户本人完成登录与验证）
 * - request：带上 CookieManager 中的登录 cookie 发起原生请求（不受 WebView 跨域限制）
 * - resolveRedirect：把一次性的播放地址解析为可反复拖动的 CDN 地址（只消耗一次跳转）
 * - logout / getEnv / setImmersive / setOrientation / setKeepScreenOn
 */
@CapacitorPlugin(name = "Cloud189")
public class Cloud189Plugin extends Plugin {

    private static final ExecutorService IO = Executors.newFixedThreadPool(6);
    private static final DlnaCaster DLNA_CASTER = new DlnaCaster();
    private static final ConcurrentHashMap<String, Object> IMG_LOCKS = new ConcurrentHashMap<>();
    private static volatile LocalStreamProxy STREAM_PROXY = null;
    private static final Object STREAM_PROXY_LOCK = new Object();

    private LocalStreamProxy ensureStreamProxy() throws Exception {
        if (STREAM_PROXY != null) return STREAM_PROXY;
        synchronized (STREAM_PROXY_LOCK) {
            if (STREAM_PROXY == null) {
                File streamDir = new File(getContext().getCacheDir(), "stream_cache");
                STREAM_PROXY = new LocalStreamProxy(streamDir);
            }
            return STREAM_PROXY;
        }
    }
    private static final long MAX_IMG_CACHE_BYTES = 500L * 1024L * 1024L;
    private static final int MAX_IMG_CACHE_FILES = 5000;
    private static final long LRU_TOUCH_INTERVAL_MS = 10L * 60L * 1000L;
    static final String COOKIE_PREFS = "jyc_cloud_cookie_vault";
    private static final String KEY_CLOUD_COOKIE = "cloud_189_cookie";
    private static final String KEY_API_COOKIE = "api_189_cookie";
    private static final String KEY_SSO_COOKIE = "sso_e189_cookie";
    private static final String KEY_E189_COOKIE = "root_e189_cookie";

    @Override
    public void load() {
        super.load();
        restorePersistedCookies(getContext());
        IO.execute(this::migrateLegacyCoverCache);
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
            String cE189 = cm.getCookie("https://e.189.cn/");
            if (cE189 != null && !cE189.trim().isEmpty()) {
                ed.putString(KEY_E189_COOKIE, cE189);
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
            restoreOneOrigin(cm, "https://cloud.189.cn/", sp.getString(KEY_CLOUD_COOKIE, null), null);
            restoreOneOrigin(cm, "https://api.cloud.189.cn/", sp.getString(KEY_API_COOKIE, null), null);
            restoreOneOrigin(cm, "https://e.189.cn/", sp.getString(KEY_E189_COOKIE, null), ".e.189.cn");
            restoreOneOrigin(cm, "https://open.e.189.cn/", sp.getString(KEY_SSO_COOKIE, null), ".e.189.cn");
            cm.flush();
        } catch (Exception ignored) {}
    }

    private static void restoreOneOrigin(CookieManager cm, String origin, String saved, String domainAttr) {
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
                String suffix = domainAttr != null
                    ? "; Domain=" + domainAttr + "; Path=/; Max-Age=2592000; Secure"
                    : "; Path=/; Max-Age=2592000; Secure";
                cm.setCookie(origin, kv + suffix);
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
            int[] timeouts = new int[] { 4500, 7500, 12000 };
            Exception lastErr = null;
            for (int attempt = 0; attempt < timeouts.length; attempt++) {
                String current = url;
                try {
                    for (int i = 0; i < 6; i++) {
                        JSObject h = new JSObject();
                        h.put("Range", "bytes=0-0");
                        HttpURLConnection conn = open(current, "GET", timeouts[attempt], h);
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
                    return;
                } catch (Exception e) {
                    lastErr = e;
                    if (attempt < timeouts.length - 1) {
                        try { Thread.sleep(120L * (attempt + 1)); } catch (InterruptedException ignored) {}
                    }
                }
            }
            call.reject("解析播放地址失败：" + (lastErr != null ? lastErr.getMessage() : "未知错误"));
        });
    }

    @PluginMethod
    public void hasStreamChunks(PluginCall call) {
        final String key = call.getString("key");
        final java.util.ArrayList<Long> list = new java.util.ArrayList<>();
        try {
            JSArray arr = call.getArray("chunks");
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    list.add(arr.getLong(i));
                }
            }
        } catch (Exception ignored) {}

        IO.execute(() -> {
            try {
                LocalStreamProxy proxy = ensureStreamProxy();
                LocalStreamProxy.ChunkCheckResult r = proxy.checkCachedChunks(key, list);
                JSObject res = new JSObject();
                res.put("allHit", r.allHit);
                res.put("hitCount", r.hitCount);
                res.put("total", r.total);
                call.resolve(res);
            } catch (Exception e) {
                JSObject res = new JSObject();
                res.put("allHit", false);
                res.put("hitCount", 0);
                res.put("total", list.size());
                call.resolve(res);
            }
        });
    }

    @PluginMethod
    public void prepareStream(PluginCall call) {
        final String key = call.getString("key");
        final String url = call.getString("url");
        if (key == null || key.trim().isEmpty() || url == null || url.trim().isEmpty()) {
            call.reject("缺少 key 或 url");
            return;
        }
        long knownTotalSize = 0L;
        long warmupOffset = 0L;
        double warmupResumeRatio = 0.0;
        try {
            Object rawTs = call.getData().opt("totalSize");
            if (rawTs instanceof Number) {
                knownTotalSize = ((Number) rawTs).longValue();
            }
            Object rawOff = call.getData().opt("warmupOffsetBytes");
            if (rawOff instanceof Number) {
                warmupOffset = ((Number) rawOff).longValue();
            }
            Object rawRatio = call.getData().opt("warmupResumeRatio");
            if (rawRatio instanceof Number) {
                warmupResumeRatio = ((Number) rawRatio).doubleValue();
            }
        } catch (Exception ignored) {}
        final long totalSizeArg = knownTotalSize;
        final long warmupOffsetArg = warmupOffset;
        final double warmupRatioArg = warmupResumeRatio;
        final boolean warmup = Boolean.TRUE.equals(call.getBoolean("warmup", false));
        final int warmupHeadChunks = call.getInt("warmupHeadChunks", 0);
        final int warmupResumeChunks = call.getInt("warmupResumeChunks", 0);
        final boolean backgroundPriority = Boolean.TRUE.equals(call.getBoolean("backgroundPriority", false));
        final String fileName = call.getString("fileName", "");

        IO.execute(() -> {
            try {
                LocalStreamProxy proxy = ensureStreamProxy();
                LocalStreamProxy.PreparedResult r = proxy.prepareStream(
                    key,
                    url,
                    totalSizeArg,
                    warmup,
                    warmupHeadChunks,
                    warmupOffsetArg,
                    warmupResumeChunks,
                    backgroundPriority,
                    warmupRatioArg,
                    fileName
                );
                JSObject res = new JSObject();
                res.put("proxyUrl", r.proxyUrl);
                res.put("totalSize", r.totalSize);
                res.put("contentType", r.contentType);
                res.put("cachedHeadChunks", r.cachedHeadChunks);
                call.resolve(res);
            } catch (Exception e) {
                // 若代理起服异常，平滑降级返回原直链，绝不阻塞播放
                JSObject fallback = new JSObject();
                fallback.put("proxyUrl", url);
                fallback.put("totalSize", totalSizeArg);
                fallback.put("contentType", "video/mp4");
                fallback.put("cachedHeadChunks", 0);
                call.resolve(fallback);
            }
        });
    }

    @PluginMethod
    public void getCachedImagePath(PluginCall call) {
        final String key = call.getString("key");
        if (key == null || key.trim().isEmpty()) {
            JSObject miss = new JSObject();
            miss.put("hit", false);
            call.resolve(miss);
            return;
        }
        IO.execute(() -> {
            File f = findCachedImageFile(key);
            JSObject res = new JSObject();
            if (f != null && f.isFile() && f.length() > 128) {
                long now = System.currentTimeMillis();
                if (now - f.lastModified() > LRU_TOUCH_INTERVAL_MS) {
                    f.setLastModified(now);
                }
                res.put("hit", true);
                res.put("path", f.getAbsolutePath());
                res.put("size", f.length());
            } else {
                res.put("hit", false);
            }
            call.resolve(res);
        });
    }

    @PluginMethod
    public void cacheImage(PluginCall call) {
        final String key = call.getString("key");
        final String url = call.getString("url");
        if (key == null || key.trim().isEmpty() || url == null || url.trim().isEmpty()) {
            call.reject("缺少 key 或 url");
            return;
        }
        IO.execute(() -> {
            String safe = sanitizeKey(key);
            Object lock = IMG_LOCKS.computeIfAbsent(safe, k -> new Object());
            synchronized (lock) {
                File existing = findCachedImageFile(key);
                if (existing != null && existing.isFile() && existing.length() > 128) {
                    existing.setLastModified(System.currentTimeMillis());
                    JSObject res = new JSObject();
                    res.put("path", existing.getAbsolutePath());
                    res.put("size", existing.length());
                    res.put("cached", true);
                    call.resolve(res);
                    return;
                }

                HttpURLConnection conn = null;
                File tmp = null;
                try {
                    String current = url;
                    int code = 0;
                    for (int hops = 0; hops < 6; hops++) {
                        conn = open(current, "GET", 15000, null);
                        code = conn.getResponseCode();
                        String loc = conn.getHeaderField("Location");
                        if (code >= 300 && code < 400 && loc != null) {
                            current = new URL(new URL(current), loc).toString();
                            conn.disconnect();
                            conn = null;
                            continue;
                        }
                        break;
                    }
                    if (conn == null || code < 200 || code >= 300) {
                        call.reject("下载封面失败（HTTP " + code + "）");
                        return;
                    }
                    String ct = conn.getContentType();
                    String ext = ".jpg";
                    if (ct != null) {
                        String low = ct.toLowerCase();
                        if (low.contains("png")) ext = ".png";
                        else if (low.contains("webp")) ext = ".webp";
                        else if (low.contains("gif")) ext = ".gif";
                    }

                    File dir = getImageCacheDir();
                    File dest = new File(dir, safe + ext);
                    tmp = new File(dir, safe + ".tmp_" + System.nanoTime());
                    InputStream in = conn.getInputStream();
                    long total = 0;
                    try (FileOutputStream fos = new FileOutputStream(tmp)) {
                        byte[] buf = new byte[16384];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            fos.write(buf, 0, n);
                            total += n;
                            if (total > 12L * 1024L * 1024L) {
                                throw new IllegalStateException("图片过大");
                            }
                        }
                    } finally {
                        in.close();
                    }

                    if (total < 128) {
                        if (tmp.exists()) tmp.delete();
                        call.reject("封面内容无效");
                        return;
                    }
                    if (dest.exists()) dest.delete();
                    if (!tmp.renameTo(dest)) {
                        call.reject("保存封面缓存失败");
                        return;
                    }
                    dest.setLastModified(System.currentTimeMillis());
                    trimImageCacheDir(dir);

                    JSObject res = new JSObject();
                    res.put("path", dest.getAbsolutePath());
                    res.put("size", total);
                    res.put("cached", false);
                    call.resolve(res);
                } catch (Exception e) {
                    if (tmp != null && tmp.exists()) tmp.delete();
                    call.reject("缓存封面失败：" + e.getMessage());
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        });
    }

    @PluginMethod
    public void clearImageCache(PluginCall call) {
        IO.execute(() -> {
            int removed = 0;
            for (File dir : new File[]{getImageCacheDir(), getLegacyImageCacheDir()}) {
                if (dir == null || !dir.isDirectory()) continue;
                File[] files = dir.listFiles();
                if (files != null) {
                    for (File f : files) {
                        if (f.isFile() && f.delete()) removed++;
                    }
                }
            }
            JSObject res = new JSObject();
            res.put("removed", removed);
            call.resolve(res);
        });
    }

    /**
     * 永久私有封面目录（getFilesDir/cinema_covers）：
     * 彻底脱离系统随时可回收的 getCacheDir()，手机/投影仪空间紧张或点击“清理缓存”绝不会误删已缓存封面。
     */
    private File getImageCacheDir() {
        File dir = new File(getContext().getFilesDir(), "cinema_covers");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private File getLegacyImageCacheDir() {
        return new File(getContext().getCacheDir(), "cinema_covers");
    }

    private void migrateLegacyCoverCache() {
        try {
            File legacy = getLegacyImageCacheDir();
            if (!legacy.isDirectory()) return;
            File[] files = legacy.listFiles((d, name) -> !name.contains(".tmp_"));
            if (files == null || files.length == 0) return;
            File targetDir = getImageCacheDir();
            for (File src : files) {
                if (!src.isFile() || src.length() <= 128) continue;
                File dst = new File(targetDir, src.getName());
                if (dst.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    src.delete();
                } else if (!src.renameTo(dst)) {
                    // 跨分区兜底复制后删旧文件
                    try (InputStream in = new java.io.FileInputStream(src);
                         FileOutputStream out = new FileOutputStream(dst)) {
                        byte[] buf = new byte[16384];
                        int n;
                        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                        dst.setLastModified(src.lastModified());
                        //noinspection ResultOfMethodCallIgnored
                        src.delete();
                    } catch (Exception ignored) {
                        if (dst.exists()) dst.delete();
                    }
                }
            }
        } catch (Exception ignored) {}
    }

    private static String sanitizeKey(String key) {
        String s = key.replaceAll("[^a-zA-Z0-9._-]", "_");
        return s.length() > 96 ? s.substring(0, 96) : s;
    }

    private File findCachedImageFile(String key) {
        File dir = getImageCacheDir();
        String safe = sanitizeKey(key);
        for (String ext : new String[]{".jpg", ".png", ".webp", ".gif"}) {
            File f = new File(dir, safe + ext);
            if (f.isFile() && f.length() > 128) return f;
        }
        // 兼容尚未迁移完的旧版 cacheDir 封面，命中即瞬迁到永久目录
        File legacyDir = getLegacyImageCacheDir();
        if (legacyDir.isDirectory()) {
            for (String ext : new String[]{".jpg", ".png", ".webp", ".gif"}) {
                File oldFile = new File(legacyDir, safe + ext);
                if (oldFile.isFile() && oldFile.length() > 128) {
                    File moved = new File(dir, safe + ext);
                    if (oldFile.renameTo(moved)) return moved;
                    return oldFile;
                }
            }
        }
        return null;
    }

    private static void trimImageCacheDir(File dir) {
        try {
            File[] files = dir.listFiles((d, name) -> !name.contains(".tmp_"));
            if (files == null || files.length == 0) return;
            long total = 0;
            for (File f : files) total += f.length();
            if (files.length <= MAX_IMG_CACHE_FILES && total <= MAX_IMG_CACHE_BYTES) return;
            Arrays.sort(files, Comparator.comparingLong(File::lastModified));
            int remain = files.length;
            for (File f : files) {
                if (remain <= MAX_IMG_CACHE_FILES - 200 && total <= MAX_IMG_CACHE_BYTES * 85 / 100) break;
                long len = f.length();
                if (f.delete()) {
                    total -= len;
                    remain--;
                }
            }
        } catch (Exception ignored) {}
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
    public void exportCookies(PluginCall call) {
        try {
            Context ctx = getContext();
            restorePersistedCookies(ctx);
            CookieManager cm = CookieManager.getInstance();
            cm.flush();

            long exp = (System.currentTimeMillis() / 1000L) + 30L * 24L * 3600L;
            LinkedHashMap<String, JSObject> dedup = new LinkedHashMap<>();

            collectOriginCookies(cm, "https://e.189.cn/", ".e.189.cn", exp, dedup);
            collectOriginCookies(cm, "https://open.e.189.cn/", ".e.189.cn", exp, dedup);
            collectOriginCookies(cm, "https://cloud.189.cn/", ".cloud.189.cn", exp, dedup);
            collectOriginCookies(cm, "https://api.cloud.189.cn/", "api.cloud.189.cn", exp, dedup);

            JSArray arr = new JSArray();
            for (JSObject item : dedup.values()) {
                arr.put(item);
            }
            JSObject res = new JSObject();
            res.put("cookies", arr);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("导出云盘凭证失败：" + e.getMessage());
        }
    }

    private static void collectOriginCookies(
        CookieManager cm,
        String origin,
        String domainLabel,
        long expUnix,
        LinkedHashMap<String, JSObject> out
    ) {
        String raw = cm.getCookie(origin);
        if (raw == null || raw.trim().isEmpty()) return;
        String[] parts = raw.split(";");
        for (String p : parts) {
            String kv = p.trim();
            int eq = kv.indexOf('=');
            if (eq <= 0) continue;
            String name = kv.substring(0, eq).trim();
            String value = kv.substring(eq + 1).trim();
            if (name.isEmpty()) continue;

            String finalDomain = domainLabel;
            if (".cloud.189.cn".equals(domainLabel) && !"COOKIE_LOGIN_USER".equalsIgnoreCase(name)) {
                finalDomain = "cloud.189.cn";
            }
            if ("api.cloud.189.cn".equals(domainLabel)) {
                JSObject existingCloud = out.get(".cloud.189.cn|" + name);
                if (existingCloud != null && value.equals(existingCloud.optString("value"))) continue;
                JSObject existingRoot = out.get("cloud.189.cn|" + name);
                if (existingRoot != null && value.equals(existingRoot.optString("value"))) continue;
            }
            String key = finalDomain + "|" + name;
            JSObject obj = new JSObject();
            obj.put("name", name);
            obj.put("value", value);
            obj.put("domain", finalDomain);
            obj.put("path", "/");
            obj.put("secure", true);
            obj.put("httpOnly", "SSON".equalsIgnoreCase(name) || "COOKIE_LOGIN_USER".equalsIgnoreCase(name) || "OPENINFO".equalsIgnoreCase(name));
            obj.put("expiresUnix", expUnix);
            out.put(key, obj);
        }
    }

    @PluginMethod
    public void importCookies(PluginCall call) {
        final JSArray arr = call.getArray("cookies");
        final boolean clearFirst = Boolean.TRUE.equals(call.getBoolean("clearFirst", true));
        Activity act = getActivity();
        if (act == null) {
            call.reject("无法获取 Activity 上下文");
            return;
        }

        Runnable applyCookies = () -> {
            try {
                CookieManager cm = CookieManager.getInstance();
                cm.setAcceptCookie(true);
                int imported = 0;
                if (arr != null) {
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject item = arr.optJSONObject(i);
                        if (item == null) continue;
                        String name = item.optString("name", "").trim();
                        String value = item.optString("value", "");
                        String domain = item.optString("domain", "").trim().toLowerCase();
                        String path = item.optString("path", "/").trim();
                        if (path.isEmpty()) path = "/";
                        boolean secure = item.optBoolean("secure", true);
                        if (name.isEmpty() || domain.isEmpty() || !domain.contains("189.cn")) continue;

                        String secureAttr = secure ? "; Secure" : "";
                        if (domain.equals("e.189.cn") || domain.equals(".e.189.cn") || domain.endsWith(".e.189.cn")) {
                            String cookieStr = name + "=" + value + "; Domain=.e.189.cn; Path=" + path + "; Max-Age=2592000" + secureAttr;
                            cm.setCookie("https://e.189.cn/", cookieStr);
                            cm.setCookie("https://open.e.189.cn/", cookieStr);
                        } else if (domain.equals(".cloud.189.cn")) {
                            String cookieStr = name + "=" + value + "; Domain=.cloud.189.cn; Path=" + path + "; Max-Age=2592000" + secureAttr;
                            cm.setCookie("https://cloud.189.cn/", cookieStr);
                            cm.setCookie("https://api.cloud.189.cn/", cookieStr);
                        } else {
                            String bareHost = domain.startsWith(".") ? domain.substring(1) : domain;
                            String cookieStr = name + "=" + value + "; Path=" + path + "; Max-Age=2592000" + secureAttr;
                            cm.setCookie("https://" + bareHost + "/", cookieStr);
                        }
                        imported++;
                    }
                }
                cm.flush();
                persistCookies(getContext());
                JSObject res = new JSObject();
                res.put("imported", imported);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("导入云盘凭证失败：" + e.getMessage());
            }
        };

        act.runOnUiThread(() -> {
            if (clearFirst) {
                clearPersistedCookies(getContext());
                CookieManager cm = CookieManager.getInstance();
                cm.removeAllCookies(ok -> {
                    cm.flush();
                    applyCookies.run();
                });
            } else {
                applyCookies.run();
            }
        });
    }

    /**
     * 使用后台无界面 WebView 走一次天翼云盘官方 loginUrl SSO 跳转链：
     * 利用已同步/持久化的 30 天 SSON Cookie 自动为当前设备 IP 签发全新的 COOKIE_LOGIN_USER。
     */
    @PluginMethod
    public void silentRenew(PluginCall call) {
        Activity act = getActivity();
        if (act == null) {
            JSObject res = new JSObject();
            res.put("renewed", false);
            call.resolve(res);
            return;
        }
        act.runOnUiThread(() -> {
            try {
                final Handler handler = new Handler(Looper.getMainLooper());
                final AtomicBoolean settled = new AtomicBoolean(false);
                final WebView wv = new WebView(act);
                WebSettings ws = wv.getSettings();
                ws.setJavaScriptEnabled(true);
                ws.setDomStorageEnabled(true);
                ws.setUserAgentString(LoginActivity.DESKTOP_UA);
                ws.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);

                CookieManager cm = CookieManager.getInstance();
                cm.setAcceptCookie(true);
                cm.setAcceptThirdPartyCookies(wv, true);

                final Runnable[] loginFailTask = new Runnable[1];
                final Runnable[] timeoutTask = new Runnable[1];

                final Runnable finishOk = () -> {
                    if (!settled.compareAndSet(false, true)) return;
                    if (loginFailTask[0] != null) handler.removeCallbacks(loginFailTask[0]);
                    if (timeoutTask[0] != null) handler.removeCallbacks(timeoutTask[0]);
                    handler.postDelayed(() -> {
                        try {
                            CookieManager.getInstance().flush();
                            persistCookies(getContext());
                        } catch (Exception ignored) {}
                        try {
                            wv.stopLoading();
                            wv.setWebViewClient(new WebViewClient());
                            wv.destroy();
                        } catch (Exception ignored) {}
                        JSObject res = new JSObject();
                        res.put("renewed", true);
                        call.resolve(res);
                    }, 350L);
                };

                final Runnable finishFail = () -> {
                    if (!settled.compareAndSet(false, true)) return;
                    if (loginFailTask[0] != null) handler.removeCallbacks(loginFailTask[0]);
                    if (timeoutTask[0] != null) handler.removeCallbacks(timeoutTask[0]);
                    handler.postDelayed(() -> {
                        try {
                            CookieManager.getInstance().flush();
                            persistCookies(getContext());
                        } catch (Exception ignored) {}
                        try {
                            wv.stopLoading();
                            wv.setWebViewClient(new WebViewClient());
                            wv.destroy();
                        } catch (Exception ignored) {}
                        JSObject res = new JSObject();
                        res.put("renewed", false);
                        call.resolve(res);
                    }, 50L);
                };

                wv.setWebViewClient(new WebViewClient() {
                    private void inspect(String url, boolean finishedPage) {
                        if (url == null || settled.get()) return;
                        String low = url.toLowerCase();
                        if (low.contains("cloud.189.cn/web/main")) {
                            finishOk.run();
                        } else if (finishedPage && low.contains("cloud.189.cn/web/login")) {
                            if (loginFailTask[0] != null) handler.removeCallbacks(loginFailTask[0]);
                            loginFailTask[0] = () -> {
                                String cur = wv.getUrl();
                                if (cur != null && cur.toLowerCase().contains("cloud.189.cn/web/main")) {
                                    finishOk.run();
                                } else {
                                    finishFail.run();
                                }
                            };
                            handler.postDelayed(loginFailTask[0], 1400L);
                        }
                    }

                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        inspect(request.getUrl().toString(), false);
                        return false;
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        super.onPageFinished(view, url);
                        inspect(url, true);
                    }
                });

                timeoutTask[0] = finishFail;
                handler.postDelayed(timeoutTask[0], 8500L);

                wv.loadUrl("https://cloud.189.cn/api/portal/loginUrl.action?redirectURL=https%3A%2F%2Fcloud.189.cn%2Fweb%2Fmain%2F");
            } catch (Exception e) {
                JSObject res = new JSObject();
                res.put("renewed", false);
                call.resolve(res);
            }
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
        boolean supportsPip = false;
        Activity act = getActivity();
        if (act instanceof MainActivity) {
            supportsPip = ((MainActivity) act).supportsNativePip();
        }
        res.put("supportsPip", supportsPip);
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
    public void getVolume(PluginCall call) {
        try {
            Context ctx = getContext();
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            int max = am != null ? am.getStreamMaxVolume(AudioManager.STREAM_MUSIC) : 15;
            int cur = am != null ? am.getStreamVolume(AudioManager.STREAM_MUSIC) : 0;
            float level = max > 0 ? ((float) cur / (float) max) : 0f;
            JSObject res = new JSObject();
            res.put("level", level);
            res.put("index", cur);
            res.put("max", max);
            call.resolve(res);
        } catch (Exception e) {
            JSObject res = new JSObject();
            res.put("level", 1f);
            res.put("index", 15);
            res.put("max", 15);
            call.resolve(res);
        }
    }

    @PluginMethod
    public void setVolume(PluginCall call) {
        final float level = call.getFloat("level", -1f);
        try {
            Context ctx = getContext();
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am != null && level >= 0f) {
                int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                float clamped = Math.max(0f, Math.min(1f, level));
                int target = Math.max(0, Math.min(max, Math.round(clamped * max)));
                am.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0);
                int actual = am.getStreamVolume(AudioManager.STREAM_MUSIC);
                JSObject res = new JSObject();
                res.put("level", max > 0 ? ((float) actual / (float) max) : clamped);
                res.put("index", actual);
                res.put("max", max);
                call.resolve(res);
                return;
            }
        } catch (Exception ignored) {}
        JSObject res = new JSObject();
        res.put("level", Math.max(0f, Math.min(1f, level)));
        call.resolve(res);
    }

    @PluginMethod
    public void getBrightness(PluginCall call) {
        Activity act = getActivity();
        if (act == null) {
            JSObject res = new JSObject();
            res.put("level", 0.5f);
            call.resolve(res);
            return;
        }
        act.runOnUiThread(() -> {
            float level = 0.5f;
            try {
                WindowManager.LayoutParams lp = act.getWindow().getAttributes();
                if (lp.screenBrightness >= 0f && lp.screenBrightness <= 1f) {
                    level = lp.screenBrightness;
                } else {
                    int sys = Settings.System.getInt(
                        getContext().getContentResolver(),
                        Settings.System.SCREEN_BRIGHTNESS,
                        128
                    );
                    float norm = sys > 255 ? Math.min(1f, sys / 4095f) : (sys / 255f);
                    level = Math.max(0.05f, Math.min(1f, norm));
                }
            } catch (Exception ignored) {}
            JSObject res = new JSObject();
            res.put("level", level);
            call.resolve(res);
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

    @PluginMethod
    public void setPipState(PluginCall call) {
        final boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        final boolean playing = Boolean.TRUE.equals(call.getBoolean("playing", enabled));
        final int width = call.getInt("width", 16);
        final int height = call.getInt("height", 9);
        Activity act = getActivity();
        if (!(act instanceof MainActivity)) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            ((MainActivity) act).updatePipState(enabled, playing, width, height);
            call.resolve();
        });
    }

    @PluginMethod
    public void enterPip(PluginCall call) {
        final int width = call.getInt("width", 16);
        final int height = call.getInt("height", 9);
        Activity act = getActivity();
        if (!(act instanceof MainActivity)) {
            JSObject res = new JSObject();
            res.put("entered", false);
            call.resolve(res);
            return;
        }
        act.runOnUiThread(() -> {
            boolean entered = ((MainActivity) act).requestEnterPip(width, height);
            JSObject res = new JSObject();
            res.put("entered", entered);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void getRemoteServerInfo(PluginCall call) {
        IO.execute(() -> {
            try {
                LocalStreamProxy proxy = ensureStreamProxy();
                SharedPreferences sp = getContext().getSharedPreferences("jyc_remote_prefs", Context.MODE_PRIVATE);
                String pairCode = sp.getString("pair_code", "");
                if (pairCode == null || pairCode.length() != 4) {
                    int n = 1000 + new java.util.Random().nextInt(9000);
                    pairCode = String.valueOf(n);
                    sp.edit().putString("pair_code", pairCode).apply();
                }
                boolean isTvDevice = false;
                try {
                    UiModeManager um = (UiModeManager) getContext().getSystemService(Context.UI_MODE_SERVICE);
                    isTvDevice = (um != null && um.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION)
                        || getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK)
                        || getContext().getPackageName().endsWith(".tvbox");
                } catch (Exception ignored) {}
                String devName = (Build.MANUFACTURER != null ? Build.MANUFACTURER + " " : "") + (Build.MODEL != null ? Build.MODEL : "四宝投影仪");
                devName = devName.trim();
                final String finalCode = pairCode;
                final String finalDev = devName;
                final boolean finalIsTv = isTvDevice;
                proxy.configureRemote(finalCode, finalDev, finalIsTv, cmdJson -> {
                    try {
                        if (getBridge() != null) {
                            getBridge().triggerWindowJSEvent("jyc-remote-cmd", cmdJson);
                        }
                    } catch (Exception ignored) {}
                });
                String lanIp = DLNA_CASTER.getLanIpAddress();
                JSObject res = new JSObject();
                res.put("lanIp", lanIp);
                res.put("port", proxy.getPort());
                res.put("pairCode", finalCode);
                res.put("deviceName", finalDev);
                res.put("isTv", finalIsTv);
                res.put("lastRemoteActiveMs", proxy.getLastRemoteActiveMs());
                call.resolve(res);
            } catch (Exception e) {
                call.reject("初始化无线遥控服务失败：" + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void updateRemoteState(PluginCall call) {
        final String stateJson = call.getString("stateJson", "{}");
        IO.execute(() -> {
            try {
                LocalStreamProxy proxy = ensureStreamProxy();
                if (proxy != null) {
                    proxy.setRemoteStateJson(stateJson);
                }
            } catch (Exception ignored) {}
            call.resolve();
        });
    }

    @PluginMethod
    public void scanLanRemotes(PluginCall call) {
        final int targetPort = call.getInt("port", LocalStreamProxy.PREFERRED_PORT);
        IO.execute(() -> {
            String lanIp = DLNA_CASTER.getLanIpAddress();
            JSArray found = new JSArray();
            if (lanIp != null && lanIp.matches("^\\d+\\.\\d+\\.\\d+\\.\\d+$")) {
                final String prefix = lanIp.substring(0, lanIp.lastIndexOf('.') + 1);
                final String selfIp = lanIp;
                final java.util.List<JSObject> hits = java.util.Collections.synchronizedList(new java.util.ArrayList<>());
                ExecutorService pool = Executors.newFixedThreadPool(32);
                java.util.List<java.util.concurrent.Future<?>> futs = new java.util.ArrayList<>(254);
                for (int i = 1; i <= 254; i++) {
                    final String ip = prefix + i;
                    if (ip.equals(selfIp)) continue;
                    futs.add(pool.submit(() -> {
                        HttpURLConnection conn = null;
                        try {
                            conn = (HttpURLConnection) new URL("http://" + ip + ":" + targetPort + "/remote/ping").openConnection();
                            conn.setConnectTimeout(420);
                            conn.setReadTimeout(450);
                            conn.setRequestMethod("GET");
                            int code = conn.getResponseCode();
                            if (code == 200) {
                                String body = readBody(conn, code);
                                JSONObject obj = new JSONObject(body);
                                if ("sibao-cinema".equals(obj.optString("app"))) {
                                    JSObject item = new JSObject();
                                    item.put("host", ip);
                                    item.put("port", obj.optInt("port", targetPort));
                                    item.put("device", obj.optString("device", "四宝投影仪"));
                                    item.put("isTv", obj.optBoolean("isTv", true));
                                    hits.add(item);
                                }
                            }
                        } catch (Exception ignored) {
                        } finally {
                            if (conn != null) conn.disconnect();
                        }
                    }));
                }
                for (java.util.concurrent.Future<?> f : futs) {
                    try { f.get(1800, java.util.concurrent.TimeUnit.MILLISECONDS); } catch (Exception ignored) {}
                }
                pool.shutdownNow();
                for (JSObject h : hits) found.put(h);
            }
            JSObject res = new JSObject();
            res.put("lanIp", lanIp != null ? lanIp : "");
            res.put("devices", found);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void getLanStreamUrl(PluginCall call) {
        String key = call.getString("key", "");
        String lanIp = DLNA_CASTER.getLanIpAddress();
        String url = "";
        try {
            LocalStreamProxy proxy = ensureStreamProxy();
            if (proxy != null && !lanIp.isEmpty() && key != null && !key.isEmpty()) {
                url = proxy.getLanStreamUrl(key, lanIp);
            }
        } catch (Exception ignored) {}
        JSObject res = new JSObject();
        res.put("url", url);
        res.put("lanIp", lanIp);
        call.resolve(res);
    }

    @PluginMethod
    public void registerCastSubtitle(PluginCall call) {
        String key = call.getString("key", "");
        String content = call.getString("content", "");
        String lanIp = DLNA_CASTER.getLanIpAddress();
        String url = "";
        try {
            LocalStreamProxy proxy = ensureStreamProxy();
            if (proxy != null && key != null && !key.isEmpty()) {
                url = proxy.registerSubtitle(key, content != null ? content : "", lanIp);
            }
        } catch (Exception ignored) {}
        JSObject res = new JSObject();
        res.put("url", url);
        res.put("lanIp", lanIp);
        call.resolve(res);
    }

    @PluginMethod
    public void dlnaDiscover(PluginCall call) {
        final int timeoutMs = call.getInt("timeoutMs", 2400);
        IO.execute(() -> {
            try {
                List<DlnaCaster.DlnaDevice> list = DLNA_CASTER.discoverDevices(getContext(), timeoutMs);
                JSArray arr = new JSArray();
                for (DlnaCaster.DlnaDevice d : list) {
                    JSObject obj = new JSObject();
                    obj.put("id", d.id);
                    obj.put("name", d.name);
                    obj.put("manufacturer", d.manufacturer);
                    obj.put("host", d.host);
                    arr.put(obj);
                }
                JSObject res = new JSObject();
                res.put("devices", arr);
                res.put("lanIp", DLNA_CASTER.getLanIpAddress());
                call.resolve(res);
            } catch (Exception e) {
                call.reject("搜索投屏设备失败：" + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void dlnaCast(PluginCall call) {
        final String deviceId = call.getString("deviceId", "");
        final String url = call.getString("url", "");
        final String title = call.getString("title", "四宝影院");
        final int startPosition = call.getInt("startPosition", 0);
        final String subtitleUrl = call.getString("subtitleUrl", "");
        if (deviceId == null || deviceId.isEmpty() || url == null || url.isEmpty()) {
            call.reject("缺少投屏设备或视频地址");
            return;
        }
        IO.execute(() -> {
            try {
                boolean ok = DLNA_CASTER.castMedia(deviceId, url, title, startPosition, subtitleUrl);
                JSObject res = new JSObject();
                res.put("ok", ok);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("投屏推送失败：" + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void dlnaControl(PluginCall call) {
        final String deviceId = call.getString("deviceId", "");
        final String action = call.getString("action", "");
        final int value = call.getInt("value", 0);
        if (deviceId == null || deviceId.isEmpty() || action == null || action.isEmpty()) {
            call.reject("缺少投屏控制参数");
            return;
        }
        IO.execute(() -> {
            try {
                boolean ok = false;
                if ("play".equals(action)) ok = DLNA_CASTER.play(deviceId);
                else if ("pause".equals(action)) ok = DLNA_CASTER.pause(deviceId);
                else if ("stop".equals(action)) ok = DLNA_CASTER.stop(deviceId);
                else if ("seek".equals(action)) ok = DLNA_CASTER.seek(deviceId, value);
                else if ("volume".equals(action)) ok = DLNA_CASTER.setVolume(deviceId, value);
                JSObject res = new JSObject();
                res.put("ok", ok);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("投屏控制失败：" + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void dlnaStatus(PluginCall call) {
        final String deviceId = call.getString("deviceId", "");
        if (deviceId == null || deviceId.isEmpty()) {
            call.reject("缺少投屏设备 ID");
            return;
        }
        IO.execute(() -> {
            try {
                DlnaCaster.CastStatus st = DLNA_CASTER.getStatus(deviceId);
                JSObject res = new JSObject();
                res.put("state", st.state);
                res.put("position", st.position);
                res.put("duration", st.duration);
                res.put("volume", st.volume);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("读取投屏状态失败：" + e.getMessage());
            }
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
