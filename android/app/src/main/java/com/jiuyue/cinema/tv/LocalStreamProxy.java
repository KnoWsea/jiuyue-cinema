package com.jiuyue.cinema.tv;

import android.webkit.CookieManager;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Android 端本机 4 MB 连续流式 Range 加速代理（127.0.0.1 随机端口，兼容 API 23+ 投影仪与手机）：
 * - 核心升级（v2.1.2）：
 *   1) 上游 4 MB 连续流式拉取（8 × 512 KB 边下边吐），减少 8 倍 HTTP 请求并消除碎片限流卡顿
 *   2) 智能 MP4 盒布局解析：片头 moov 自动落盘（兼容 3.5h 大 SP 16 MB）；非 faststart（mdat 在前）从 mdat 头精确算出
 *      尾置 moov 起始字节，单次连续流直达拉取并持久化落盘，二次/预热打开 < 1ms 秒播
 *   3) 前台开播续播点并行预热不误礼让自身；大跨度 Seek（> 3 MB）主动 disconnect() 中断旧 HttpURLConnection，
 *      不再干等 readTimeout 堵死前台线程池
 */
public final class LocalStreamProxy {

    public static final int CHUNK_SIZE = 512 * 1024;               // 512 KB
    public static final int PREFERRED_PORT = 19847;                // 手机无线遥控优先固定端口（占用时自动退回随机端口）
    private static final int FETCH_SPAN_CHUNKS = 8;                // 每次上游流式拉取 4 MB（8 片）
    private static final int WARM_SPAN_CHUNKS = 8;
    private static final int PREFETCH_TRIGGER_AHEAD = 4;           // 前方 <= 2 MB 时触发下一 4 MB 流
    private static final int MAX_CACHED_CHUNKS = 64;               // 32 MB RAM 上限（投影仪安全不 OOM）
    private static final int MAX_HEAD_AUTO_PERSIST_CHUNKS = 20;    // 播放自动落盘前 10 MB
    private static final int MAX_MOOV_PERSIST_CHUNKS = 48;         // 最多落盘 24 MB moov（100% 罩住全库最大 23.09 MB 超长 SP）
    private static final long MAX_TAIL_MOOV_DETECT_BYTES = 32L * 1024L * 1024L;
    private static final long MAX_DISK_CACHE_BYTES = 300L * 1024L * 1024L;
    private static final int MAX_DISK_CACHE_FILES = 800;
    private static final long DISK_LRU_TOUCH_MS = 10L * 60L * 1000L;
    private static final int[] FG_STALL_TIMEOUTS_MS = new int[] { 2200, 4500, 7500, 9500 };
    private static final int[] WARM_STALL_TIMEOUTS_MS = new int[] { 3200, 6000 };
    private static final int[] HTTP_5XX_BACKOFF_MS = new int[] { 320, 750, 1400 };

    private static final class Mp4Layout {
        final long moovEndByte;
        final long tailMoovStartByte;
        final long mdatStartByte;
        final long mdatEndByte;

        Mp4Layout(long moovEndByte, long tailMoovStartByte, long mdatStartByte, long mdatEndByte) {
            this.moovEndByte = moovEndByte;
            this.tailMoovStartByte = tailMoovStartByte;
            this.mdatStartByte = mdatStartByte;
            this.mdatEndByte = mdatEndByte;
        }
    }

    private static final Pattern RANGE_PATTERN = Pattern.compile("bytes=(\\d*)-(\\d*)", Pattern.CASE_INSENSITIVE);
    private static final Pattern CONTENT_RANGE_TOTAL = Pattern.compile("/(\\d+)\\s*$");
    private static final Pattern SAFE_KEY_PATTERN = Pattern.compile("[^a-zA-Z0-9._-]");

    public static final class PreparedResult {
        public final String proxyUrl;
        public final long totalSize;
        public final String contentType;
        public final int cachedHeadChunks;

        public PreparedResult(String proxyUrl, long totalSize, String contentType, int cachedHeadChunks) {
            this.proxyUrl = proxyUrl;
            this.totalSize = totalSize;
            this.contentType = contentType;
            this.cachedHeadChunks = cachedHeadChunks;
        }
    }

    public static final class ChunkCheckResult {
        public final boolean allHit;
        public final int hitCount;
        public final int total;

        public ChunkCheckResult(boolean allHit, int hitCount, int total) {
            this.allHit = allHit;
            this.hitCount = hitCount;
            this.total = total;
        }
    }

    private static final class StreamEntry {
        final String key;
        volatile String upstreamUrl;
        volatile String fileName;
        volatile long totalSize;
        volatile String contentType;
        volatile long updatedAtMs;
        volatile long moovEndByte = 0L;
        volatile long tailMoovStartByte = 0L;
        volatile long mdatStartByte = 0L;
        volatile long mdatEndByte = 0L;
        final AtomicLong activeEpoch = new AtomicLong(0);
        final AtomicLong lastChunkIndex = new AtomicLong(-1);
        final ConcurrentHashMap<HttpURLConnection, Long> activeFgConns = new ConcurrentHashMap<>();

        StreamEntry(String key, String upstreamUrl, String fileName, long totalSize, String contentType, long updatedAtMs) {
            this.key = key;
            this.upstreamUrl = upstreamUrl;
            this.fileName = fileName != null ? fileName : "";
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

    private static final class PendingChunk {
        final long idx;
        final String cacheKey;
        private final CountDownLatch latch = new CountDownLatch(1);
        private volatile byte[] result;

        PendingChunk(long idx, String cacheKey) {
            this.idx = idx;
            this.cacheKey = cacheKey;
        }

        void complete(byte[] data) {
            if (latch.getCount() > 0) {
                this.result = data;
                latch.countDown();
            }
        }

        byte[] awaitResult() {
            try {
                latch.await(25, TimeUnit.SECONDS);
                return result;
            } catch (InterruptedException e) {
                return null;
            }
        }
    }

    public interface RemoteCommandListener {
        void onRemoteCommand(String cmdJson);
    }

    private static final class HttpHead {
        final String header;
        final byte[] leftover;

        HttpHead(String header, byte[] leftover) {
            this.header = header;
            this.leftover = leftover;
        }
    }

    private final ServerSocket serverSocket;
    private final int port;
    private final File diskCacheDir;
    private final String lanToken = UUID.randomUUID().toString().replace("-", "");
    private final AtomicBoolean running = new AtomicBoolean(true);
    private volatile String remotePairCode = "0000";
    private volatile String remoteDeviceName = "四宝投影仪";
    private volatile boolean remoteIsTv = true;
    private volatile String remoteStateJson = "{}";
    private final AtomicLong lastRemoteActiveMs = new AtomicLong(0);
    private volatile RemoteCommandListener remoteListener = null;
    private final ExecutorService clientPool = Executors.newCachedThreadPool();
    // 3 路前台连续 4 MB 流（预留 1 路给快速 Seek/尾置 moov 切换，避免旧连接收尾阻塞）+ 1 路串行后台磁盘热缓存
    private final ExecutorService fgPool = Executors.newFixedThreadPool(3);
    private final ExecutorService warmPool = Executors.newSingleThreadExecutor();
    private final ExecutorService evictPool = Executors.newSingleThreadExecutor();

    private final ConcurrentHashMap<String, StreamEntry> streams = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, CachedChunk> cache = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, PendingChunk> inFlight = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, byte[]> subtitles = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> streamSubtitleUrls = new ConcurrentHashMap<>();

    private final AtomicLong lastActivePlaybackMs = new AtomicLong(0);
    private final AtomicLong lastDiskEvictMs = new AtomicLong(0);
    private final AtomicBoolean diskEvicting = new AtomicBoolean(false);

    public LocalStreamProxy(File diskCacheDir) throws IOException {
        System.setProperty("http.keepAlive", "true");
        System.setProperty("http.maxConnections", "12");
        this.diskCacheDir = diskCacheDir;
        if (this.diskCacheDir != null && !this.diskCacheDir.exists()) {
            this.diskCacheDir.mkdirs();
        }
        ServerSocket ss;
        try {
            ss = new ServerSocket(PREFERRED_PORT, 32);
        } catch (IOException e) {
            ss = new ServerSocket(0, 32);
        }
        this.serverSocket = ss;
        this.port = this.serverSocket.getLocalPort();

        Thread acceptThread = new Thread(this::acceptLoop, "SibaoStreamProxy-Accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    public int getPort() {
        return port;
    }

    public void configureRemote(String pairCode, String deviceName, boolean isTv, RemoteCommandListener listener) {
        if (pairCode != null && !pairCode.trim().isEmpty()) {
            this.remotePairCode = pairCode.trim();
        }
        if (deviceName != null && !deviceName.trim().isEmpty()) {
            this.remoteDeviceName = deviceName.trim();
        }
        this.remoteIsTv = isTv;
        this.remoteListener = listener;
    }

    public void setRemoteStateJson(String json) {
        if (json != null && !json.trim().isEmpty()) {
            this.remoteStateJson = json;
        }
    }

    public long getLastRemoteActiveMs() {
        return lastRemoteActiveMs.get();
    }

    private static boolean isMatroskaMagic(byte[] b) {
        return b != null && b.length >= 4
            && (b[0] & 0xFF) == 0x1A
            && (b[1] & 0xFF) == 0x45
            && (b[2] & 0xFF) == 0xDF
            && (b[3] & 0xFF) == 0xA3;
    }

    private static boolean isMpegTsMagic(byte[] b) {
        if (b == null || b.length < 4) return false;
        if ((b[0] & 0xFF) == 0x47 && (b.length < 189 || (b[188] & 0xFF) == 0x47)) return true;
        if (b.length >= 197 && (b[4] & 0xFF) == 0x47 && (b[196] & 0xFF) == 0x47) return true;
        return false;
    }

    private static String inferContentTypeByExt(String fileName) {
        if (fileName == null || fileName.isEmpty()) return null;
        String low = fileName.trim().toLowerCase(java.util.Locale.ROOT);
        int q = low.indexOf('?');
        if (q >= 0) low = low.substring(0, q);
        if (low.endsWith(".mkv")) return "video/x-matroska";
        if (low.endsWith(".webm")) return "video/webm";
        if (low.endsWith(".ts") || low.endsWith(".m2ts") || low.endsWith(".mts")) return "video/mp2t";
        if (low.endsWith(".avi")) return "video/x-msvideo";
        if (low.endsWith(".flv") || low.endsWith(".f4v")) return "video/x-flv";
        if (low.endsWith(".wmv")) return "video/x-ms-wmv";
        if (low.endsWith(".mov")) return "video/quicktime";
        if (low.endsWith(".mp4") || low.endsWith(".m4v")) return "video/mp4";
        return null;
    }

    private static String inferContentType(String fileName, String upstreamCt, byte[] chunk0) {
        String extCt = inferContentTypeByExt(fileName);
        if (chunk0 != null && chunk0.length >= 4) {
            if (isMatroskaMagic(chunk0)) {
                return "video/webm".equals(extCt) ? "video/webm" : "video/x-matroska";
            }
            if (isMpegTsMagic(chunk0)) {
                return "video/mp2t";
            }
            if (chunk0.length >= 8
                && chunk0[4] == 'f' && chunk0[5] == 't' && chunk0[6] == 'y' && chunk0[7] == 'p') {
                return "video/quicktime".equals(extCt) ? "video/quicktime" : "video/mp4";
            }
            if (chunk0.length >= 12
                && chunk0[0] == 'R' && chunk0[1] == 'I' && chunk0[2] == 'F' && chunk0[3] == 'F'
                && chunk0[8] == 'A' && chunk0[9] == 'V' && chunk0[10] == 'I') {
                return "video/x-msvideo";
            }
            if (chunk0[0] == 'F' && chunk0[1] == 'L' && chunk0[2] == 'V') {
                return "video/x-flv";
            }
        }
        if (extCt != null) return extCt;
        if (upstreamCt != null) {
            String clean = upstreamCt.split(";")[0].trim().toLowerCase(java.util.Locale.ROOT);
            if (clean.startsWith("video/")) return clean;
        }
        return "video/mp4";
    }

    private static Mp4Layout detectMp4Layout(byte[] chunk0, long totalSize) {
        if (chunk0 == null || chunk0.length < 16) return new Mp4Layout(0L, 0L, 0L, 0L);
        if (isMatroskaMagic(chunk0) || isMpegTsMagic(chunk0)) return new Mp4Layout(0L, 0L, 0L, 0L);
        int pos = 0;
        while (pos + 8 <= chunk0.length) {
            long sz32 = ((chunk0[pos] & 0xFFL) << 24)
                | ((chunk0[pos + 1] & 0xFFL) << 16)
                | ((chunk0[pos + 2] & 0xFFL) << 8)
                | (chunk0[pos + 3] & 0xFFL);
            String tag = new String(chunk0, pos + 4, 4, StandardCharsets.US_ASCII);
            if (sz32 == 0L) break;
            long boxSize = sz32;
            if (sz32 == 1L) {
                if (pos + 16 > chunk0.length) break;
                boxSize = 0L;
                for (int i = 0; i < 8; i++) {
                    boxSize = (boxSize << 8) | (chunk0[pos + 8 + i] & 0xFFL);
                }
            }
            if (boxSize < 8L) break;
            if ("moov".equals(tag)) {
                long end = pos + boxSize;
                return new Mp4Layout(end, 0L, end, totalSize);
            }
            if ("mdat".equals(tag)) {
                long mdatStart = pos;
                long mdatEnd = pos + boxSize;
                long tailMoovStart = 0L;
                if (totalSize > 0L && mdatEnd > mdatStart && mdatEnd < totalSize) {
                    long tailLen = totalSize - mdatEnd;
                    if (tailLen > 0L && tailLen <= MAX_TAIL_MOOV_DETECT_BYTES) {
                        tailMoovStart = mdatEnd;
                    }
                }
                return new Mp4Layout(0L, tailMoovStart, mdatStart, mdatEnd);
            }
            if (pos + boxSize > chunk0.length) break;
            pos += (int) boxSize;
        }
        return new Mp4Layout(0L, 0L, 0L, 0L);
    }

    private static void applyMp4Layout(StreamEntry entry, byte[] chunk0) {
        if (chunk0 != null && chunk0.length >= 4) {
            String sniffed = inferContentType(entry.fileName, entry.contentType, chunk0);
            if (sniffed != null && !sniffed.isEmpty()) {
                entry.contentType = sniffed;
            }
        }
        if (entry.moovEndByte > 0L || entry.tailMoovStartByte > 0L) return;
        Mp4Layout layout = detectMp4Layout(chunk0, entry.totalSize);
        if (layout.moovEndByte > 0L) {
            entry.moovEndByte = layout.moovEndByte;
        } else if (layout.tailMoovStartByte > 0L) {
            entry.tailMoovStartByte = layout.tailMoovStartByte;
            entry.mdatStartByte = layout.mdatStartByte;
            entry.mdatEndByte = layout.mdatEndByte;
        } else if (layout.mdatEndByte > 0L) {
            entry.mdatStartByte = layout.mdatStartByte;
            entry.mdatEndByte = layout.mdatEndByte;
        }
    }

    private static boolean isTailMoovChunk(StreamEntry entry, long chunkIdx, long totalChunks) {
        long tailStart = entry.tailMoovStartByte;
        if (tailStart <= 0L) return false;
        long tailStartChunk = tailStart / CHUNK_SIZE;
        long tailEndExcl = Math.min(totalChunks, tailStartChunk + MAX_MOOV_PERSIST_CHUNKS);
        return chunkIdx >= tailStartChunk && chunkIdx < tailEndExcl;
    }

    private static boolean shouldAutoPersistChunk(StreamEntry entry, long chunkIdx, long totalChunks) {
        long moovChunks = entry.moovEndByte > 0L
            ? Math.min(MAX_MOOV_PERSIST_CHUNKS, (entry.moovEndByte + CHUNK_SIZE - 1) / CHUNK_SIZE + 1)
            : MAX_HEAD_AUTO_PERSIST_CHUNKS;
        if (chunkIdx < Math.max(MAX_HEAD_AUTO_PERSIST_CHUNKS, moovChunks)) return true;
        return isTailMoovChunk(entry, chunkIdx, totalChunks);
    }

    private void abortStaleForegroundConnections(final StreamEntry entry, final long newEpoch) {
        if (entry.activeFgConns.isEmpty()) return;
        clientPool.execute(() -> {
            for (java.util.Map.Entry<HttpURLConnection, Long> kv : entry.activeFgConns.entrySet()) {
                Long connEpoch = kv.getValue();
                if (connEpoch != null && connEpoch != newEpoch) {
                    HttpURLConnection c = kv.getKey();
                    entry.activeFgConns.remove(c);
                    try {
                        c.disconnect();
                    } catch (Exception ignored) {}
                }
            }
        });
    }

    public ChunkCheckResult checkCachedChunks(String key, List<Long> chunkIndices) {
        if (key == null || key.trim().isEmpty() || chunkIndices == null || chunkIndices.isEmpty()) {
            return new ChunkCheckResult(false, 0, 0);
        }
        List<Long> checkList = new ArrayList<>(chunkIndices);
        byte[] c0 = tryReadDiskChunk(key, 0L);
        if (c0 != null) {
            StreamEntry existing = streams.get(key);
            long knownSize = existing != null ? existing.totalSize : 0L;
            Mp4Layout layout = detectMp4Layout(c0, knownSize);
            if (layout.moovEndByte > 0L) {
                long moovChunks = Math.min(MAX_MOOV_PERSIST_CHUNKS, (layout.moovEndByte + CHUNK_SIZE - 1) / CHUNK_SIZE);
                for (long i = 0; i < moovChunks; i++) {
                    if (!checkList.contains(i)) checkList.add(i);
                }
            } else if (layout.tailMoovStartByte > 0L && knownSize > 0L) {
                long totalChunks = (knownSize + CHUNK_SIZE - 1) / CHUNK_SIZE;
                long tailStart = layout.tailMoovStartByte / CHUNK_SIZE;
                long tailEnd = Math.min(totalChunks, tailStart + MAX_MOOV_PERSIST_CHUNKS);
                for (long i = tailStart; i < tailEnd; i++) {
                    if (!checkList.contains(i)) checkList.add(i);
                }
            } else if (layout.mdatEndByte > 0L) {
                long tailStart = layout.mdatEndByte / CHUNK_SIZE;
                if (tailStart > 0L && !checkList.contains(tailStart)) checkList.add(tailStart);
            }
        }
        int hits = 0;
        for (Long idxObj : checkList) {
            if (idxObj == null || idxObj < 0) continue;
            long idx = idxObj;
            if (cache.containsKey(key + ":" + idx) || hasDiskChunk(key, idx)) {
                hits++;
            }
        }
        return new ChunkCheckResult(hits == checkList.size(), hits, checkList.size());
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

    public PreparedResult prepareStream(
        String key,
        String upstreamUrl,
        long knownTotalSize,
        boolean warmup,
        int warmupHeadChunks,
        long warmupOffsetBytes,
        int warmupResumeChunks,
        boolean backgroundPriority,
        double warmupResumeRatio
    ) {
        return prepareStream(
            key,
            upstreamUrl,
            knownTotalSize,
            warmup,
            warmupHeadChunks,
            warmupOffsetBytes,
            warmupResumeChunks,
            backgroundPriority,
            warmupResumeRatio,
            null
        );
    }

    public PreparedResult prepareStream(
        String key,
        String upstreamUrl,
        long knownTotalSize,
        boolean warmup,
        int warmupHeadChunks,
        long warmupOffsetBytes,
        int warmupResumeChunks,
        boolean backgroundPriority,
        double warmupResumeRatio,
        String fileName
    ) {
        long totalSize = knownTotalSize;
        String upstreamCt = null;

        if (totalSize <= 0) {
            ProbeInfo info = probeUpstream(upstreamUrl);
            totalSize = info.totalSize;
            upstreamCt = info.contentType;
        }
        byte[] cachedChunk0 = tryReadDiskChunk(key, 0L);
        String contentType = inferContentType(fileName, upstreamCt, cachedChunk0);
        if (totalSize <= 0) {
            return new PreparedResult(upstreamUrl, 0, contentType, 0);
        }

        long now = System.currentTimeMillis();
        StreamEntry entry = streams.get(key);
        if (entry == null) {
            entry = new StreamEntry(key, upstreamUrl, fileName, totalSize, contentType, now);
            streams.put(key, entry);
        } else {
            entry.upstreamUrl = upstreamUrl;
            if (fileName != null && !fileName.trim().isEmpty()) {
                entry.fileName = fileName;
            }
            entry.totalSize = totalSize;
            entry.contentType = inferContentType(entry.fileName, contentType, cachedChunk0);
            entry.updatedAtMs = now;
        }

        if (cachedChunk0 != null && entry.moovEndByte <= 0L && entry.tailMoovStartByte <= 0L) {
            applyMp4Layout(entry, cachedChunk0);
        }

        final long totalChunks = (totalSize + CHUNK_SIZE - 1) / CHUNK_SIZE;
        int cachedHead = 0;
        long checkMax = Math.min(6L, totalChunks);
        for (long i = 0; i < checkMax; i++) {
            if (cache.containsKey(key + ":" + i) || hasDiskChunk(key, i)) cachedHead++;
        }

        boolean wantWarm = warmup || warmupHeadChunks > 0 || warmupResumeChunks > 0 || warmupResumeRatio > 0.0;
        if (wantWarm) {
            final StreamEntry targetEntry = entry;
            final long epoch = targetEntry.activeEpoch.get();
            // 仅真正的后台调度走礼让通道；用户主动点播（backgroundPriority=false）走前台通道，避免续播点预热礼让自身
            // 前台编排放在 clientPool（仅调度与等待，实际拉流仍受 fgPool(3) 严格限流），彻底杜绝线程池等待死锁
            final boolean useDiskWarmLane = backgroundPriority;
            ExecutorService warmExec = useDiskWarmLane ? warmPool : clientPool;
            warmExec.execute(() -> runSmartWarmupPlan(
                targetEntry,
                totalChunks,
                epoch,
                warmupHeadChunks,
                warmupOffsetBytes,
                warmupResumeChunks,
                warmupResumeRatio,
                useDiskWarmLane
            ));
        }

        String encodedKey;
        try {
            encodedKey = URLEncoder.encode(key, "UTF-8");
        } catch (Exception e) {
            encodedKey = key;
        }
        String proxyUrl = "http://127.0.0.1:" + port + "/stream?key=" + encodedKey + "&t=" + now;
        return new PreparedResult(proxyUrl, totalSize, contentType, cachedHead);
    }

    private boolean shouldYieldWarmup(StreamEntry entry, long epoch, boolean diskWarmLane) {
        if (diskWarmLane) {
            return System.currentTimeMillis() - lastActivePlaybackMs.get() < 5000L;
        }
        return entry.activeEpoch.get() != epoch;
    }

    private boolean shouldYieldWarmup(boolean diskWarmLane) {
        return diskWarmLane && (System.currentTimeMillis() - lastActivePlaybackMs.get() < 5000L);
    }

    private void runSmartWarmupPlan(
        StreamEntry entry,
        long totalChunks,
        long epoch,
        int warmupHeadChunks,
        long warmupOffsetBytes,
        int warmupResumeChunks,
        double warmupResumeRatio,
        boolean diskWarmLane
    ) {
        if (!running.get() || shouldYieldWarmup(entry, epoch, diskWarmLane)) return;

        int initialHeadSpan = warmupHeadChunks > 0
            ? Math.min(WARM_SPAN_CHUNKS, warmupHeadChunks)
            : FETCH_SPAN_CHUNKS;
        ensureRangeCachedSync(entry, 0L, Math.min(totalChunks, initialHeadSpan), epoch, diskWarmLane);
        if (!running.get() || shouldYieldWarmup(entry, epoch, diskWarmLane)) return;

        if (entry.moovEndByte <= 0L && entry.tailMoovStartByte <= 0L) {
            byte[] c0 = tryReadDiskChunk(entry.key, 0L);
            if (c0 == null) {
                PendingChunk c0Slot = inFlight.get(entry.key + ":0");
                if (c0Slot != null) {
                    c0 = c0Slot.awaitResult();
                }
            }
            if (c0 != null) applyMp4Layout(entry, c0);
        }
        if (!running.get() || shouldYieldWarmup(entry, epoch, diskWarmLane)) return;

        long moovEnd = entry.moovEndByte;
        long moovNeedChunks = moovEnd > 0L
            ? Math.min(MAX_MOOV_PERSIST_CHUNKS, (moovEnd + CHUNK_SIZE - 1) / CHUNK_SIZE + 1)
            : 4L;
        long targetHeadChunks = Math.min(totalChunks, Math.max(moovNeedChunks, warmupHeadChunks));
        if (targetHeadChunks > initialHeadSpan) {
            ensureRangeCachedSync(entry, initialHeadSpan, targetHeadChunks, epoch, diskWarmLane);
        }
        if (!running.get() || shouldYieldWarmup(entry, epoch, diskWarmLane)) return;

        // 非 faststart（mdat 在前）：按精确偏移一次性连续拉取并落盘尾置 moov
        if (entry.tailMoovStartByte > 0L) {
            long tailStartChunk = Math.max(0L, Math.min(totalChunks - 1, entry.tailMoovStartByte / CHUNK_SIZE));
            long tailEndExcl = Math.min(totalChunks, tailStartChunk + MAX_MOOV_PERSIST_CHUNKS);
            ensureRangeCachedSync(entry, tailStartChunk, tailEndExcl, epoch, diskWarmLane);
            if (!running.get() || shouldYieldWarmup(entry, epoch, diskWarmLane)) return;
        }

        long resumeByte = 0L;
        if (warmupResumeRatio > 0.0001 && warmupResumeRatio < 0.99) {
            if (entry.tailMoovStartByte > 0L && entry.mdatEndByte > entry.mdatStartByte) {
                resumeByte = entry.mdatStartByte + (long) ((entry.mdatEndByte - entry.mdatStartByte) * warmupResumeRatio);
            } else if (entry.totalSize > moovEnd) {
                resumeByte = moovEnd + (long) ((entry.totalSize - moovEnd) * warmupResumeRatio);
            }
        } else if (warmupOffsetBytes > 0L) {
            if (entry.tailMoovStartByte > 0L && entry.mdatEndByte > entry.mdatStartByte) {
                resumeByte = Math.min(entry.mdatEndByte - 1, entry.mdatStartByte + warmupOffsetBytes);
            } else {
                resumeByte = Math.max(moovEnd, warmupOffsetBytes + moovEnd);
            }
        }

        if (resumeByte > 0L && warmupResumeChunks > 0) {
            long startChunk = Math.max(0L, Math.min(totalChunks - 1, resumeByte / CHUNK_SIZE));
            int span = Math.max(4, Math.min(20, warmupResumeChunks));
            long endChunkExcl = Math.min(totalChunks, startChunk + span);
            if (startChunk > targetHeadChunks && startChunk - targetHeadChunks <= 10) {
                startChunk = targetHeadChunks;
            }
            ensureRangeCachedSync(entry, startChunk, endChunkExcl, epoch, diskWarmLane);
        }
    }

    private void ensureRangeCachedSync(
        StreamEntry entry,
        long startChunk,
        long endChunkExcl,
        long epoch,
        boolean diskWarmLane
    ) {
        long cur = startChunk;
        while (cur < endChunkExcl && running.get()) {
            if (shouldYieldWarmup(entry, epoch, diskWarmLane)) return;
            if (cache.containsKey(entry.key + ":" + cur) || hasDiskChunk(entry.key, cur)) {
                cur++;
                continue;
            }
            long spanEnd = Math.min(endChunkExcl, cur + WARM_SPAN_CHUNKS);
            for (long k = cur + 1; k < spanEnd; k++) {
                if (cache.containsKey(entry.key + ":" + k) || hasDiskChunk(entry.key, k)) {
                    spanEnd = k;
                    break;
                }
            }
            int count = (int) (spanEnd - cur);
            List<PendingChunk> pending = registerSpan(entry, cur, count);
            if (!pending.isEmpty()) {
                if (diskWarmLane) {
                    runRegisteredSpan(entry, pending, epoch, true, true);
                } else {
                    final List<PendingChunk> batch = pending;
                    fgPool.execute(() -> runRegisteredSpan(entry, batch, epoch, false, true));
                    batch.get(batch.size() - 1).awaitResult();
                }
            }
            cur = spanEnd;
        }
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
        for (int attempt = 0; attempt < 3; attempt++) {
            HttpURLConnection conn = null;
            try {
                conn = openUpstream(url, "bytes=0-0", attempt == 0 ? 4500 : 8000);
                if (attempt >= 1) {
                    conn.setRequestProperty("Connection", "close");
                }
                int code = conn.getResponseCode();
                if ((code >= 500 || code == 429) && attempt < 2) {
                    Thread.sleep(350L * (attempt + 1));
                    continue;
                }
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

            HttpHead head = readHttpHead(in);
            if (head == null || head.header == null || head.header.isEmpty()) return;
            String reqHeader = head.header;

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

            // 手机局域网无线遥控器端点（/remote/ping 开放自动发现，/remote/state & /remote/cmd 必须校验 4 位配对码）
            if (target.startsWith("/remote/")) {
                handleRemoteEndpoint(method, target, lines, in, head.leftover, out);
                return;
            }

            if (client.getInetAddress() != null && !client.getInetAddress().isLoopbackAddress()) {
                String tok = parseQueryParam(target, "token");
                if (!lanToken.equals(tok)) {
                    writeSimpleResponse(out, "403 Forbidden", "text/plain", 0);
                    return;
                }
            }

            String key = parseQueryParam(target, "key");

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
            boolean isTailMoovRead = isTailMoovChunk(entry, firstChunk, totalChunks);
            boolean isLargeSeek = prevChunk >= 0
                && Math.abs(firstChunk - prevChunk) > 6
                && firstChunk > 1
                && firstChunk < totalChunks - 2
                && !isTailMoovRead;
            long epoch;
            if (isLargeSeek) {
                epoch = entry.activeEpoch.incrementAndGet();
                abortStaleForegroundConnections(entry, epoch);
            } else {
                epoch = entry.activeEpoch.get();
            }

            long pos = start;
            while (pos <= end && running.get()) {
                lastActivePlaybackMs.set(System.currentTimeMillis());
                long chunkIdx = pos / CHUNK_SIZE;
                boolean pin = (chunkIdx < 2) || (chunkIdx >= totalChunks - 2) || isTailMoovChunk(entry, chunkIdx, totalChunks);
                boolean persistHead = shouldAutoPersistChunk(entry, chunkIdx, totalChunks);

                // 距离未缓存区 <= 2 MB 时触发下一段 4 MB 连续预读流
                long lookAhead = chunkIdx + PREFETCH_TRIGGER_AHEAD;
                if (lookAhead < totalChunks && lookAhead * CHUNK_SIZE <= end) {
                    String aheadKey = entry.key + ":" + lookAhead;
                    if (!cache.containsKey(aheadKey) && !inFlight.containsKey(aheadKey) && !hasDiskChunk(entry.key, lookAhead)) {
                        int aheadSpan = (int) Math.min(FETCH_SPAN_CHUNKS, totalChunks - lookAhead);
                        boolean aheadPersist = shouldAutoPersistChunk(entry, lookAhead, totalChunks);
                        startStreamingSpan(entry, lookAhead, aheadSpan, epoch, false, aheadPersist);
                    }
                }

                byte[] chunkData = getChunkForeground(entry, chunkIdx, totalChunks, epoch, pin, persistHead);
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
        } catch (Exception ignored) {
        } finally {
            try { client.close(); } catch (IOException ignored) {}
        }
    }

    private byte[] getChunkForeground(
        StreamEntry entry,
        long chunkIdx,
        long totalChunks,
        long epoch,
        boolean pin,
        boolean persistToDisk
    ) {
        String cacheKey = entry.key + ":" + chunkIdx;
        CachedChunk cached = cache.get(cacheKey);
        if (cached != null) {
            cached.lastAccessMs = System.currentTimeMillis();
            if (pin) cached.pinned = true;
            return cached.data;
        }

        byte[] diskBytes = tryReadDiskChunk(entry.key, chunkIdx);
        if (diskBytes != null && diskBytes.length > 0) {
            if (chunkIdx == 0L && entry.moovEndByte <= 0L && entry.tailMoovStartByte <= 0L) {
                applyMp4Layout(entry, diskBytes);
            }
            cache.put(cacheKey, new CachedChunk(cacheKey, diskBytes, pin));
            evictIfNeeded();
            return diskBytes;
        }

        PendingChunk slot = inFlight.get(cacheKey);
        if (slot == null) {
            int maxSpan = (int) Math.min(FETCH_SPAN_CHUNKS, totalChunks - chunkIdx);
            int span = 1;
            for (int i = 1; i < maxSpan; i++) {
                long c = chunkIdx + i;
                String ck = entry.key + ":" + c;
                if (cache.containsKey(ck) || inFlight.containsKey(ck) || hasDiskChunk(entry.key, c)) break;
                span++;
            }
            slot = startStreamingSpan(entry, chunkIdx, span, epoch, false, persistToDisk);
            if (slot == null) {
                slot = inFlight.get(cacheKey);
            }
        }
        if (slot != null) {
            return slot.awaitResult();
        }
        CachedChunk hitNow = cache.get(cacheKey);
        return hitNow != null ? hitNow.data : tryReadDiskChunk(entry.key, chunkIdx);
    }

    private List<PendingChunk> registerSpan(StreamEntry entry, long startChunk, int spanCount) {
        List<PendingChunk> list = new ArrayList<>(Math.max(1, spanCount));
        for (int i = 0; i < spanCount; i++) {
            long idx = startChunk + i;
            String ck = entry.key + ":" + idx;
            if (cache.containsKey(ck) || hasDiskChunk(entry.key, idx)) continue;
            PendingChunk pc = new PendingChunk(idx, ck);
            if (inFlight.putIfAbsent(ck, pc) == null) {
                list.add(pc);
            } else if (!list.isEmpty()) {
                break;
            }
        }
        return list;
    }

    private PendingChunk startStreamingSpan(
        final StreamEntry entry,
        final long startChunk,
        final int spanCount,
        final long epoch,
        final boolean isDiskWarmup,
        final boolean persistToDisk
    ) {
        if (spanCount <= 0 || !running.get()) return null;
        final List<PendingChunk> list = registerSpan(entry, startChunk, spanCount);
        if (list.isEmpty()) return null;
        PendingChunk first = (list.get(0).idx == startChunk) ? list.get(0) : null;
        ExecutorService pool = isDiskWarmup ? warmPool : fgPool;
        pool.execute(() -> runRegisteredSpan(entry, list, epoch, isDiskWarmup, persistToDisk));
        return first;
    }

    private void runRegisteredSpan(
        StreamEntry entry,
        List<PendingChunk> list,
        long epoch,
        boolean isDiskWarmup,
        boolean persistToDisk
    ) {
        try {
            int nextPos = 0;
            int[] timeouts = isDiskWarmup ? WARM_STALL_TIMEOUTS_MS : FG_STALL_TIMEOUTS_MS;
            int maxAttempts = timeouts.length;
            int attempt = 0;
            boolean forceFreshConn = false;

            while (nextPos < list.size() && attempt < maxAttempts && running.get()) {
                if (!isDiskWarmup && entry.activeEpoch.get() != epoch) break;
                if (shouldYieldWarmup(isDiskWarmup)) break;

                long segStartChunk = list.get(nextPos).idx;
                long segEndChunk = list.get(list.size() - 1).idx;
                long rangeStart = segStartChunk * CHUNK_SIZE;
                long rangeEnd = Math.min(entry.totalSize - 1, (segEndChunk + 1) * CHUNK_SIZE - 1);
                if (rangeStart > rangeEnd) break;

                int stallMs = timeouts[Math.min(attempt, timeouts.length - 1)];
                boolean progressed = false;
                HttpURLConnection conn = null;

                try {
                    conn = openUpstream(entry.upstreamUrl, "bytes=" + rangeStart + "-" + rangeEnd, stallMs);
                    if (!isDiskWarmup) {
                        entry.activeFgConns.put(conn, epoch);
                        if (entry.activeEpoch.get() != epoch) {
                            break;
                        }
                    }
                    // 正常保持 Keep-Alive 吃满吞吐；遇天翼 OBS 503/5xx 或第 2 次以上重试立刻强制换新连接绕过坏节点
                    if (forceFreshConn || attempt >= 2) {
                        conn.setRequestProperty("Connection", "close");
                    }
                    int code = conn.getResponseCode();
                    if (code != 200 && code != 206) {
                        if (attempt < maxAttempts - 1 && (code >= 500 || code == 429)) {
                            int delayMs = HTTP_5XX_BACKOFF_MS[Math.min(attempt, HTTP_5XX_BACKOFF_MS.length - 1)];
                            forceFreshConn = true;
                            attempt++;
                            Thread.sleep(delayMs);
                            continue;
                        }
                        break;
                    }
                    forceFreshConn = false;

                    InputStream is = conn.getInputStream();
                    byte[] ioBuf = new byte[65536];
                    long curChunk = segStartChunk;
                    int expectedLen = (int) Math.min(CHUNK_SIZE, entry.totalSize - curChunk * CHUNK_SIZE);
                    byte[] chunkBuf = new byte[expectedLen];
                    int filled = 0;

                    try {
                        while (nextPos < list.size() && running.get()) {
                            if (!isDiskWarmup && entry.activeEpoch.get() != epoch) break;
                            int n = is.read(ioBuf);
                            if (n <= 0) break;

                            int off = 0;
                            while (off < n && nextPos < list.size()) {
                                int need = expectedLen - filled;
                                int take = Math.min(need, n - off);
                                System.arraycopy(ioBuf, off, chunkBuf, filled, take);
                                filled += take;
                                off += take;

                                if (filled == expectedLen) {
                                    PendingChunk pc = list.get(nextPos);
                                    completeChunk(entry, pc, chunkBuf, isDiskWarmup, persistToDisk);
                                    nextPos++;
                                    progressed = true;
                                    attempt = 0;

                                    if (nextPos < list.size()) {
                                        curChunk = list.get(nextPos).idx;
                                        expectedLen = (int) Math.min(CHUNK_SIZE, entry.totalSize - curChunk * CHUNK_SIZE);
                                        chunkBuf = new byte[expectedLen];
                                        filled = 0;
                                    }
                                }
                            }
                        }
                    } finally {
                        try { is.close(); } catch (IOException ignored) {}
                    }

                    if (nextPos < list.size() && filled > 0 && filled == expectedLen) {
                        PendingChunk pc = list.get(nextPos);
                        completeChunk(entry, pc, chunkBuf, isDiskWarmup, persistToDisk);
                        nextPos++;
                    } else if (nextPos < list.size() && !progressed) {
                        attempt++;
                    }
                } catch (Exception e) {
                    if (!isDiskWarmup && entry.activeEpoch.get() != epoch) {
                        break;
                    }
                    attempt++;
                    if (attempt < maxAttempts && running.get()) {
                        try { Thread.sleep(100L * attempt); } catch (InterruptedException ignored) { break; }
                    }
                } finally {
                    if (conn != null) {
                        entry.activeFgConns.remove(conn);
                        conn.disconnect();
                    }
                }
            }
        } finally {
            for (PendingChunk pc : list) {
                pc.complete(null);
                inFlight.remove(pc.cacheKey);
            }
        }
    }

    private void completeChunk(
        final StreamEntry entry,
        PendingChunk pc,
        byte[] data,
        boolean isDiskWarmup,
        boolean persistToDisk
    ) {
        final long totalChunks = entry.totalSize > 0L ? (entry.totalSize + CHUNK_SIZE - 1) / CHUNK_SIZE : 0L;
        boolean newlyDetectedTailMoov = false;
        if (pc.idx == 0L) {
            applyMp4Layout(entry, data);
            newlyDetectedTailMoov = entry.tailMoovStartByte > 0L;
        }
        boolean shouldPersist = persistToDisk || (totalChunks > 0L && shouldAutoPersistChunk(entry, pc.idx, totalChunks));
        if (shouldPersist) {
            writeDiskChunkSafe(entry.key, pc.idx, data);
        }
        boolean isTailMoov = totalChunks > 0L && isTailMoovChunk(entry, pc.idx, totalChunks);
        if (!isDiskWarmup || pc.idx < 4 || isTailMoov) {
            cache.put(pc.cacheKey, new CachedChunk(pc.cacheKey, data, pc.idx < 2 || isTailMoov));
            evictIfNeeded();
        }
        pc.complete(data);

        // 冷打开非 faststart 老视频时，收到第 0 片的瞬间即并行按精确偏移预拉尾置 moov 并落盘，省掉播放器多轮片尾试探
        if (!isDiskWarmup && newlyDetectedTailMoov && totalChunks > 0L) {
            final long tailStartChunk = Math.max(0L, Math.min(totalChunks - 1, entry.tailMoovStartByte / CHUNK_SIZE));
            final long tailEndExcl = Math.min(totalChunks, tailStartChunk + MAX_MOOV_PERSIST_CHUNKS);
            String firstTailKey = entry.key + ":" + tailStartChunk;
            if (!cache.containsKey(firstTailKey) && !inFlight.containsKey(firstTailKey) && !hasDiskChunk(entry.key, tailStartChunk)) {
                final long capturedEpoch = entry.activeEpoch.get();
                clientPool.execute(() -> ensureRangeCachedSync(entry, tailStartChunk, tailEndExcl, capturedEpoch, false));
            }
        }
    }

    private HttpURLConnection openUpstream(String url, String rangeHeader, int timeoutMs) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setInstanceFollowRedirects(true);
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(Math.min(timeoutMs, 4500));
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

    private File getDiskChunkFile(String key, long chunkIdx) {
        if (diskCacheDir == null) return null;
        String safe = SAFE_KEY_PATTERN.matcher(key).replaceAll("_");
        if (safe.length() > 64) safe = safe.substring(0, 64);
        return new File(diskCacheDir, safe + "_" + chunkIdx + ".chk");
    }

    private boolean hasDiskChunk(String key, long chunkIdx) {
        try {
            File f = getDiskChunkFile(key, chunkIdx);
            return f != null && f.exists() && f.length() > 0;
        } catch (Exception ignored) {
            return false;
        }
    }

    private byte[] tryReadDiskChunk(String key, long chunkIdx) {
        File f = getDiskChunkFile(key, chunkIdx);
        if (f == null || !f.exists()) return null;
        long len = f.length();
        if (len <= 0 || len > CHUNK_SIZE + 4096) return null;
        try (FileInputStream fis = new FileInputStream(f)) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream((int) len);
            byte[] buf = new byte[32768];
            int n;
            while ((n = fis.read(buf)) != -1) {
                bos.write(buf, 0, n);
            }
            long now = System.currentTimeMillis();
            if (now - f.lastModified() > DISK_LRU_TOUCH_MS) {
                f.setLastModified(now);
            }
            return bos.toByteArray();
        } catch (Exception ignored) {
            return null;
        }
    }

    private void writeDiskChunkSafe(String key, long chunkIdx, byte[] data) {
        File dst = getDiskChunkFile(key, chunkIdx);
        if (dst == null || data == null || data.length == 0) return;
        File tmp = new File(dst.getParentFile(), dst.getName() + "." + Thread.currentThread().getId() + ".tmp");
        try {
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(data);
            }
            if (dst.exists()) dst.delete();
            if (!tmp.renameTo(dst)) {
                tmp.delete();
            } else {
                scheduleDiskEvict();
            }
        } catch (Exception ignored) {
            try { tmp.delete(); } catch (Exception ignored2) {}
        }
    }

    private void scheduleDiskEvict() {
        if (diskCacheDir == null) return;
        long now = System.currentTimeMillis();
        if (now - lastDiskEvictMs.get() < 30000L) return;
        if (!diskEvicting.compareAndSet(false, true)) return;
        lastDiskEvictMs.set(now);
        evictPool.execute(() -> {
            try {
                File[] files = diskCacheDir.listFiles((dir, name) -> name.endsWith(".chk"));
                if (files == null || files.length == 0) return;
                long totalBytes = 0;
                for (File f : files) totalBytes += f.length();
                if (totalBytes <= MAX_DISK_CACHE_BYTES && files.length <= MAX_DISK_CACHE_FILES) return;

                Arrays.sort(files, Comparator.comparingLong(File::lastModified));
                int remaining = files.length;
                long targetBytes = (long) (MAX_DISK_CACHE_BYTES * 0.82);
                int targetFiles = (int) (MAX_DISK_CACHE_FILES * 0.85);
                for (File f : files) {
                    if (totalBytes <= targetBytes && remaining <= targetFiles) break;
                    long len = f.length();
                    if (f.delete()) {
                        totalBytes -= len;
                        remaining--;
                    }
                }
            } catch (Exception ignored) {
            } finally {
                diskEvicting.set(false);
            }
        });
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

    private void handleRemoteEndpoint(
        String method,
        String target,
        String[] lines,
        InputStream in,
        byte[] leftover,
        OutputStream out
    ) throws IOException {
        if (target.startsWith("/remote/ping")) {
            String escapedDev = remoteDeviceName.replace("\\", "\\\\").replace("\"", "\\\"");
            String body = "{\"app\":\"sibao-cinema\",\"device\":\"" + escapedDev + "\",\"isTv\":" + remoteIsTv
                + ",\"port\":" + port + ",\"ts\":" + System.currentTimeMillis() + "}";
            writeJsonResponse(out, "200 OK", body);
            return;
        }

        String code = parseQueryParam(target, "code");
        if (code == null || !remotePairCode.equals(code.trim())) {
            writeJsonResponse(out, "403 Forbidden", "{\"ok\":false,\"error\":\"配对码不正确\"}");
            return;
        }

        lastRemoteActiveMs.set(System.currentTimeMillis());

        if (target.startsWith("/remote/state")) {
            String snap = remoteStateJson;
            if (snap == null || snap.trim().isEmpty()) snap = "{}";
            writeJsonResponse(out, "200 OK", snap);
            return;
        }

        if (target.startsWith("/remote/cmd") && "POST".equals(method)) {
            int contentLen = 0;
            for (int i = 1; i < lines.length; i++) {
                int idx = lines[i].indexOf(':');
                if (idx <= 0) continue;
                String hName = lines[i].substring(0, idx).trim();
                if ("Content-Length".equalsIgnoreCase(hName)) {
                    try {
                        contentLen = Math.min(32768, Math.max(0, Integer.parseInt(lines[i].substring(idx + 1).trim())));
                    } catch (Exception ignored) {}
                    break;
                }
            }
            byte[] bodyBytes = readFixedBody(in, leftover, contentLen);
            final String bodyStr = new String(bodyBytes, StandardCharsets.UTF_8).trim();
            final RemoteCommandListener l = remoteListener;
            if (l != null && !bodyStr.isEmpty()) {
                clientPool.execute(() -> {
                    try {
                        l.onRemoteCommand(bodyStr);
                    } catch (Exception ignored) {}
                });
            }
            writeJsonResponse(out, "200 OK", "{\"ok\":true}");
            return;
        }

        writeJsonResponse(out, "404 Not Found", "{\"ok\":false,\"error\":\"unknown endpoint\"}");
    }

    private static HttpHead readHttpHead(InputStream in) throws IOException {
        byte[] buf = new byte[8192];
        int total = 0;
        while (total < buf.length) {
            int n = in.read(buf, total, buf.length - total);
            if (n <= 0) break;
            total += n;
            for (int i = Math.max(0, total - n - 3); i <= total - 4; i++) {
                if (buf[i] == '\r' && buf[i + 1] == '\n' && buf[i + 2] == '\r' && buf[i + 3] == '\n') {
                    String hdr = new String(buf, 0, i, StandardCharsets.US_ASCII);
                    int bodyStart = i + 4;
                    int leftLen = total - bodyStart;
                    byte[] left = leftLen > 0 ? Arrays.copyOfRange(buf, bodyStart, total) : new byte[0];
                    return new HttpHead(hdr, left);
                }
            }
        }
        return total > 0 ? new HttpHead(new String(buf, 0, total, StandardCharsets.US_ASCII), new byte[0]) : null;
    }

    private static byte[] readFixedBody(InputStream in, byte[] leftover, int contentLength) throws IOException {
        if (contentLength <= 0) return new byte[0];
        ByteArrayOutputStream bos = new ByteArrayOutputStream(contentLength);
        if (leftover != null && leftover.length > 0) {
            int take = Math.min(leftover.length, contentLength);
            bos.write(leftover, 0, take);
        }
        byte[] tmp = new byte[4096];
        while (bos.size() < contentLength) {
            int need = Math.min(tmp.length, contentLength - bos.size());
            int n = in.read(tmp, 0, need);
            if (n <= 0) break;
            bos.write(tmp, 0, n);
        }
        return bos.toByteArray();
    }

    private static void writeJsonResponse(OutputStream out, String status, String json) throws IOException {
        byte[] bytes = (json != null ? json : "{}").getBytes(StandardCharsets.UTF_8);
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(status).append("\r\n");
        sb.append("Content-Type: application/json; charset=utf-8\r\n");
        sb.append("Content-Length: ").append(bytes.length).append("\r\n");
        sb.append("Access-Control-Allow-Origin: *\r\n");
        sb.append("Access-Control-Allow-Methods: GET, POST, HEAD, OPTIONS\r\n");
        sb.append("Access-Control-Allow-Headers: Range, Content-Type\r\n");
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.US_ASCII));
        out.write(bytes);
        out.flush();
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
        sb.append("Access-Control-Allow-Methods: GET, POST, HEAD, OPTIONS\r\n");
        sb.append("Access-Control-Allow-Headers: Range, Content-Type\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    public void shutdown() {
        running.set(false);
        try { serverSocket.close(); } catch (IOException ignored) {}
        cache.clear();
        streams.clear();
        clientPool.shutdownNow();
        fgPool.shutdownNow();
        warmPool.shutdownNow();
        evictPool.shutdownNow();
    }
}
