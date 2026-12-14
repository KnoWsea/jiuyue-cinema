package com.jiuyue.cinema.tv;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.plugin.WebView;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletionService;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONException;

@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdaterPlugin extends Plugin {

    private static final ExecutorService DOWNLOAD_EXECUTOR = Executors.newSingleThreadExecutor();
    private volatile boolean isBusy = false;

    private File getUpdatesDir() {
        File dir = new File(getContext().getFilesDir(), "updates");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    private File getTargetApkFile(String fileName) {
        String safeName = (fileName == null || fileName.trim().isEmpty())
            ? "jiuyue-cinema-update.apk"
            : fileName.replaceAll("[^a-zA-Z0-9._-]", "_");
        return new File(getUpdatesDir(), safeName);
    }

    private List<String> extractUrls(PluginCall call) {
        List<String> list = new ArrayList<>();
        JSArray arr = call.getArray("urls");
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                try {
                    String u = arr.getString(i);
                    if (u != null && !u.trim().isEmpty() && !list.contains(u.trim())) {
                        list.add(u.trim());
                    }
                } catch (JSONException ignored) {}
            }
        }
        String single = call.getString("url");
        if (single != null && !single.trim().isEmpty() && !list.contains(single.trim())) {
            list.add(single.trim());
        }
        return list;
    }

    /**
     * 并发实测多条镜像线路的真实下载速度（请求前 128 KB Range 数据，限时 3.5 秒）：
     * 彻底避免“HEAD 响应快但实际限速几十 KB/s”的慢节点抢占首位；最先读完 128 KB 的节点排第一。
     */
    private List<String> rankUrlsBySpeed(List<String> candidates) {
        if (candidates.size() <= 1) return candidates;
        ExecutorService probePool = Executors.newFixedThreadPool(Math.min(candidates.size(), 6));
        CompletionService<String> cs = new ExecutorCompletionService<>(probePool);
        final int probeBytes = 128 * 1024;
        for (String candidate : candidates) {
            cs.submit(() -> {
                HttpURLConnection conn = null;
                try {
                    conn = openConnectionFollowRedirects(candidate, "GET", 3000, 3200, "bytes=0-" + (probeBytes - 1));
                    int code = conn.getResponseCode();
                    if (code >= 200 && code < 300) {
                        InputStream in = conn.getInputStream();
                        byte[] buf = new byte[16384];
                        int got = 0;
                        int n;
                        while (got < probeBytes && (n = in.read(buf)) != -1) {
                            got += n;
                        }
                        in.close();
                        if (got >= 8192) {
                            return candidate;
                        }
                    }
                } catch (Exception ignored) {
                } finally {
                    if (conn != null) conn.disconnect();
                }
                return null;
            });
        }

        List<String> ranked = new ArrayList<>();
        try {
            long deadline = System.currentTimeMillis() + 3500;
            for (int i = 0; i < candidates.size(); i++) {
                long remain = deadline - System.currentTimeMillis();
                if (remain <= 0) break;
                Future<String> f = cs.poll(remain, TimeUnit.MILLISECONDS);
                if (f == null) break;
                String winner = f.get();
                if (winner != null && !ranked.contains(winner)) {
                    ranked.add(winner);
                    if (ranked.size() >= 3) break; // 取前 3 个实测带宽最快的可用节点立即开下
                }
            }
        } catch (Exception ignored) {
        } finally {
            probePool.shutdownNow();
        }

        for (String c : candidates) {
            if (!ranked.contains(c)) ranked.add(c);
        }
        return ranked;
    }

    private HttpURLConnection openConnectionFollowRedirects(
        String startUrl,
        String method,
        int connectTimeoutMs,
        int readTimeoutMs,
        String rangeHeader
    ) throws Exception {
        String currentUrl = startUrl;
        for (int redirects = 0; redirects < 6; redirects++) {
            URL url = new URL(currentUrl);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod(method);
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setRequestProperty("User-Agent", "JiuyueCinema-Android/1.0");
            conn.setRequestProperty("Accept-Encoding", "identity");
            if (rangeHeader != null && !rangeHeader.isEmpty()) {
                conn.setRequestProperty("Range", rangeHeader);
            }
            conn.connect();

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                || code == HttpURLConnection.HTTP_MOVED_TEMP
                || code == HttpURLConnection.HTTP_SEE_OTHER
                || code == 307
                || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.isEmpty()) {
                    throw new Exception("重定向地址为空");
                }
                currentUrl = new URL(url, loc).toString();
                continue;
            }
            return conn;
        }
        throw new Exception("重定向次数过多");
    }

    private void downloadFileFromMirrors(List<String> urls, File targetFile, String stage) throws Exception {
        List<String> ordered = rankUrlsBySpeed(urls);
        Exception lastErr = new Exception("所有下载线路均失败");

        for (int idx = 0; idx < ordered.size(); idx++) {
            String url = ordered.get(idx);
            boolean hasMoreMirrors = idx < ordered.size() - 1;
            HttpURLConnection conn = null;
            File partFile = new File(targetFile.getAbsolutePath() + ".part");
            try {
                if (partFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                }
                conn = openConnectionFollowRedirects(url, "GET", 8000, 12000, null);
                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) {
                    throw new Exception("HTTP " + code);
                }

                long totalBytes = conn.getContentLengthLong();
                long startMs = System.currentTimeMillis();
                long lastEmitMs = 0;
                long windowStartMs = startMs;
                long windowStartBytes = 0;
                long downloaded = 0;

                try (InputStream in = new BufferedInputStream(conn.getInputStream(), 65536);
                     FileOutputStream out = new FileOutputStream(partFile)) {
                    byte[] buffer = new byte[65536];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        downloaded += read;

                        long now = System.currentTimeMillis();
                        if (now - lastEmitMs >= 120) {
                            lastEmitMs = now;
                            long elapsedMs = Math.max(1, now - startMs);
                            long speedBps = (downloaded * 1000L) / elapsedMs;
                            emitProgress(downloaded, totalBytes, speedBps, stage);

                            // 慢速自动熔断：若还有备用节点且剩余 > 350KB，连续 3 秒均速低于 180 KB/s 立即切下一节点
                            long winMs = now - windowStartMs;
                            if (hasMoreMirrors && winMs >= 3000) {
                                long winSpeed = ((downloaded - windowStartBytes) * 1000L) / winMs;
                                long remainBytes = totalBytes > 0 ? (totalBytes - downloaded) : 1024L * 1024L;
                                if (winSpeed < 180L * 1024L && remainBytes > 350L * 1024L) {
                                    throw new Exception("当前线路偏慢，自动切换高速线路");
                                }
                                windowStartMs = now;
                                windowStartBytes = downloaded;
                            }
                        }
                    }
                    out.flush();
                    long elapsedMs = Math.max(1, System.currentTimeMillis() - startMs);
                    long speedBps = (downloaded * 1000L) / elapsedMs;
                    emitProgress(downloaded, totalBytes > 0 ? totalBytes : downloaded, speedBps, stage);
                }

                if (downloaded < 1024) {
                    throw new Exception("下载文件异常偏小");
                }
                if (targetFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    targetFile.delete();
                }
                if (!partFile.renameTo(targetFile)) {
                    throw new Exception("保存更新包失败");
                }
                return;
            } catch (Exception e) {
                lastErr = e;
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        throw lastErr;
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        List<String> urls = extractUrls(call);
        String fileName = call.getString("fileName", "jiuyue-cinema-update.apk");

        if (urls.isEmpty()) {
            call.reject("缺少安装包下载地址");
            return;
        }
        if (isBusy) {
            call.reject("正在下载更新，请稍候");
            return;
        }

        isBusy = true;
        DOWNLOAD_EXECUTOR.execute(() -> {
            try {
                File targetFile = getTargetApkFile(fileName);
                downloadFileFromMirrors(urls, targetFile, "apk");
                JSObject result = triggerSystemInstall(targetFile);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("下载安装包失败：" + e.getMessage());
            } finally {
                isBusy = false;
            }
        });
    }

    /**
     * 极速前端 OTA 热更新：下载 ~200KB bundle.zip -> 解压校验 -> 持久化切换 Capacitor WebView 根目录并重载！
     */
    @PluginMethod
    public void downloadAndApplyWebBundle(PluginCall call) {
        List<String> urls = extractUrls(call);
        String bundleVersion = call.getString("bundleVersion", "");

        if (urls.isEmpty() || bundleVersion == null || bundleVersion.trim().isEmpty()) {
            call.reject("缺少热更新包地址或版本号");
            return;
        }
        if (isBusy) {
            call.reject("正在更新中，请稍候");
            return;
        }

        isBusy = true;
        String safeVer = bundleVersion.replaceAll("[^a-zA-Z0-9._-]", "_");
        DOWNLOAD_EXECUTOR.execute(() -> {
            try {
                File otaRoot = new File(getContext().getFilesDir(), "ota");
                if (!otaRoot.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    otaRoot.mkdirs();
                }
                File zipFile = new File(otaRoot, "bundle-" + safeVer + ".zip");
                downloadFileFromMirrors(urls, zipFile, "ota");

                File extractDir = new File(otaRoot, "b_" + safeVer);
                deleteRecursive(extractDir);
                //noinspection ResultOfMethodCallIgnored
                extractDir.mkdirs();
                unzipSafely(zipFile, extractDir);
                //noinspection ResultOfMethodCallIgnored
                zipFile.delete();

                File indexHtml = new File(extractDir, "index.html");
                if (!indexHtml.exists() || indexHtml.length() == 0) {
                    deleteRecursive(extractDir);
                    throw new Exception("热更新包校验失败（缺少 index.html）");
                }

                // 清理旧版 OTA 目录节省空间
                File[] children = otaRoot.listFiles();
                if (children != null) {
                    for (File child : children) {
                        if (child.isDirectory() && !child.getName().equals(extractDir.getName())) {
                            deleteRecursive(child);
                        }
                    }
                }

                String newBasePath = extractDir.getAbsolutePath();
                SharedPreferences prefs = getContext().getSharedPreferences(
                    WebView.WEBVIEW_PREFS_NAME,
                    Activity.MODE_PRIVATE
                );
                prefs.edit().putString(WebView.CAP_SERVER_PATH, newBasePath).apply();

                JSObject res = new JSObject();
                res.put("status", "applied");
                res.put("bundleVersion", bundleVersion);
                res.put("path", newBasePath);
                call.resolve(res);

                // 切主线程热重载 WebView 到最新前端资源包
                getActivity().runOnUiThread(() -> getBridge().setServerBasePath(newBasePath));
            } catch (Exception e) {
                call.reject("热更新失败：" + e.getMessage());
            } finally {
                isBusy = false;
            }
        });
    }

    @PluginMethod
    public void readClipboardText(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            JSObject empty = new JSObject();
            empty.put("text", "");
            call.resolve(empty);
            return;
        }
        activity.runOnUiThread(() -> {
            String text = "";
            try {
                ClipboardManager cm = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null && cm.hasPrimaryClip()) {
                    ClipData clip = cm.getPrimaryClip();
                    if (clip != null && clip.getItemCount() > 0) {
                        CharSequence cs = clip.getItemAt(0).coerceToText(getContext());
                        if (cs != null) text = cs.toString();
                    }
                }
            } catch (Exception ignored) {}
            JSObject res = new JSObject();
            res.put("text", text);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void installDownloaded(PluginCall call) {
        String fileName = call.getString("fileName", "jiuyue-cinema-update.apk");
        File targetFile = getTargetApkFile(fileName);
        if (!targetFile.exists() || targetFile.length() == 0) {
            call.reject("未找到已下载的安装包");
            return;
        }
        try {
            JSObject result = triggerSystemInstall(targetFile);
            call.resolve(result);
        } catch (Exception e) {
            call.reject("调起安装失败：" + e.getMessage());
        }
    }

    private void unzipSafely(File zipFile, File destDir) throws Exception {
        String canonicalDest = destDir.getCanonicalPath() + File.separator;
        byte[] buffer = new byte[32768];
        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(zipFile)))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                File outFile = new File(destDir, entry.getName());
                String canonicalOut = outFile.getCanonicalPath();
                if (!canonicalOut.startsWith(canonicalDest)) {
                    throw new SecurityException("非法压缩包路径：" + entry.getName());
                }
                if (entry.isDirectory()) {
                    //noinspection ResultOfMethodCallIgnored
                    outFile.mkdirs();
                } else {
                    File parent = outFile.getParentFile();
                    if (parent != null && !parent.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        parent.mkdirs();
                    }
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        int len;
                        while ((len = zis.read(buffer)) > 0) {
                            fos.write(buffer, 0, len);
                        }
                    }
                }
                zis.closeEntry();
            }
        }
    }

    private void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] files = target.listFiles();
            if (files != null) {
                for (File f : files) deleteRecursive(f);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    private void emitProgress(long downloaded, long total, long speedBps, String stage) {
        int pct = total > 0 ? (int) Math.min(100, Math.round((downloaded * 100.0) / total)) : -1;
        JSObject data = new JSObject();
        data.put("progress", pct);
        data.put("downloadedBytes", downloaded);
        data.put("totalBytes", total);
        data.put("speedBytesPerSec", speedBps);
        data.put("stage", stage);
        notifyListeners("downloadProgress", data);
    }

    private JSObject triggerSystemInstall(File apkFile) throws Exception {
        Context context = getContext();
        JSObject res = new JSObject();
        res.put("filePath", apkFile.getAbsolutePath());

        // 部分安卓投影仪/电视 ROM 阉割了系统的 MANAGE_UNKNOWN_APP_SOURCES 设置页，
        // 若直接 startActivity 会抛 ActivityNotFoundException；找不到时直接继续走安装器 Intent 由 TV 桌面自带安装器接管。
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && !context.getPackageManager().canRequestPackageInstalls()) {
            Intent settingsIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + context.getPackageName())
            );
            settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (settingsIntent.resolveActivity(context.getPackageManager()) != null) {
                try {
                    context.startActivity(settingsIntent);
                    res.put("status", "need_permission");
                    return res;
                } catch (Exception ignored) {
                    // fallback to direct installer below
                }
            }
        }

        Uri apkUri = FileProvider.getUriForFile(
            context,
            context.getPackageName() + ".fileprovider",
            apkFile
        );

        Intent viewIntent = new Intent(Intent.ACTION_VIEW);
        viewIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            context.startActivity(viewIntent);
            res.put("status", "installing");
            return res;
        } catch (Exception firstErr) {
            Intent installIntent = new Intent(Intent.ACTION_INSTALL_PACKAGE);
            installIntent.setData(apkUri);
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                context.startActivity(installIntent);
                res.put("status", "installing");
                return res;
            } catch (Exception secondErr) {
                throw new Exception("当前投影仪系统未开放应用内自动安装，请用浏览器打开 knowsea.github.io 或 U 盘/投屏安装最新版 APK");
            }
        }
    }
}
