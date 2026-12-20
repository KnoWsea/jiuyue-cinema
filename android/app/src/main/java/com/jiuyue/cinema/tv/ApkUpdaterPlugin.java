package com.jiuyue.cinema.tv;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.res.AssetManager;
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
import java.util.Locale;
import java.util.concurrent.CompletionService;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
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

    private long getInstalledVersionCode() {
        try {
            PackageInfo pi = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return pi.getLongVersionCode();
            }
            //noinspection deprecation
            return pi.versionCode;
        } catch (Exception ignored) {
            return 0;
        }
    }

    private String getInstalledVersionName() {
        try {
            PackageInfo pi = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            return pi.versionName != null ? pi.versionName : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    private List<String> extractUrlList(PluginCall call, String arrayKey, String singleKey) {
        List<String> list = new ArrayList<>();
        JSArray arr = call.getArray(arrayKey);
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
        if (singleKey != null) {
            String single = call.getString(singleKey);
            if (single != null && !single.trim().isEmpty() && !list.contains(single.trim())) {
                list.add(single.trim());
            }
        }
        return list;
    }

    private List<String> extractUrls(PluginCall call) {
        return extractUrlList(call, "urls", "url");
    }

    /**
     * APK 大文件并发带宽探测（前 128 KB Range，拿到第 1 个最快完成节点即刻开下，省去空等）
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
                    conn = openConnectionFollowRedirects(candidate, "GET", 2800, 3000, "bytes=0-" + (probeBytes - 1));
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
            long deadline = System.currentTimeMillis() + 2600;
            for (int i = 0; i < candidates.size(); i++) {
                long remain = deadline - System.currentTimeMillis();
                if (remain <= 0) break;
                Future<String> f = cs.poll(remain, TimeUnit.MILLISECONDS);
                if (f == null) break;
                String winner = f.get();
                if (winner != null && !ranked.contains(winner)) {
                    ranked.add(winner);
                    // 首个实测读完 128KB 的节点直接排第一，多等 250ms 顺便收录第二名即刻开下
                    if (ranked.size() == 1) {
                        deadline = Math.min(deadline, System.currentTimeMillis() + 250);
                    } else if (ranked.size() >= 2) {
                        break;
                    }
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

    /**
     * OTA 热更新专用：3 节点直连并发竞速下载（零 HEAD 预探测耗时，最先下完的节点立刻胜出并取消其余连接）
     */
    private void downloadOtaRacing(List<String> urls, File targetFile, String stage) throws Exception {
        if (urls.isEmpty()) throw new Exception("缺少下载地址");
        if (urls.size() == 1) {
            downloadFileFromMirrors(urls, targetFile, stage, false);
            return;
        }

        Exception lastErr = new Exception("所有热更新节点均失败");
        final int waveSize = 3;
        for (int start = 0; start < urls.size(); start += waveSize) {
            int end = Math.min(urls.size(), start + waveSize);
            List<String> wave = urls.subList(start, end);
            boolean hasNextWave = end < urls.size();

            ExecutorService pool = Executors.newFixedThreadPool(wave.size());
            CompletionService<File> cs = new ExecutorCompletionService<>(pool);
            AtomicBoolean won = new AtomicBoolean(false);
            AtomicLong maxProgressBytes = new AtomicLong(0);
            AtomicLong lastEmitMs = new AtomicLong(0);
            long waveStartMs = System.currentTimeMillis();
            List<File> tempFiles = new ArrayList<>();

            for (int i = 0; i < wave.size(); i++) {
                final String url = wave.get(i);
                final File partFile = new File(targetFile.getAbsolutePath() + ".race" + start + "_" + i);
                tempFiles.add(partFile);
                cs.submit(() -> {
                    HttpURLConnection conn = null;
                    try {
                        if (partFile.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            partFile.delete();
                        }
                        conn = openConnectionFollowRedirects(url, "GET", 4500, 7500, null);
                        if (won.get()) return null;
                        int code = conn.getResponseCode();
                        if (code < 200 || code >= 300) {
                            throw new Exception("HTTP " + code);
                        }
                        long totalBytes = conn.getContentLengthLong();
                        long downloaded = 0;
                        long winStartMs = System.currentTimeMillis();
                        long winStartBytes = 0;

                        try (InputStream in = new BufferedInputStream(conn.getInputStream(), 65536);
                             FileOutputStream out = new FileOutputStream(partFile)) {
                            byte[] buf = new byte[65536];
                            int read;
                            while (!won.get() && (read = in.read(buf)) != -1) {
                                out.write(buf, 0, read);
                                downloaded += read;

                                long prevMax = maxProgressBytes.get();
                                if (downloaded > prevMax && maxProgressBytes.compareAndSet(prevMax, downloaded)) {
                                    long now = System.currentTimeMillis();
                                    long prevEmit = lastEmitMs.get();
                                    if (now - prevEmit >= 100 && lastEmitMs.compareAndSet(prevEmit, now)) {
                                        long elapsed = Math.max(1, now - waveStartMs);
                                        emitProgress(downloaded, totalBytes, (downloaded * 1000L) / elapsed, stage);
                                    }
                                }

                                // 慢速熔断：若还有下一波备用镜像且剩余 > 250KB，连续 3 秒均速低于 120 KB/s 主动放弃该慢节点
                                long now = System.currentTimeMillis();
                                long winMs = now - winStartMs;
                                if (hasNextWave && winMs >= 3000) {
                                    long winSpeed = ((downloaded - winStartBytes) * 1000L) / winMs;
                                    long remainBytes = totalBytes > 0 ? (totalBytes - downloaded) : 512L * 1024L;
                                    if (winSpeed < 120L * 1024L && remainBytes > 250L * 1024L) {
                                        throw new Exception("节点限速自动熔断");
                                    }
                                    winStartMs = now;
                                    winStartBytes = downloaded;
                                }
                            }
                            if (won.get()) return null;
                            out.flush();
                        }

                        if (downloaded < 256) {
                            throw new Exception("下载文件异常偏小");
                        }
                        if (won.compareAndSet(false, true)) {
                            long elapsed = Math.max(1, System.currentTimeMillis() - waveStartMs);
                            emitProgress(downloaded, totalBytes > 0 ? totalBytes : downloaded, (downloaded * 1000L) / elapsed, stage);
                            return partFile;
                        }
                        return null;
                    } finally {
                        if (conn != null) conn.disconnect();
                    }
                });
            }

            File winnerFile = null;
            try {
                for (int i = 0; i < wave.size(); i++) {
                    Future<File> f = cs.take();
                    try {
                        File res = f.get();
                        if (res != null) {
                            winnerFile = res;
                            break;
                        }
                    } catch (Exception e) {
                        lastErr = e;
                    }
                }
            } finally {
                won.set(true);
                pool.shutdownNow();
            }

            if (winnerFile != null) {
                if (targetFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    targetFile.delete();
                }
                boolean renamed = winnerFile.renameTo(targetFile);
                for (File tf : tempFiles) {
                    if (tf.exists() && !tf.equals(targetFile)) {
                        //noinspection ResultOfMethodCallIgnored
                        tf.delete();
                    }
                }
                if (!renamed) {
                    throw new Exception("保存热更新包失败");
                }
                return;
            } else {
                for (File tf : tempFiles) {
                    if (tf.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        tf.delete();
                    }
                }
            }
        }
        throw lastErr;
    }

    private void downloadFileFromMirrors(List<String> urls, File targetFile, String stage, boolean probeSpeed) throws Exception {
        List<String> ordered = probeSpeed ? rankUrlsBySpeed(urls) : urls;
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
                conn = openConnectionFollowRedirects(url, "GET", 6000, 10000, null);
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
    public void getAppInfo(PluginCall call) {
        JSObject res = new JSObject();
        res.put("versionCode", getInstalledVersionCode());
        res.put("versionName", getInstalledVersionName());
        call.resolve(res);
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
                downloadFileFromMirrors(urls, targetFile, "apk", true);
                JSObject result = triggerSystemInstall(targetFile);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("下载安装包失败：" + e.getMessage());
            } finally {
                isBusy = false;
            }
        });
    }

    private boolean isReusableStaticAsset(String relPath) {
        String lower = relPath.toLowerCase(Locale.ROOT);
        if (lower.equals("index.html") || lower.equals("sw.js") || lower.equals("manifest.webmanifest")) {
            return false;
        }
        if (lower.startsWith("assets/") && (lower.endsWith(".js") || lower.endsWith(".css") || lower.endsWith(".map"))) {
            return false;
        }
        return true;
    }

    private void copyApkPublicStaticAssets(AssetManager am, String assetDir, String relPrefix, File destRoot) {
        try {
            String[] entries = am.list(assetDir);
            if (entries == null || entries.length == 0) return;
            byte[] buf = new byte[32768];
            for (String name : entries) {
                String childAsset = assetDir + "/" + name;
                String childRel = relPrefix.isEmpty() ? name : (relPrefix + "/" + name);
                String[] sub = am.list(childAsset);
                if (sub != null && sub.length > 0) {
                    copyApkPublicStaticAssets(am, childAsset, childRel, destRoot);
                } else if (isReusableStaticAsset(childRel)) {
                    File outFile = new File(destRoot, childRel);
                    File parent = outFile.getParentFile();
                    if (parent != null && !parent.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        parent.mkdirs();
                    }
                    try (InputStream in = am.open(childAsset);
                         FileOutputStream fos = new FileOutputStream(outFile)) {
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            fos.write(buf, 0, n);
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
    }

    private void copyDirStaticAssets(File srcDir, String relPrefix, File destRoot) {
        if (srcDir == null || !srcDir.isDirectory()) return;
        File[] list = srcDir.listFiles();
        if (list == null) return;
        byte[] buf = new byte[32768];
        for (File f : list) {
            String rel = relPrefix.isEmpty() ? f.getName() : (relPrefix + "/" + f.getName());
            if (f.isDirectory()) {
                copyDirStaticAssets(f, rel, destRoot);
            } else if (isReusableStaticAsset(rel)) {
                File outFile = new File(destRoot, rel);
                File parent = outFile.getParentFile();
                if (parent != null && !parent.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    parent.mkdirs();
                }
                try (InputStream in = new BufferedInputStream(new FileInputStream(f), 32768);
                     FileOutputStream fos = new FileOutputStream(outFile)) {
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        fos.write(buf, 0, n);
                    }
                } catch (Exception ignored) {}
            }
        }
    }

    /**
     * 极速前端 OTA 热更新：
     * - 支持增量差量包（deltaUrls）：先毫秒级本地复用 APK 与上一版静态图片/字体，仅 3 节点并发竞速下载 ~150KB 变更包
     * - 若未提供增量包或增量失败，自动降级 3 节点并发竞速下载瘦身全量包
     */
    @PluginMethod
    public void downloadAndApplyWebBundle(PluginCall call) {
        List<String> fullUrls = extractUrls(call);
        List<String> deltaUrls = extractUrlList(call, "deltaUrls", "deltaUrl");
        int baseVersionCode = call.getInt("baseVersionCode", 0);
        String bundleVersion = call.getString("bundleVersion", "");

        if ((fullUrls.isEmpty() && deltaUrls.isEmpty()) || bundleVersion == null || bundleVersion.trim().isEmpty()) {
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
                File extractDir = new File(otaRoot, "b_" + safeVer);
                SharedPreferences prefs = getContext().getSharedPreferences(
                    WebView.WEBVIEW_PREFS_NAME,
                    Activity.MODE_PRIVATE
                );
                String currentBasePath = prefs.getString(WebView.CAP_SERVER_PATH, null);
                File prevOtaDir = (currentBasePath != null && !currentBasePath.isEmpty())
                    ? new File(currentBasePath)
                    : null;

                boolean appliedDelta = false;
                long installedCode = getInstalledVersionCode();
                if (!deltaUrls.isEmpty() && baseVersionCode > 0 && installedCode >= baseVersionCode) {
                    File deltaZip = new File(otaRoot, "delta-" + safeVer + ".zip");
                    try {
                        downloadOtaRacing(deltaUrls, deltaZip, "ota");
                        deleteRecursive(extractDir);
                        //noinspection ResultOfMethodCallIgnored
                        extractDir.mkdirs();
                        // 1. 先本地复用 APK 内置静态图片/字体，再叠加当前已生效 OTA 中的新增静态文件
                        copyApkPublicStaticAssets(getContext().getAssets(), "public", "", extractDir);
                        if (prevOtaDir != null && prevOtaDir.isDirectory() && !prevOtaDir.equals(extractDir)) {
                            copyDirStaticAssets(prevOtaDir, "", extractDir);
                        }
                        // 2. 解压轻量增量包覆盖最新 index.html / JS / CSS 及新增静态资源
                        unzipSafely(deltaZip, extractDir);
                        File indexHtml = new File(extractDir, "index.html");
                        if (indexHtml.exists() && indexHtml.length() > 0) {
                            appliedDelta = true;
                        }
                    } catch (Exception ignored) {
                        // 增量失败静默回退全量包
                    } finally {
                        if (deltaZip.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            deltaZip.delete();
                        }
                    }
                }

                if (!appliedDelta) {
                    if (fullUrls.isEmpty()) {
                        throw new Exception("热更新包下载失败");
                    }
                    File zipFile = new File(otaRoot, "bundle-" + safeVer + ".zip");
                    downloadOtaRacing(fullUrls, zipFile, "ota");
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
                prefs.edit().putString(WebView.CAP_SERVER_PATH, newBasePath).apply();

                JSObject res = new JSObject();
                res.put("status", "applied");
                res.put("bundleVersion", bundleVersion);
                res.put("incremental", appliedDelta);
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

    private JSObject triggerSystemInstall(File apkFile) {
        Context context = getContext();
        JSObject res = new JSObject();
        res.put("filePath", apkFile.getAbsolutePath());

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && !context.getPackageManager().canRequestPackageInstalls()) {
            Intent settingsIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + context.getPackageName())
            );
            settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(settingsIntent);
            res.put("status", "need_permission");
            return res;
        }

        Uri apkUri = FileProvider.getUriForFile(
            context,
            context.getPackageName() + ".fileprovider",
            apkFile
        );
        Intent installIntent = new Intent(Intent.ACTION_VIEW);
        installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(installIntent);

        res.put("status", "installing");
        return res;
    }
}
