package com.jiuyue.cinema.tv;

import android.webkit.CookieManager;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.FutureTask;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Android 端本机多线程并发 Range 流媒体加速代理（127.0.0.1 随机端口，兼容 API 23+ 投影仪与手机）：
 * - 512 KB 固定分片 + 6 线程并发预读，突破天翼单连接限速，跑满家庭宽带
 * - 32 MB 内存 LRU 缓存（自动常驻首片与末尾 2 片，确保 MP4 头/尾 moov 索引零延迟命中）
 * - Seek 跳转时通过 epoch 代际号立即取消旧位置后台预读，全部线程立刻切给新进度
 */
public final class LocalStreamProxy {

    private static final int CHUNK_SIZE = 512 * 1024;   // 512 KB
    private static final int PREFETCH_AHEAD = 6;        // 6 并发下载线程
    private static final int MAX_CACHED_CHUNKS = 64;    // 32 MB RAM 上限（投影仪安全不 OOM）

    private static final Pattern RANGE_PATTERN = Pattern.compile("bytes=(\\d*)-(\\d*)", Pattern.CASE_INSENSITIVE);
    private static final Pattern CONTENT_RANGE_TOTAL = Pattern.compile("/(\\d+)\\s*$");

    public static final class PreparedResult {
        public final String proxyUrl;
        public final long totalSize;
        public final String contentType;

        public PreparedResult(String proxyUrl, long totalSize, String contentType) {
            this.proxyUrl = proxyUrl;
            this.totalSize = totalSize;
            this.contentType = contentType;
        }
    }

    private static final class StreamEntry {
        final String key;
        volatile String upstreamUrl;
        volatile long totalSize;
        volatile String contentType;
        volatile long updatedAtMs;
        final AtomicLong activeEpoch = new AtomicLong(0);
        final AtomicLong lastChunkIndex = new AtomicLong(-1);

        StreamEntry(String key, String upstreamUrl, long totalSize, String contentType, long updatedAtMs) {
            this.key = key;
            this.upstreamUrl = upstreamUrl;
            this.totalSize = totalSize;
            this.contentType = contentType;
            this.updatedAtMs = updatedAtMs;
        }
    }

    private static final class CachedChunk {
        final String cacheKey;
        final byte[] data;
        volatile long lastAccessMs;
        volatile boolean pinned;

        CachedChunk(String cacheKey, byte[] data, boolean pinned) {
            this.cacheKey = cacheKey;
            this.data = data;
            this.lastAccessMs = System.currentTimeMillis();
            this.pinned = pinned;
        }
    }

    private final ServerSocket serverSocket;
    private final int port;
    private final String lanToken = UUID.randomUUID().toString().replace("-", "");
    private final AtomicBoolean running = new AtomicBoolean(true);
    private final ExecutorService clientPool = Executors.newCachedThreadPool();
    private final ExecutorService workerPool = Executors.newFixedThreadPool(PREFETCH_AHEAD);

    private final ConcurrentHashMap<String, StreamEntry> streams = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, CachedChunk> cache = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, FutureTask<byte[]>> inFlight = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, byte[]> subtitles = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> streamSubtitleUrls = new ConcurrentHashMap<>();

    public LocalStreamProxy() throws IOException {
        System.setProperty("http.keepAlive", "true");
        System.setProperty("http.maxConnections", "12");
        this.serverSocket = new ServerSocket(0, 32);
        this.port = this.serverSocket.getLocalPort();

        Thread acceptThread = new Thread(this::acceptLoop, "SibaoStreamProxy-Accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    public int getPort() {
        return port;
    }

    public String getLanStreamUrl(String key, String lanIp) {
        if (key == null || key.isEmpty() || lanIp == null || lanIp.isEmpty()) return "";
        StreamEntry entry = streams.get(key);
        if (entry == null || entry.totalSize <= 0) return "";
        String encodedKey;
        try {
            encodedKey = URLEncoder.encode(key, "UTF-8");
        } catch (Exception e) {
            encodedKey = key;
        }
        return "http://" + lanIp + ":" + port + "/stream.mp4?key=" + encodedKey + "&token=" + lanToken + "&t=" + entry.updatedAtMs;
    }

    /**
     * 注册标准化 UTF-8 SRT 外挂字幕供局域网电视 DLNA 拉取，同时绑定到对应视频流的 CaptionInfo.sec 响应头。
     * 传空内容表示清除该剧集的投屏外挂字幕。
     */
    public String registerSubtitle(String key, String srtContent, String lanIp) {
        if (key == null || key.isEmpty()) return "";
        if (srtContent == null || srtContent.trim().isEmpty()) {
            subtitles.remove(key);
            streamSubtitleUrls.remove(key);
            return "";
        }
        byte[] bytes = srtContent.getBytes(StandardCharsets.UTF_8);
        subtitles.put(key, bytes);
        if (lanIp == null || lanIp.isEmpty()) return "";
        String encodedKey;
        try {
            encodedKey = URLEncoder.encode(key, "UTF-8");
        } catch (Exception e) {
            encodedKey = key;
        }
        String subUrl = "http://" + lanIp + ":" + port + "/subtitle.srt?key=" + encodedKey
            + "&token=" + lanToken + "&t=" + System.currentTimeMillis();
        streamSubtitleUrls.put(key, subUrl);
        return subUrl;
    }

    public PreparedResult prepareStream(String key, String upstreamUrl, long knownTotalSize, boolean warmup) {
        long totalSize = knownTotalSize;
        String contentType = "video/mp4";

        if (totalSize <= 0) {
            ProbeInfo info = probeUpstream(upstreamUrl);
            totalSize = info.totalSize;
            contentType = info.contentType;
        }
        if (totalSize <= 0) {
            return new PreparedResult(upstreamUrl, 0, contentType);
        }

        long now = System.currentTimeMillis();
        StreamEntry entry = streams.get(key);
        if (entry == null) {
            entry = new StreamEntry(key, upstreamUrl, totalSize, contentType, now);
            streams.put(key, entry);
        } else {
            entry.upstreamUrl = upstreamUrl;
            entry.totalSize = totalSize;
            entry.contentType = contentType;
            entry.updatedAtMs = now;
        }

        if (warmup) {
            final StreamEntry target = entry;
            final long totalChunks = (target.totalSize + CHUNK_SIZE - 1) / CHUNK_SIZE;
            final long epoch = target.activeEpoch.get();
            triggerPrefetchChunk(target, 0, epoch, true);
            if (totalChunks >= 2) {
                triggerPrefetchChunk(target, totalChunks - 1, epoch, true);
            }
            if (totalChunks >= 3) {
                triggerPrefetchChunk(target, totalChunks - 2, epoch, true);
            }
        }

        String encodedKey;
        try {
            encodedKey = URLEncoder.encode(key, "UTF-8");
        } catch (Exception e) {
            encodedKey = key;
        }
        String proxyUrl = "http://127.0.0.1:" + port + "/stream?key=" + encodedKey + "&t=" + now;
        return new PreparedResult(proxyUrl, totalSize, contentType);
    }

    private static final class ProbeInfo {
        final long totalSize;
        final String contentType;

        ProbeInfo(long totalSize, String contentType) {
            this.totalSize = totalSize;
            this.contentType = contentType;
        }
    }

    private ProbeInfo probeUpstream(String url) {
        HttpURLConnection conn = null;
        try {
            conn = openUpstream(url, "bytes=0-0", 12000);
            int code = conn.getResponseCode();
            String ct = conn.getContentType();
            if (ct == null || !ct.toLowerCase().startsWith("video/")) {
                ct = "video/mp4";
            }
            String cr = conn.getHeaderField("Content-Range");
            if (cr != null) {
                Matcher m = CONTENT_RANGE_TOTAL.matcher(cr);
                if (m.find()) {
                    long total = Long.parseLong(m.group(1));
                    if (total > 0) return new ProbeInfo(total, ct);
                }
            }
            if (code == 200) {
                long cl = conn.getContentLengthLong();
                if (cl > 0) return new ProbeInfo(cl, ct);
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return new ProbeInfo(0, "video/mp4");
    }

    private void acceptLoop() {
        while (running.get() && !serverSocket.isClosed()) {
            try {
                final Socket client = serverSocket.accept();
                client.setTcpNoDelay(true);
                client.setSoTimeout(15000);
                clientPool.execute(() -> handleClient(client));
            } catch (IOException e) {
                if (!running.get() || serverSocket.isClosed()) break;
            }
        }
    }

    private void handleClient(Socket client) {
        try {
            InputStream in = client.getInputStream();
            OutputStream out = client.getOutputStream();

            String reqHeader = readHttpHeader(in);
            if (reqHeader == null || reqHeader.isEmpty()) return;

            String[] lines = reqHeader.split("\r\n");
            if (lines.length == 0) return;
            String[] firstParts = lines[0].split(" ");
            if (firstParts.length < 2) return;

            String method = firstParts[0].toUpperCase();
            String target = firstParts[1];

            if ("OPTIONS".equals(method)) {
                writeSimpleResponse(out, "204 No Content", null, 0);
                return;
            }

            // 局域网非回环客户端（电视/投影仪投屏）须携带随机会话 token，防止局域网陌生设备越权访问
            if (client.getInetAddress() != null && !client.getInetAddress().isLoopbackAddress()) {
                String tok = parseQueryParam(target, "token");
                if (!lanToken.equals(tok)) {
                    writeSimpleResponse(out, "403 Forbidden", "text/plain", 0);
                    return;
                }
            }

            String key = parseQueryParam(target, "key");

            // 局域网 DLNA 外挂字幕端点（/subtitle.srt?key=...&token=...）
            if (target.startsWith("/subtitle")) {
                byte[] subBytes = key != null ? subtitles.get(key) : null;
                if (subBytes == null || subBytes.length == 0) {
                    writeSimpleResponse(out, "404 Not Found", "text/plain", 0);
                    return;
                }
                String h = "HTTP/1.1 200 OK\r\n"
                    + "Content-Type: text/srt; charset=utf-8\r\n"
                    + "Content-Length: " + subBytes.length + "\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Cache-Control: no-store\r\n"
                    + "Connection: close\r\n\r\n";
                out.write(h.getBytes(StandardCharsets.US_ASCII));
                if (!"HEAD".equals(method)) {
                    out.write(subBytes);
                }
                out.flush();
                return;
            }

            StreamEntry entry = key != null ? streams.get(key) : null;
            if (entry == null || entry.totalSize <= 0) {
                writeSimpleResponse(out, "404 Not Found", "text/plain", 0);
                return;
            }

            String rangeHeader = null;
            for (int i = 1; i < lines.length; i++) {
                int idx = lines[i].indexOf(':');
                if (idx <= 0) continue;
                String hName = lines[i].substring(0, idx).trim();
                if ("Range".equalsIgnoreCase(hName)) {
                    rangeHeader = lines[i].substring(idx + 1).trim();
                    break;
                }
            }

            long total = entry.totalSize;
            long start = 0;
            long end = total - 1;
            boolean isRange = false;

            if (rangeHeader != null && !rangeHeader.isEmpty()) {
                Matcher m = RANGE_PATTERN.matcher(rangeHeader);
                if (m.find()) {
                    isRange = true;
                    String sStr = m.group(1);
                    String eStr = m.group(2);
                    if ((sStr == null || sStr.isEmpty()) && eStr != null && !eStr.isEmpty()) {
                        long suffixLen = Long.parseLong(eStr);
                        start = Math.max(0, total - suffixLen);
                        end = total - 1;
                    } else {
                        start = (sStr != null && !sStr.isEmpty()) ? Long.parseLong(sStr) : 0;
                        end = (eStr != null && !eStr.isEmpty()) ? Math.min(Long.parseLong(eStr), total - 1) : (total - 1);
                    }
                }
            }

            if (start < 0 || start >= total || end < start) {
                String h416 = "HTTP/1.1 416 Range Not Satisfiable\r\n"
                    + "Content-Range: bytes */" + total + "\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Connection: close\r\n\r\n";
                out.write(h416.getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return;
            }

            long contentLength = end - start + 1;
            StringBuilder sb = new StringBuilder();
            sb.append(isRange ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
            sb.append("Content-Type: ").append(entry.contentType).append("\r\n");
            sb.append("Accept-Ranges: bytes\r\n");
            if (isRange) {
                sb.append("Content-Range: bytes ").append(start).append("-").append(end).append("/").append(total).append("\r\n");
            }
            sb.append("Content-Length: ").append(contentLength).append("\r\n");
            String subUrl = key != null ? streamSubtitleUrls.get(key) : null;
            if (subUrl != null && !subUrl.isEmpty()) {
                sb.append("CaptionInfo.sec: ").append(subUrl).append("\r\n");
            }
            sb.append("Access-Control-Allow-Origin: *\r\n");
            sb.append("Cache-Control: no-store\r\n");
            sb.append("Connection: close\r\n\r\n");

            out.write(sb.toString().getBytes(StandardCharsets.US_ASCII));
            out.flush();

            if ("HEAD".equals(method)) return;

            long firstChunk = start / CHUNK_SIZE;
            long totalChunks = (total + CHUNK_SIZE - 1) / CHUNK_SIZE;

            long prevChunk = entry.lastChunkIndex.getAndSet(firstChunk);
            boolean isLargeSeek = prevChunk >= 0
                && Math.abs(firstChunk - prevChunk) > 6
                && firstChunk > 1
                && firstChunk < totalChunks - 2;
            long epoch = isLargeSeek ? entry.activeEpoch.incrementAndGet() : entry.activeEpoch.get();

            long pos = start;
            while (pos <= end && running.get()) {
                long chunkIdx = pos / CHUNK_SIZE;
                boolean pin = (chunkIdx == 0) || (chunkIdx >= totalChunks - 2);

                for (int ahead = 1; ahead <= PREFETCH_AHEAD; ahead++) {
                    long targetIdx = chunkIdx + ahead;
                    if (targetIdx < totalChunks && targetIdx * CHUNK_SIZE <= end + (long) PREFETCH_AHEAD * CHUNK_SIZE) {
                        triggerPrefetchChunk(entry, targetIdx, epoch, targetIdx >= totalChunks - 2);
                    }
                }

                byte[] chunkData = getChunk(entry, chunkIdx, epoch, pin, false);
                if (chunkData == null || chunkData.length == 0) {
                    break;
                }

                int offsetInChunk = (int) (pos - chunkIdx * CHUNK_SIZE);
                if (offsetInChunk >= chunkData.length) break;

                int toWrite = (int) Math.min(chunkData.length - offsetInChunk, end - pos + 1);
                out.write(chunkData, offsetInChunk, toWrite);
                pos += toWrite;
            }
            out.flush();
        } catch (IOException ignored) {
            // 播放器拖动进度主动关闭旧 Range 连接，属正常行为
        } catch (Exception ignored) {
        } finally {
            try {
                client.close();
            } catch (IOException ignored) {}
        }
    }

    private void triggerPrefetchChunk(final StreamEntry entry, final long chunkIdx, final long epoch, final boolean pin) {
        final String cacheKey = entry.key + ":" + chunkIdx;
        if (cache.containsKey(cacheKey) || inFlight.containsKey(cacheKey)) return;
        if (!pin && entry.activeEpoch.get() != epoch) return;
        getOrStartChunkTask(entry, chunkIdx, cacheKey, epoch, pin, true);
    }

    private byte[] getChunk(StreamEntry entry, long chunkIdx, long epoch, boolean pin, boolean isPrefetch) {
        String cacheKey = entry.key + ":" + chunkIdx;
        CachedChunk cached = cache.get(cacheKey);
        if (cached != null) {
            cached.lastAccessMs = System.currentTimeMillis();
            if (pin) cached.pinned = true;
            return cached.data;
        }
        Future<byte[]> task = getOrStartChunkTask(entry, chunkIdx, cacheKey, epoch, pin, isPrefetch);
        try {
            return task.get();
        } catch (Exception e) {
            return null;
        }
    }

    private Future<byte[]> getOrStartChunkTask(
        final StreamEntry entry,
        final long chunkIdx,
        final String cacheKey,
        final long epoch,
        final boolean pin,
        final boolean isPrefetch
    ) {
        FutureTask<byte[]> existing = inFlight.get(cacheKey);
        if (existing != null) return existing;

        Callable<byte[]> job = new Callable<byte[]>() {
            @Override
            public byte[] call() {
                try {
                    CachedChunk hit = cache.get(cacheKey);
                    if (hit != null) {
                        hit.lastAccessMs = System.currentTimeMillis();
                        return hit.data;
                    }
                    if (isPrefetch && !pin && entry.activeEpoch.get() != epoch) {
                        return null;
                    }
                    byte[] data = downloadChunkFromUpstream(entry, chunkIdx);
                    if (data != null && data.length > 0) {
                        cache.put(cacheKey, new CachedChunk(cacheKey, data, pin));
                        evictIfNeeded();
                    }
                    return data;
                } finally {
                    inFlight.remove(cacheKey);
                }
            }
        };

        FutureTask<byte[]> created = new FutureTask<>(job);
        FutureTask<byte[]> prev = inFlight.putIfAbsent(cacheKey, created);
        if (prev != null) return prev;
        workerPool.execute(created);
        return created;
    }

    private byte[] downloadChunkFromUpstream(StreamEntry entry, long chunkIdx) {
        long start = chunkIdx * CHUNK_SIZE;
        long end = Math.min(entry.totalSize - 1, start + CHUNK_SIZE - 1);
        if (start > end) return null;
        String rangeVal = "bytes=" + start + "-" + end;

        for (int attempt = 0; attempt < 2; attempt++) {
            HttpURLConnection conn = null;
            try {
                conn = openUpstream(entry.upstreamUrl, rangeVal, 18000);
                int code = conn.getResponseCode();
                if (code != 200 && code != 206) {
                    if (attempt == 0 && code >= 500) continue;
                    return null;
                }
                int expected = (int) (end - start + 1);
                ByteArrayOutputStream bos = new ByteArrayOutputStream(Math.max(16384, expected));
                InputStream is = conn.getInputStream();
                byte[] buf = new byte[32768];
                int n;
                try {
                    while ((n = is.read(buf)) != -1) {
                        bos.write(buf, 0, n);
                    }
                } finally {
                    is.close();
                }
                byte[] bytes = bos.toByteArray();
                if (bytes.length > 0) return bytes;
            } catch (Exception e) {
                if (attempt == 0 && running.get()) {
                    try {
                        Thread.sleep(120L);
                    } catch (InterruptedException ignored) {
                        return null;
                    }
                }
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        return null;
    }

    private HttpURLConnection openUpstream(String url, String rangeHeader, int timeoutMs) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setInstanceFollowRedirects(true);
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(timeoutMs);
        conn.setReadTimeout(timeoutMs);
        conn.setRequestProperty("User-Agent", LoginActivity.DESKTOP_UA);
        conn.setRequestProperty("Accept-Encoding", "identity");
        if (rangeHeader != null) {
            conn.setRequestProperty("Range", rangeHeader);
        }
        try {
            String cookie = CookieManager.getInstance().getCookie(url);
            if (cookie != null && !cookie.isEmpty()) {
                conn.setRequestProperty("Cookie", cookie);
            }
        } catch (Exception ignored) {}
        return conn;
    }

    private void evictIfNeeded() {
        if (cache.size() <= MAX_CACHED_CHUNKS) return;
        List<CachedChunk> unpinned = new ArrayList<>();
        for (CachedChunk c : cache.values()) {
            if (!c.pinned) unpinned.add(c);
        }
        Collections.sort(unpinned, new Comparator<CachedChunk>() {
            @Override
            public int compare(CachedChunk a, CachedChunk b) {
                return Long.compare(a.lastAccessMs, b.lastAccessMs);
            }
        });
        int toRemove = Math.max(8, cache.size() - MAX_CACHED_CHUNKS + 8);
        for (int i = 0; i < unpinned.size() && i < toRemove; i++) {
            cache.remove(unpinned.get(i).cacheKey);
        }
        if (cache.size() > MAX_CACHED_CHUNKS + 12) {
            List<CachedChunk> all = new ArrayList<>(cache.values());
            Collections.sort(all, new Comparator<CachedChunk>() {
                @Override
                public int compare(CachedChunk a, CachedChunk b) {
                    return Long.compare(a.lastAccessMs, b.lastAccessMs);
                }
            });
            int extra = cache.size() - MAX_CACHED_CHUNKS;
            for (int i = 0; i < all.size() && i < extra; i++) {
                cache.remove(all.get(i).cacheKey);
            }
        }
    }

    private static String readHttpHeader(InputStream in) throws IOException {
        byte[] buf = new byte[4096];
        int total = 0;
        while (total < buf.length) {
            int n = in.read(buf, total, buf.length - total);
            if (n <= 0) break;
            total += n;
            String s = new String(buf, 0, total, StandardCharsets.US_ASCII);
            int idx = s.indexOf("\r\n\r\n");
            if (idx >= 0) return s.substring(0, idx);
        }
        return total > 0 ? new String(buf, 0, total, StandardCharsets.US_ASCII) : "";
    }

    private static String parseQueryParam(String target, String paramName) {
        int q = target.indexOf('?');
        if (q < 0) return null;
        String qs = target.substring(q + 1);
        String[] pairs = qs.split("&");
        for (String pair : pairs) {
            int eq = pair.indexOf('=');
            if (eq <= 0) continue;
            if (paramName.equalsIgnoreCase(pair.substring(0, eq))) {
                try {
                    return URLDecoder.decode(pair.substring(eq + 1), "UTF-8");
                } catch (Exception e) {
                    return pair.substring(eq + 1);
                }
            }
        }
        return null;
    }

    private static void writeSimpleResponse(OutputStream out, String status, String contentType, long contentLength)
        throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(status).append("\r\n");
        if (contentType != null && !contentType.isEmpty()) {
            sb.append("Content-Type: ").append(contentType).append("\r\n");
        }
        sb.append("Content-Length: ").append(contentLength).append("\r\n");
        sb.append("Access-Control-Allow-Origin: *\r\n");
        sb.append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n");
        sb.append("Access-Control-Allow-Headers: Range\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    public void shutdown() {
        running.set(false);
        try {
            serverSocket.close();
        } catch (IOException ignored) {}
        cache.clear();
        streams.clear();
        clientPool.shutdownNow();
        workerPool.shutdownNow();
    }
}
