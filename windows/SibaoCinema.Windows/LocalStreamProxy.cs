using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;

namespace SibaoCinema.Windows;

/// <summary>
/// 本机流式大段并发 Range 加速代理（127.0.0.1 随机空闲端口）：
/// - 核心升级（v2.1.2）：
///   1) 上游 4 MB 连续流式 Range 拉取（8 × 512 KB 边下边吐），减少 8 倍 HTTP 请求数，消除碎片限流卡顿
///   2) 智能 MP4 盒布局解析：片头 moov 自动落盘（兼容 3.5h 大 SP 16 MB）；非 faststart（mdat 在前）从 mdat 头精确算出
///      尾置 moov 起始字节，单次连续流直达拉取并同样持久化落盘，二次/预热打开 < 1ms 秒播
///   3) 前台开播续播点并行预热不误礼让自身；大跨度 Seek（> 3 MB）立即取消旧流 CancellationToken 毫秒级释放通道
///   4) 600 MB 本地磁盘热缓存（LRU 自动淘汰）+ 读流停滞快检
/// </summary>
public sealed class LocalStreamProxy : IDisposable
{
    public const int ChunkSize = 512 * 1024;             // 512 KB 缓存与落盘粒度
    private const int FetchSpanChunks = 8;               // 上游每次连续流式拉取 4 MB（8 片），减少 8 倍请求与超时
    private const int WarmSpanChunks = 8;                // 后台热缓存同样走 4 MB 连续流式拉取
    private const int PrefetchTriggerAhead = 4;          // 距离前方未缓存区 <= 2 MB 时触发下一 4 MB 流
    private const int MaxCachedChunks = 160;             // 80 MB RAM 滑动缓存
    private const int MaxHeadAutoPersistChunks = 24;     // 播放时自动落盘前 12 MB 覆盖大部分片头 + moov
    private const int MaxMoovPersistChunks = 48;         // 单个超大 3.5h～4h SP 最多落盘 24 MB moov（100% 罩住全库最大 23.09 MB）
    private const long MaxTailMoovDetectBytes = 32L * 1024L * 1024L; // 尾置 moov 合理最大尺寸保护
    private const long MaxDiskCacheBytes = 720L * 1024L * 1024L; // 720 MB 磁盘热缓存上限
    private const int MaxDiskCacheFiles = 1800;
    private static readonly TimeSpan DiskLruTouchInterval = TimeSpan.FromMinutes(10);
    private static readonly int[] FgHeaderTimeoutsMs = [1800, 3500, 6500, 9500];
    private static readonly int[] FgReadStallMs = [2600, 5000, 7500, 9500];
    private static readonly int[] WarmHeaderTimeoutsMs = [2800, 5500];
    private static readonly int[] WarmReadStallMs = [3500, 6500];
    private static readonly int[] Http5xxBackoffMs = [320, 750, 1400];

    private readonly record struct Mp4Layout(long MoovEndByte, long TailMoovStartByte, long MdatStartByte, long MdatEndByte);

    private sealed class StreamEntry
    {
        public required string Key { get; init; }
        public required string UpstreamUrl { get; set; }
        public long TotalSize { get; set; }
        public string ContentType { get; set; } = "video/mp4";
        public long UpdatedAtMs { get; set; }
        public long ActiveEpoch;
        public long LastChunkIndex = -1;
        public long MoovEndByte;       // faststart: 从 chunk 0 解析出的片头 moov 结束字节（0 = 非片头 moov 或未知）
        public long TailMoovStartByte; // 非 faststart: 从 mdat 头精确算出的尾置 moov 起始字节（0 = 无尾置 moov）
        public long MdatStartByte;     // 非 faststart: mdat 起始偏移（用于精准续播估算）
        public long MdatEndByte;       // 非 faststart: mdat 结束偏移
        private CancellationTokenSource _epochCts = new();

        public CancellationToken GetEpochToken() => Volatile.Read(ref _epochCts).Token;

        public long BumpEpoch()
        {
            long next = Interlocked.Increment(ref ActiveEpoch);
            var prev = Interlocked.Exchange(ref _epochCts, new CancellationTokenSource());
            try { prev.Cancel(); } catch { }
            return next;
        }
    }

    private sealed class CachedChunk
    {
        public required string CacheKey { get; init; }
        public required string StreamKey { get; init; }
        public required long ChunkIndex { get; init; }
        public required byte[] Data { get; init; }
        public long LastAccessTick;
        public bool Pinned;
    }

    private readonly HttpClient _http;
    private readonly CookieVault _vault;
    private readonly string _diskCacheDir;
    private readonly Action<string> _log;
    private readonly TcpListener _listener;
    private readonly CancellationTokenSource _cts = new();

    // 3 路前台连续流（预留 1 路给快速 Seek/尾置 moov 切换，避免旧流收尾时阻塞新进度）+ 1 路串行后台磁盘热缓存
    private readonly SemaphoreSlim _fgGate = new(3, 3);
    private readonly SemaphoreSlim _warmGate = new(1, 1);

    private readonly ConcurrentDictionary<string, StreamEntry> _streams = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, CachedChunk> _cache = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, Task<byte[]?>> _inFlight = new(StringComparer.Ordinal);

    private long _lastActivePlaybackTick;
    private long _lastDiskEvictTick;
    private int _diskEvicting;
    private volatile bool _disposed;

    private static readonly Regex RangeRegex = new(@"bytes=(\d*)-(\d*)", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex ContentRangeTotalRegex = new(@"/(\d+)\s*$", RegexOptions.Compiled);
    private static readonly Regex SafeKeyRegex = new(@"[^a-zA-Z0-9._-]", RegexOptions.Compiled);

    public int Port { get; }

    public LocalStreamProxy(HttpClient sharedHttp, CookieVault vault, string diskCacheDir, Action<string> log)
    {
        _http = sharedHttp;
        _vault = vault;
        _diskCacheDir = diskCacheDir;
        _log = log;
        Directory.CreateDirectory(_diskCacheDir);

        _listener = new TcpListener(IPAddress.Loopback, 0);
        _listener.Start(64);
        Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        _log($"LocalStreamProxy listening on http://127.0.0.1:{Port}/ (4MB-stream, diskCache={_diskCacheDir})");

        _ = Task.Run(AcceptLoopAsync);
    }

    /// <summary>
    /// 从 MP4 第 0 片（512 KB）解析顶层 box 布局：
    /// - 正常 faststart（moov 在 mdat 之前）：返回精确 MoovEndByte；
    /// - 非 faststart（mdat 在前）：读取 mdat 的 32/64 位精确长度，直接算出尾置 moov 起始位置 TailMoovStartByte。
    /// </summary>
    private static Mp4Layout DetectMp4Layout(byte[] chunk0, long totalSize)
    {
        if (chunk0 == null || chunk0.Length < 16) return default;
        long pos = 0;
        while (pos + 8 <= chunk0.Length)
        {
            uint sz32 = ((uint)chunk0[pos] << 24) | ((uint)chunk0[pos + 1] << 16) | ((uint)chunk0[pos + 2] << 8) | chunk0[pos + 3];
            string tag = Encoding.ASCII.GetString(chunk0, (int)pos + 4, 4);
            if (sz32 == 0) break; // box 延伸至 EOF，无法定位后续 moov
            long boxSize = sz32;
            if (sz32 == 1)
            {
                if (pos + 16 > chunk0.Length) break;
                boxSize = 0;
                for (int i = 0; i < 8; i++) boxSize = (boxSize << 8) | chunk0[pos + 8 + i];
            }
            if (boxSize < 8) break;
            if (tag == "moov")
            {
                long end = pos + boxSize;
                return new Mp4Layout(end, 0, end, totalSize);
            }
            if (tag == "mdat")
            {
                long mdatStart = pos;
                long mdatEnd = pos + boxSize;
                long tailMoovStart = 0;
                if (totalSize > 0 && mdatEnd > mdatStart && mdatEnd < totalSize)
                {
                    long tailLen = totalSize - mdatEnd;
                    if (tailLen > 0 && tailLen <= MaxTailMoovDetectBytes)
                    {
                        tailMoovStart = mdatEnd;
                    }
                }
                return new Mp4Layout(0, tailMoovStart, mdatStart, mdatEnd);
            }
            if (pos + boxSize > chunk0.Length) break;
            pos += boxSize;
        }
        return default;
    }

    private static void ApplyMp4Layout(StreamEntry entry, byte[] chunk0)
    {
        if (entry.MoovEndByte > 0 || entry.TailMoovStartByte > 0) return;
        var layout = DetectMp4Layout(chunk0, entry.TotalSize);
        if (layout.MoovEndByte > 0)
        {
            entry.MoovEndByte = layout.MoovEndByte;
        }
        else if (layout.TailMoovStartByte > 0)
        {
            entry.TailMoovStartByte = layout.TailMoovStartByte;
            entry.MdatStartByte = layout.MdatStartByte;
            entry.MdatEndByte = layout.MdatEndByte;
        }
        else if (layout.MdatEndByte > 0)
        {
            entry.MdatStartByte = layout.MdatStartByte;
            entry.MdatEndByte = layout.MdatEndByte;
        }
    }

    private static bool IsTailMoovChunk(StreamEntry entry, long chunkIdx, long totalChunks)
    {
        long tailStart = entry.TailMoovStartByte;
        if (tailStart <= 0) return false;
        long tailStartChunk = tailStart / ChunkSize;
        long tailEndExcl = Math.Min(totalChunks, tailStartChunk + MaxMoovPersistChunks);
        return chunkIdx >= tailStartChunk && chunkIdx < tailEndExcl;
    }

    private static bool ShouldAutoPersistChunk(StreamEntry entry, long chunkIdx, long totalChunks)
    {
        long moovChunks = entry.MoovEndByte > 0
            ? Math.Min(MaxMoovPersistChunks, (entry.MoovEndByte + ChunkSize - 1) / ChunkSize + 1)
            : MaxHeadAutoPersistChunks;
        if (chunkIdx < Math.Max(MaxHeadAutoPersistChunks, moovChunks)) return true;
        return IsTailMoovChunk(entry, chunkIdx, totalChunks);
    }

    public (bool AllHit, int HitCount, int Total) CheckCachedChunks(string key, IReadOnlyList<long> chunkIndices)
    {
        if (string.IsNullOrWhiteSpace(key) || chunkIndices.Count == 0) return (false, 0, 0);
        // 若 chunk 0 已在盘，顺便检查完整片头 moov 或尾置 moov 是否全部落盘，避免大 SP / 非 faststart 误判命中
        var checkSet = new List<long>(chunkIndices);
        var chunk0 = TryReadDiskChunk(key, 0);
        if (chunk0 != null)
        {
            long knownSize = _streams.TryGetValue(key, out var e) ? e.TotalSize : 0;
            var layout = DetectMp4Layout(chunk0, knownSize);
            if (layout.MoovEndByte > 0)
            {
                long moovChunks = Math.Min(MaxMoovPersistChunks, (layout.MoovEndByte + ChunkSize - 1) / ChunkSize);
                for (long i = 0; i < moovChunks; i++)
                {
                    if (!checkSet.Contains(i)) checkSet.Add(i);
                }
            }
            else if (layout.TailMoovStartByte > 0 && knownSize > 0)
            {
                long totalChunks = (knownSize + ChunkSize - 1) / ChunkSize;
                long tailStart = layout.TailMoovStartByte / ChunkSize;
                long tailEnd = Math.Min(totalChunks, tailStart + MaxMoovPersistChunks);
                for (long i = tailStart; i < tailEnd; i++)
                {
                    if (!checkSet.Contains(i)) checkSet.Add(i);
                }
            }
            else if (layout.MdatEndByte > 0)
            {
                long tailStart = layout.MdatEndByte / ChunkSize;
                if (tailStart > 0 && !checkSet.Contains(tailStart)) checkSet.Add(tailStart);
            }
        }
        int hits = 0;
        foreach (var idx in checkSet)
        {
            if (idx < 0) continue;
            var cacheKey = $"{key}:{idx}";
            if (_cache.ContainsKey(cacheKey) || HasDiskChunk(key, idx))
            {
                hits++;
            }
        }
        return (hits == checkSet.Count, hits, checkSet.Count);
    }

    public async Task<(string ProxyUrl, long TotalSize, string ContentType, int CachedHeadChunks)> PrepareStreamAsync(
        string key,
        string upstreamUrl,
        long knownTotalSize,
        bool warmup,
        int warmupHeadChunks = 0,
        long warmupOffsetBytes = 0,
        int warmupResumeChunks = 0,
        bool backgroundPriority = false,
        double warmupResumeRatio = 0)
    {
        long totalSize = knownTotalSize;
        string contentType = "video/mp4";

        if (totalSize <= 0)
        {
            (totalSize, contentType) = await ProbeUpstreamAsync(upstreamUrl);
        }

        if (totalSize <= 0)
        {
            return (upstreamUrl, 0, contentType, 0);
        }

        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var existing = _streams.TryGetValue(key, out var old) ? old : null;
        if (existing != null)
        {
            existing.UpstreamUrl = upstreamUrl;
            existing.TotalSize = totalSize;
            existing.ContentType = contentType;
            existing.UpdatedAtMs = now;
        }
        else
        {
            existing = new StreamEntry
            {
                Key = key,
                UpstreamUrl = upstreamUrl,
                TotalSize = totalSize,
                ContentType = contentType,
                UpdatedAtMs = now,
            };
            _streams[key] = existing;
        }

        // 若本地磁盘已有 chunk 0，立即恢复精确 MP4 布局（片头或尾置 moov）
        if (existing.MoovEndByte <= 0 && existing.TailMoovStartByte <= 0)
        {
            var c0 = TryReadDiskChunk(key, 0);
            if (c0 != null) ApplyMp4Layout(existing, c0);
        }

        long totalChunks = (totalSize + ChunkSize - 1) / ChunkSize;
        int cachedHead = 0;
        for (long i = 0; i < Math.Min(6, totalChunks); i++)
        {
            if (_cache.ContainsKey($"{key}:{i}") || HasDiskChunk(key, i)) cachedHead++;
        }

        bool wantWarm = warmup || warmupHeadChunks > 0 || warmupResumeChunks > 0 || warmupResumeRatio > 0;
        if (wantWarm)
        {
            var entry = existing;
            var epoch = Volatile.Read(ref entry.ActiveEpoch);
            // 仅真正的后台调度走礼让通道；用户主动点播（backgroundPriority=false）走前台通道，避免续播点预热礼让自身
            bool useDiskWarmLane = backgroundPriority;
            _ = Task.Run(() => RunSmartWarmupPlanAsync(
                entry,
                totalChunks,
                epoch,
                warmupHeadChunks,
                warmupOffsetBytes,
                warmupResumeChunks,
                warmupResumeRatio,
                useDiskWarmLane));
        }

        var proxyUrl = $"http://127.0.0.1:{Port}/stream?key={Uri.EscapeDataString(key)}&t={now}";
        return (proxyUrl, totalSize, contentType, cachedHead);
    }

    private async Task RunSmartWarmupPlanAsync(
        StreamEntry entry,
        long totalChunks,
        long epoch,
        int warmupHeadChunks,
        long warmupOffsetBytes,
        int warmupResumeChunks,
        double warmupResumeRatio,
        bool diskWarmLane)
    {
        try
        {
            if (_cts.IsCancellationRequested || _disposed) return;

            // 后台热缓存若遇到正在播放的视频立刻礼让退出；前台开播预热若用户已手动拖动（epoch 变更）也立即退出
            bool ShouldYield() =>
                diskWarmLane
                    ? (Environment.TickCount64 - Volatile.Read(ref _lastActivePlaybackTick) < 5000)
                    : (Volatile.Read(ref entry.ActiveEpoch) != epoch);

            if (ShouldYield()) return;

            // 第 1 步：用 1 次 4 MB 连续流式拉取确保 chunk 0..7 落盘，单请求覆盖常规完整 moov + 首段正片
            int initialHeadSpan = warmupHeadChunks > 0
                ? Math.Min(WarmSpanChunks, warmupHeadChunks)
                : FetchSpanChunks;
            await EnsureRangeCachedAsync(entry, 0, Math.Min(totalChunks, initialHeadSpan), epoch, diskWarmLane, ShouldYield);
            if (_cts.IsCancellationRequested || ShouldYield()) return;

            if (entry.MoovEndByte <= 0 && entry.TailMoovStartByte <= 0)
            {
                var c0 = TryReadDiskChunk(entry.Key, 0);
                if (c0 == null && _inFlight.TryGetValue($"{entry.Key}:0", out var c0Task))
                {
                    c0 = await c0Task;
                }
                if (c0 != null) ApplyMp4Layout(entry, c0);
            }
            if (_cts.IsCancellationRequested || ShouldYield()) return;

            // 第 2 步：片头 faststart 自动补齐完整 moov；非 faststart（mdat 在前）直接按精确偏移拉取并落盘尾置 moov
            long moovEnd = entry.MoovEndByte;
            long moovNeedChunks = moovEnd > 0
                ? Math.Min(MaxMoovPersistChunks, (moovEnd + ChunkSize - 1) / ChunkSize + 1)
                : 4;
            long targetHeadChunks = Math.Min(totalChunks, Math.Max(moovNeedChunks, warmupHeadChunks));
            if (targetHeadChunks > initialHeadSpan)
            {
                await EnsureRangeCachedAsync(entry, initialHeadSpan, targetHeadChunks, epoch, diskWarmLane, ShouldYield);
            }
            if (_cts.IsCancellationRequested || ShouldYield()) return;

            if (entry.TailMoovStartByte > 0)
            {
                long tailStartChunk = Math.Clamp(entry.TailMoovStartByte / ChunkSize, 0, Math.Max(0, totalChunks - 1));
                long tailEndExcl = Math.Min(totalChunks, tailStartChunk + MaxMoovPersistChunks);
                await EnsureRangeCachedAsync(entry, tailStartChunk, tailEndExcl, epoch, diskWarmLane, ShouldYield);
                if (_cts.IsCancellationRequested || ShouldYield()) return;
            }

            // 第 3 步：若有续播点，按精确公式落盘续播点后 8 MB（同时适配片头 moov 与尾置 moov 布局）
            long resumeByte = 0;
            if (warmupResumeRatio > 0.0001 && warmupResumeRatio < 0.99)
            {
                if (entry.TailMoovStartByte > 0 && entry.MdatEndByte > entry.MdatStartByte)
                {
                    resumeByte = entry.MdatStartByte + (long)((entry.MdatEndByte - entry.MdatStartByte) * warmupResumeRatio);
                }
                else if (entry.TotalSize > moovEnd)
                {
                    resumeByte = moovEnd + (long)((entry.TotalSize - moovEnd) * warmupResumeRatio);
                }
            }
            else if (warmupOffsetBytes > 0)
            {
                if (entry.TailMoovStartByte > 0 && entry.MdatEndByte > entry.MdatStartByte)
                {
                    resumeByte = Math.Min(entry.MdatEndByte - 1, entry.MdatStartByte + warmupOffsetBytes);
                }
                else
                {
                    resumeByte = Math.Max(moovEnd, warmupOffsetBytes + moovEnd);
                }
            }

            if (resumeByte > 0 && warmupResumeChunks > 0)
            {
                long startChunk = Math.Clamp(resumeByte / ChunkSize, 0, Math.Max(0, totalChunks - 1));
                int span = Math.Clamp(warmupResumeChunks, 4, 20);
                long endChunkExcl = Math.Min(totalChunks, startChunk + span);

                // 若续播点紧贴片头（如前 1 分钟内），顺便把中间几片连起来，杜绝浏览器顺序预读碰到空洞
                if (startChunk > targetHeadChunks && startChunk - targetHeadChunks <= 10)
                {
                    startChunk = targetHeadChunks;
                }
                await EnsureRangeCachedAsync(entry, startChunk, endChunkExcl, epoch, diskWarmLane, ShouldYield);
            }
        }
        catch (OperationCanceledException) { }
        catch (ObjectDisposedException) { }
        catch { }
    }

    private async Task EnsureRangeCachedAsync(
        StreamEntry entry,
        long startChunk,
        long endChunkExcl,
        long epoch,
        bool diskWarmLane,
        Func<bool> shouldYield)
    {
        long cur = startChunk;
        while (cur < endChunkExcl && !_cts.IsCancellationRequested && !_disposed)
        {
            if (shouldYield()) return;
            if (_cache.ContainsKey($"{entry.Key}:{cur}") || HasDiskChunk(entry.Key, cur))
            {
                cur++;
                continue;
            }
            long spanEnd = Math.Min(endChunkExcl, cur + WarmSpanChunks);
            // 若中间已有落盘片，截断到第一处已缓存位置避免重复拉取
            for (long k = cur + 1; k < spanEnd; k++)
            {
                if (_cache.ContainsKey($"{entry.Key}:{k}") || HasDiskChunk(entry.Key, k))
                {
                    spanEnd = k;
                    break;
                }
            }
            int count = (int)(spanEnd - cur);
            await FetchStreamingSpanAsync(entry, cur, count, epoch, isDiskWarmup: diskWarmLane, persistToDisk: true, _cts.Token);
            cur = spanEnd;
        }
    }

    private async Task<(long TotalSize, string ContentType)> ProbeUpstreamAsync(string url)
    {
        for (int attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                using var cts = new CancellationTokenSource(TimeSpan.FromMilliseconds(attempt == 0 ? 4500 : 8000));
                var uri = new Uri(url);
                using var req = new HttpRequestMessage(HttpMethod.Get, uri);
                req.Headers.TryAddWithoutValidation("User-Agent", Cloud189Bridge.DesktopUserAgent);
                req.Headers.TryAddWithoutValidation("Range", "bytes=0-0");
                req.Headers.TryAddWithoutValidation("Accept-Encoding", "identity");
                if (attempt >= 1) req.Headers.ConnectionClose = true;
                var cookie = _vault.GetCookieHeader(uri);
                if (!string.IsNullOrEmpty(cookie)) req.Headers.TryAddWithoutValidation("Cookie", cookie);

                using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token);
                int statusCode = (int)resp.StatusCode;
                if ((statusCode >= 500 || statusCode == 429) && attempt < 2)
                {
                    await Task.Delay(350 * (attempt + 1), _cts.Token);
                    continue;
                }
                string ct = resp.Content.Headers.ContentType?.MediaType ?? "video/mp4";
                if (!ct.StartsWith("video/", StringComparison.OrdinalIgnoreCase)) ct = "video/mp4";

                var cr = resp.Content.Headers.ContentRange?.ToString();
                if (!string.IsNullOrEmpty(cr))
                {
                    var m = ContentRangeTotalRegex.Match(cr);
                    if (m.Success && long.TryParse(m.Groups[1].Value, out var total) && total > 0)
                    {
                        return (total, ct);
                    }
                }
                if (resp.StatusCode == HttpStatusCode.OK && resp.Content.Headers.ContentLength is long cl && cl > 0)
                {
                    return (cl, ct);
                }
            }
            catch (Exception ex)
            {
                if (attempt == 2) _log($"proxy probe err: {ex.Message}");
            }
        }
        return (0, "video/mp4");
    }

    private async Task AcceptLoopAsync()
    {
        while (!_cts.IsCancellationRequested && !_disposed)
        {
            TcpClient? client = null;
            try
            {
                client = await _listener.AcceptTcpClientAsync(_cts.Token);
                client.NoDelay = true;
                client.SendBufferSize = 256 * 1024;
                var accepted = client;
                _ = Task.Run(() => HandleClientAsync(accepted));
            }
            catch (OperationCanceledException) { break; }
            catch (ObjectDisposedException) { break; }
            catch (Exception ex)
            {
                client?.Dispose();
                if (!_disposed) _log($"proxy accept err: {ex.Message}");
                await Task.Delay(100);
            }
        }
    }

    private async Task HandleClientAsync(TcpClient client)
    {
        using (client)
        {
            try
            {
                using var ns = client.GetStream();
                using var readCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
                readCts.CancelAfter(TimeSpan.FromSeconds(10));

                var reqText = await ReadHttpHeaderAsync(ns, readCts.Token);
                if (string.IsNullOrWhiteSpace(reqText)) return;

                var lines = reqText.Split("\r\n", StringSplitOptions.RemoveEmptyEntries);
                if (lines.Length == 0) return;

                var firstParts = lines[0].Split(' ');
                if (firstParts.Length < 2) return;
                var method = firstParts[0].ToUpperInvariant();
                var target = firstParts[1];

                if (method == "OPTIONS")
                {
                    await WriteSimpleResponseAsync(ns, "204 No Content", null, 0);
                    return;
                }

                string? key = ParseQueryParam(target, "key");
                if (string.IsNullOrEmpty(key) || !_streams.TryGetValue(key, out var entry) || entry.TotalSize <= 0)
                {
                    await WriteSimpleResponseAsync(ns, "404 Not Found", "text/plain", 0);
                    return;
                }

                string? rangeHeader = null;
                for (int i = 1; i < lines.Length; i++)
                {
                    var idx = lines[i].IndexOf(':');
                    if (idx <= 0) continue;
                    var hName = lines[i][..idx].Trim();
                    if (hName.Equals("Range", StringComparison.OrdinalIgnoreCase))
                    {
                        rangeHeader = lines[i][(idx + 1)..].Trim();
                        break;
                    }
                }

                long total = entry.TotalSize;
                long start = 0;
                long end = total - 1;
                bool isRange = false;

                if (!string.IsNullOrEmpty(rangeHeader))
                {
                    var m = RangeRegex.Match(rangeHeader);
                    if (m.Success)
                    {
                        isRange = true;
                        var sStr = m.Groups[1].Value;
                        var eStr = m.Groups[2].Value;
                        if (string.IsNullOrEmpty(sStr) && long.TryParse(eStr, out var suffixLen) && suffixLen > 0)
                        {
                            start = Math.Max(0, total - suffixLen);
                            end = total - 1;
                        }
                        else
                        {
                            start = long.TryParse(sStr, out var sv) ? sv : 0;
                            end = !string.IsNullOrEmpty(eStr) && long.TryParse(eStr, out var ev) ? Math.Min(ev, total - 1) : total - 1;
                        }
                    }
                }

                if (start < 0 || start >= total || end < start)
                {
                    var h416 = $"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n";
                    await ns.WriteAsync(Encoding.ASCII.GetBytes(h416), _cts.Token);
                    return;
                }

                long contentLength = end - start + 1;
                var sb = new StringBuilder();
                sb.Append(isRange ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
                sb.Append($"Content-Type: {entry.ContentType}\r\n");
                sb.Append("Accept-Ranges: bytes\r\n");
                if (isRange) sb.Append($"Content-Range: bytes {start}-{end}/{total}\r\n");
                sb.Append($"Content-Length: {contentLength}\r\n");
                sb.Append("Access-Control-Allow-Origin: *\r\n");
                sb.Append("Cache-Control: no-store\r\n");
                sb.Append("Connection: close\r\n\r\n");

                await ns.WriteAsync(Encoding.ASCII.GetBytes(sb.ToString()), _cts.Token);
                if (method == "HEAD") return;

                long firstChunk = start / ChunkSize;
                long totalChunks = (total + ChunkSize - 1) / ChunkSize;

                // 识别 Seek（> 3 MB 且非尾置 moov 读取）：立即递增 epoch 并取消旧流 token，毫秒级把通道切给新进度
                long prevChunk = Interlocked.Exchange(ref entry.LastChunkIndex, firstChunk);
                bool isTailMoovRead = IsTailMoovChunk(entry, firstChunk, totalChunks);
                bool isLargeSeek = prevChunk >= 0
                    && Math.Abs(firstChunk - prevChunk) > 6
                    && firstChunk > 1
                    && firstChunk < totalChunks - 2
                    && !isTailMoovRead;
                long epoch = isLargeSeek
                    ? entry.BumpEpoch()
                    : Volatile.Read(ref entry.ActiveEpoch);

                long pos = start;
                while (pos <= end && !_cts.IsCancellationRequested && !_disposed)
                {
                    Volatile.Write(ref _lastActivePlaybackTick, Environment.TickCount64);
                    long chunkIdx = pos / ChunkSize;
                    bool pin = chunkIdx < 2 || chunkIdx >= totalChunks - 2 || IsTailMoovChunk(entry, chunkIdx, totalChunks);
                    bool persistHead = ShouldAutoPersistChunk(entry, chunkIdx, totalChunks);

                    // 提前 2 MB 触发下一段 4 MB 连续预读流（全程仅维持 1～2 条长流，不发碎片 Range 请求）
                    long lookAhead = chunkIdx + PrefetchTriggerAhead;
                    if (lookAhead < totalChunks && lookAhead * ChunkSize <= end)
                    {
                        var aheadKey = $"{entry.Key}:{lookAhead}";
                        if (!_cache.ContainsKey(aheadKey) && !_inFlight.ContainsKey(aheadKey) && !HasDiskChunk(entry.Key, lookAhead))
                        {
                            long capturedStart = lookAhead;
                            int aheadSpan = (int)Math.Min(FetchSpanChunks, totalChunks - capturedStart);
                            bool aheadPersist = ShouldAutoPersistChunk(entry, capturedStart, totalChunks);
                            _ = Task.Run(() => FetchStreamingSpanAsync(entry, capturedStart, aheadSpan, epoch, isDiskWarmup: false, persistToDisk: aheadPersist, _cts.Token));
                        }
                    }

                    var chunkData = await GetChunkForegroundAsync(entry, chunkIdx, totalChunks, epoch, pin, persistHead, _cts.Token);
                    if (chunkData == null || chunkData.Length == 0)
                    {
                        break;
                    }

                    int offsetInChunk = (int)(pos - chunkIdx * ChunkSize);
                    if (offsetInChunk >= chunkData.Length) break;

                    int toWrite = (int)Math.Min(chunkData.Length - offsetInChunk, end - pos + 1);
                    await ns.WriteAsync(chunkData.AsMemory(offsetInChunk, toWrite), _cts.Token);
                    pos += toWrite;
                }
            }
            catch (IOException) { }
            catch (SocketException) { }
            catch (OperationCanceledException) { }
            catch (ObjectDisposedException) { }
            catch (Exception ex)
            {
                if (!_disposed) _log($"proxy client err: {ex.Message}");
            }
        }
    }

    private Task<byte[]?> GetChunkForegroundAsync(
        StreamEntry entry,
        long chunkIdx,
        long totalChunks,
        long epoch,
        bool pin,
        bool persistToDisk,
        CancellationToken ct)
    {
        var cacheKey = $"{entry.Key}:{chunkIdx}";
        if (_cache.TryGetValue(cacheKey, out var cached))
        {
            cached.LastAccessTick = Environment.TickCount64;
            if (pin) cached.Pinned = true;
            return Task.FromResult<byte[]?>(cached.Data);
        }

        // 二级命中：本地持久化磁盘热缓存（< 0.5 ms）
        var diskBytes = TryReadDiskChunk(entry.Key, chunkIdx);
        if (diskBytes != null && diskBytes.Length > 0)
        {
            if (chunkIdx == 0 && entry.MoovEndByte <= 0 && entry.TailMoovStartByte <= 0)
            {
                ApplyMp4Layout(entry, diskBytes);
            }
            _cache[cacheKey] = new CachedChunk
            {
                CacheKey = cacheKey,
                StreamKey = entry.Key,
                ChunkIndex = chunkIdx,
                Data = diskBytes,
                LastAccessTick = Environment.TickCount64,
                Pinned = pin,
            };
            EvictIfNeeded();
            return Task.FromResult<byte[]?>(diskBytes);
        }

        if (_inFlight.TryGetValue(cacheKey, out var existingTask))
        {
            return existingTask;
        }

        // 未命中：同步注册 4 MB 连续流式拉取（遇已缓存分片自动截断），chunkIdx 到达瞬间立刻唤醒播放器
        int maxSpan = (int)Math.Min(FetchSpanChunks, totalChunks - chunkIdx);
        int span = 1;
        for (int i = 1; i < maxSpan; i++)
        {
            long c = chunkIdx + i;
            var ck = $"{entry.Key}:{c}";
            if (_cache.ContainsKey(ck) || _inFlight.ContainsKey(ck) || HasDiskChunk(entry.Key, c)) break;
            span++;
        }

        var firstTask = StartStreamingSpan(entry, chunkIdx, span, epoch, isDiskWarmup: false, persistToDisk: persistToDisk, ct);
        if (firstTask != null) return firstTask;
        if (_inFlight.TryGetValue(cacheKey, out var raced)) return raced;
        if (_cache.TryGetValue(cacheKey, out var hitNow)) return Task.FromResult<byte[]?>(hitNow.Data);
        return Task.FromResult<byte[]?>(TryReadDiskChunk(entry.Key, chunkIdx));
    }

    /// <summary>
    /// 同步注册本段所有未在途分片的 TaskCompletionSource，再异步发起单次 4 MB 连续流式 Range GET，
    /// 杜绝竞态并让首个分片在到达 512 KB 时立刻返回（~180ms）。
    /// </summary>
    private Task<byte[]?>? StartStreamingSpan(
        StreamEntry entry,
        long startChunk,
        int spanCount,
        long epoch,
        bool isDiskWarmup,
        bool persistToDisk,
        CancellationToken ct)
    {
        if (spanCount <= 0 || _disposed || ct.IsCancellationRequested) return null;

        var tcsList = new List<(long Idx, string CacheKey, TaskCompletionSource<byte[]?> Tcs)>(spanCount);
        for (int i = 0; i < spanCount; i++)
        {
            long idx = startChunk + i;
            string ck = $"{entry.Key}:{idx}";
            if (_cache.ContainsKey(ck) || HasDiskChunk(entry.Key, idx)) continue;
            var tcs = new TaskCompletionSource<byte[]?>(TaskCreationOptions.RunContinuationsAsynchronously);
            if (_inFlight.TryAdd(ck, tcs.Task))
            {
                tcsList.Add((idx, ck, tcs));
            }
            else if (tcsList.Count > 0)
            {
                break;
            }
        }
        if (tcsList.Count == 0) return null;

        var firstTask = tcsList[0].Idx == startChunk ? tcsList[0].Tcs.Task : null;
        _ = Task.Run(() => RunRegisteredSpanAsync(entry, tcsList, epoch, isDiskWarmup, persistToDisk, ct));
        return firstTask;
    }

    private Task FetchStreamingSpanAsync(
        StreamEntry entry,
        long startChunk,
        int spanCount,
        long epoch,
        bool isDiskWarmup,
        bool persistToDisk,
        CancellationToken ct)
    {
        if (spanCount <= 0 || _disposed || ct.IsCancellationRequested) return Task.CompletedTask;

        var tcsList = new List<(long Idx, string CacheKey, TaskCompletionSource<byte[]?> Tcs)>(spanCount);
        for (int i = 0; i < spanCount; i++)
        {
            long idx = startChunk + i;
            string ck = $"{entry.Key}:{idx}";
            if (_cache.ContainsKey(ck) || HasDiskChunk(entry.Key, idx)) continue;
            var tcs = new TaskCompletionSource<byte[]?>(TaskCreationOptions.RunContinuationsAsynchronously);
            if (_inFlight.TryAdd(ck, tcs.Task))
            {
                tcsList.Add((idx, ck, tcs));
            }
            else if (tcsList.Count > 0)
            {
                break;
            }
        }
        if (tcsList.Count == 0) return Task.CompletedTask;
        return RunRegisteredSpanAsync(entry, tcsList, epoch, isDiskWarmup, persistToDisk, ct);
    }

    private async Task RunRegisteredSpanAsync(
        StreamEntry entry,
        List<(long Idx, string CacheKey, TaskCompletionSource<byte[]?> Tcs)> tcsList,
        long epoch,
        bool isDiskWarmup,
        bool persistToDisk,
        CancellationToken ct)
    {

        var gate = isDiskWarmup ? _warmGate : _fgGate;
        var epochToken = isDiskWarmup ? CancellationToken.None : entry.GetEpochToken();
        bool acquired = false;
        try
        {
            using var waitCts = isDiskWarmup
                ? CancellationTokenSource.CreateLinkedTokenSource(ct)
                : CancellationTokenSource.CreateLinkedTokenSource(ct, epochToken);
            await gate.WaitAsync(waitCts.Token);
            acquired = true;

            int nextPosInList = 0;
            int maxAttempts = isDiskWarmup ? WarmHeaderTimeoutsMs.Length : FgHeaderTimeoutsMs.Length;
            int attempt = 0;
            bool forceFreshConn = false;

            while (nextPosInList < tcsList.Count && attempt < maxAttempts && !ct.IsCancellationRequested && !_disposed)
            {
                if (!isDiskWarmup && (epochToken.IsCancellationRequested || Volatile.Read(ref entry.ActiveEpoch) != epoch))
                {
                    break;
                }
                if (isDiskWarmup && Environment.TickCount64 - Volatile.Read(ref _lastActivePlaybackTick) < 5000)
                {
                    break;
                }

                long segStartChunk = tcsList[nextPosInList].Idx;
                long segEndChunk = tcsList[^1].Idx;
                long rangeStart = segStartChunk * ChunkSize;
                long rangeEnd = Math.Min(entry.TotalSize - 1, (segEndChunk + 1) * ChunkSize - 1);
                if (rangeStart > rangeEnd) break;

                int headerMs = isDiskWarmup
                    ? WarmHeaderTimeoutsMs[Math.Min(attempt, WarmHeaderTimeoutsMs.Length - 1)]
                    : FgHeaderTimeoutsMs[Math.Min(attempt, FgHeaderTimeoutsMs.Length - 1)];
                int readMs = isDiskWarmup
                    ? WarmReadStallMs[Math.Min(attempt, WarmReadStallMs.Length - 1)]
                    : FgReadStallMs[Math.Min(attempt, FgReadStallMs.Length - 1)];
                bool gotHeaders = false;
                bool progressed = false;

                try
                {
                    var uri = new Uri(entry.UpstreamUrl);
                    using var req = new HttpRequestMessage(HttpMethod.Get, uri);
                    req.Headers.TryAddWithoutValidation("User-Agent", Cloud189Bridge.DesktopUserAgent);
                    req.Headers.TryAddWithoutValidation("Range", $"bytes={rangeStart}-{rangeEnd}");
                    req.Headers.TryAddWithoutValidation("Accept-Encoding", "identity");
                    // 正常保持 Keep-Alive 吃满吞吐；遇天翼 OBS 503/5xx 或第 2 次以上重试立刻强制换新连接绕过坏节点
                    if (forceFreshConn || attempt >= 2) req.Headers.ConnectionClose = true;
                    var cookie = _vault.GetCookieHeader(uri);
                    if (!string.IsNullOrEmpty(cookie)) req.Headers.TryAddWithoutValidation("Cookie", cookie);

                    using var headerCts = isDiskWarmup
                        ? CancellationTokenSource.CreateLinkedTokenSource(ct)
                        : CancellationTokenSource.CreateLinkedTokenSource(ct, epochToken);
                    headerCts.CancelAfter(TimeSpan.FromMilliseconds(headerMs));
                    using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, headerCts.Token);
                    gotHeaders = true;
                    if (!resp.IsSuccessStatusCode)
                    {
                        int code = (int)resp.StatusCode;
                        if (attempt < maxAttempts - 1 && (code >= 500 || code == 429))
                        {
                            int delayMs = Http5xxBackoffMs[Math.Min(attempt, Http5xxBackoffMs.Length - 1)];
                            forceFreshConn = true;
                            attempt++;
                            _log($"proxy span {segStartChunk}..{segEndChunk} HTTP {code} (fresh-conn retry#{attempt} in {delayMs}ms)");
                            using var delayCts = isDiskWarmup
                                ? CancellationTokenSource.CreateLinkedTokenSource(ct)
                                : CancellationTokenSource.CreateLinkedTokenSource(ct, epochToken);
                            await Task.Delay(delayMs, delayCts.Token);
                            continue;
                        }
                        _log($"proxy span {segStartChunk}..{segEndChunk} HTTP {code}");
                        break;
                    }
                    forceFreshConn = false;

                    await using var bodyStream = await resp.Content.ReadAsStreamAsync(headerCts.Token);
                    var ioBuf = new byte[65536];
                    long curChunk = segStartChunk;
                    int expectedChunkLen = (int)Math.Min(ChunkSize, entry.TotalSize - curChunk * ChunkSize);
                    var chunkBuf = new byte[expectedChunkLen];
                    int chunkFilled = 0;

                    while (nextPosInList < tcsList.Count && !ct.IsCancellationRequested && !_disposed)
                    {
                        if (!isDiskWarmup && (epochToken.IsCancellationRequested || Volatile.Read(ref entry.ActiveEpoch) != epoch))
                        {
                            break;
                        }
                        using var readCts = isDiskWarmup
                            ? CancellationTokenSource.CreateLinkedTokenSource(ct)
                            : CancellationTokenSource.CreateLinkedTokenSource(ct, epochToken);
                        readCts.CancelAfter(TimeSpan.FromMilliseconds(readMs));
                        int n = await bodyStream.ReadAsync(ioBuf.AsMemory(0, ioBuf.Length), readCts.Token);
                        if (n <= 0) break;

                        int off = 0;
                        while (off < n && nextPosInList < tcsList.Count)
                        {
                            int need = expectedChunkLen - chunkFilled;
                            int take = Math.Min(need, n - off);
                            Buffer.BlockCopy(ioBuf, off, chunkBuf, chunkFilled, take);
                            chunkFilled += take;
                            off += take;

                            if (chunkFilled == expectedChunkLen)
                            {
                                var item = tcsList[nextPosInList];
                                var completedBytes = chunkBuf;
                                CompleteChunk(entry, item.Idx, item.CacheKey, completedBytes, isDiskWarmup, persistToDisk, item.Tcs);
                                nextPosInList++;
                                progressed = true;
                                attempt = 0; // 收到完整分片重置重试计数

                                if (nextPosInList < tcsList.Count)
                                {
                                    curChunk = tcsList[nextPosInList].Idx;
                                    expectedChunkLen = (int)Math.Min(ChunkSize, entry.TotalSize - curChunk * ChunkSize);
                                    chunkBuf = new byte[expectedChunkLen];
                                    chunkFilled = 0;
                                }
                            }
                        }
                    }

                    // 末尾最后一片刚好不足 ChunkSize 且 EOF
                    if (nextPosInList < tcsList.Count && chunkFilled > 0 && chunkFilled == expectedChunkLen)
                    {
                        var item = tcsList[nextPosInList];
                        CompleteChunk(entry, item.Idx, item.CacheKey, chunkBuf, isDiskWarmup, persistToDisk, item.Tcs);
                        nextPosInList++;
                    }
                    else if (nextPosInList < tcsList.Count && !progressed)
                    {
                        attempt++;
                    }
                }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested && !_disposed)
                {
                    if (!isDiskWarmup && (epochToken.IsCancellationRequested || Volatile.Read(ref entry.ActiveEpoch) != epoch))
                    {
                        break;
                    }
                    attempt++;
                    _log($"proxy span chunk {tcsList[nextPosInList].Idx} {(gotHeaders ? "read" : "hdr")} stall retry#{attempt} ({(gotHeaders ? readMs : headerMs)}ms)");
                    if (attempt < maxAttempts) await Task.Delay(60 * attempt, ct);
                }
                catch (Exception ex) when (!ct.IsCancellationRequested && !_disposed)
                {
                    if (!isDiskWarmup && (epochToken.IsCancellationRequested || Volatile.Read(ref entry.ActiveEpoch) != epoch))
                    {
                        break;
                    }
                    attempt++;
                    _log($"proxy span chunk {tcsList[nextPosInList].Idx} err retry#{attempt}: {ex.Message}");
                    if (attempt < maxAttempts) await Task.Delay(120 * attempt, ct);
                }
            }
        }
        catch (OperationCanceledException) { }
        catch (ObjectDisposedException) { }
        finally
        {
            if (acquired && !_disposed)
            {
                try { gate.Release(); } catch (ObjectDisposedException) { }
            }
            foreach (var item in tcsList)
            {
                item.Tcs.TrySetResult(null);
                _inFlight.TryRemove(item.CacheKey, out _);
            }
        }
    }

    private void CompleteChunk(
        StreamEntry entry,
        long chunkIdx,
        string cacheKey,
        byte[] data,
        bool isDiskWarmup,
        bool persistToDisk,
        TaskCompletionSource<byte[]?> tcs)
    {
        long totalChunks = entry.TotalSize > 0 ? (entry.TotalSize + ChunkSize - 1) / ChunkSize : 0;
        bool newlyDetectedTailMoov = false;
        if (chunkIdx == 0 && entry.MoovEndByte <= 0 && entry.TailMoovStartByte <= 0)
        {
            ApplyMp4Layout(entry, data);
            newlyDetectedTailMoov = entry.TailMoovStartByte > 0;
        }

        bool shouldPersist = persistToDisk || (totalChunks > 0 && ShouldAutoPersistChunk(entry, chunkIdx, totalChunks));
        if (shouldPersist)
        {
            WriteDiskChunkSafe(entry.Key, chunkIdx, data);
        }

        bool isTailMoov = totalChunks > 0 && IsTailMoovChunk(entry, chunkIdx, totalChunks);
        if (!isDiskWarmup || chunkIdx < 4 || isTailMoov)
        {
            _cache[cacheKey] = new CachedChunk
            {
                CacheKey = cacheKey,
                StreamKey = entry.Key,
                ChunkIndex = chunkIdx,
                Data = data,
                LastAccessTick = Environment.TickCount64,
                Pinned = chunkIdx < 2 || isTailMoov,
            };
            EvictIfNeeded();
        }
        tcs.TrySetResult(data);

        // 冷打开非 faststart 老视频时，收到第 0 片的瞬间即并行按精确偏移预拉尾置 moov 并落盘，省掉浏览器 2～3 轮片尾试探
        if (!isDiskWarmup && newlyDetectedTailMoov && totalChunks > 0)
        {
            long tailStartChunk = Math.Clamp(entry.TailMoovStartByte / ChunkSize, 0, Math.Max(0, totalChunks - 1));
            long tailEndExcl = Math.Min(totalChunks, tailStartChunk + MaxMoovPersistChunks);
            var firstTailKey = $"{entry.Key}:{tailStartChunk}";
            if (!_cache.ContainsKey(firstTailKey) && !_inFlight.ContainsKey(firstTailKey) && !HasDiskChunk(entry.Key, tailStartChunk))
            {
                long capturedEpoch = Volatile.Read(ref entry.ActiveEpoch);
                _ = Task.Run(() => EnsureRangeCachedAsync(
                    entry,
                    tailStartChunk,
                    tailEndExcl,
                    capturedEpoch,
                    diskWarmLane: false,
                    () => Volatile.Read(ref entry.ActiveEpoch) != capturedEpoch));
            }
        }
    }

    private string GetDiskChunkPath(string key, long chunkIdx)
    {
        var safe = SafeKeyRegex.Replace(key, "_");
        if (safe.Length > 64) safe = safe[..64];
        return Path.Combine(_diskCacheDir, $"{safe}_{chunkIdx}.chk");
    }

    private bool HasDiskChunk(string key, long chunkIdx)
    {
        try
        {
            var fi = new FileInfo(GetDiskChunkPath(key, chunkIdx));
            return fi.Exists && fi.Length > 0;
        }
        catch { return false; }
    }

    private byte[]? TryReadDiskChunk(string key, long chunkIdx)
    {
        try
        {
            var path = GetDiskChunkPath(key, chunkIdx);
            var fi = new FileInfo(path);
            if (!fi.Exists || fi.Length <= 0) return null;
            var bytes = File.ReadAllBytes(path);
            if (bytes.Length == 0) return null;
            try
            {
                if (DateTime.UtcNow - fi.LastWriteTimeUtc > DiskLruTouchInterval)
                    File.SetLastWriteTimeUtc(path, DateTime.UtcNow);
            }
            catch { }
            return bytes;
        }
        catch { return null; }
    }

    private void WriteDiskChunkSafe(string key, long chunkIdx, byte[] data)
    {
        try
        {
            var path = GetDiskChunkPath(key, chunkIdx);
            var tmp = $"{path}.{Environment.CurrentManagedThreadId}.tmp";
            File.WriteAllBytes(tmp, data);
            File.Move(tmp, path, overwrite: true);
            ScheduleDiskEvict();
        }
        catch { }
    }

    private void ScheduleDiskEvict()
    {
        var now = Environment.TickCount64;
        if (now - Volatile.Read(ref _lastDiskEvictTick) < 30_000) return;
        if (Interlocked.CompareExchange(ref _diskEvicting, 1, 0) != 0) return;
        Volatile.Write(ref _lastDiskEvictTick, now);
        _ = Task.Run(() =>
        {
            try
            {
                var dir = new DirectoryInfo(_diskCacheDir);
                if (!dir.Exists) return;
                var files = dir.GetFiles("*.chk");
                long totalBytes = 0;
                foreach (var f in files) totalBytes += f.Length;
                if (totalBytes <= MaxDiskCacheBytes && files.Length <= MaxDiskCacheFiles) return;

                Array.Sort(files, (a, b) => a.LastWriteTimeUtc.CompareTo(b.LastWriteTimeUtc));
                int remaining = files.Length;
                long targetBytes = (long)(MaxDiskCacheBytes * 0.82);
                int targetFiles = (int)(MaxDiskCacheFiles * 0.85);
                foreach (var f in files)
                {
                    if (totalBytes <= targetBytes && remaining <= targetFiles) break;
                    try
                    {
                        long len = f.Length;
                        f.Delete();
                        totalBytes -= len;
                        remaining--;
                    }
                    catch { }
                }
            }
            catch { }
            finally { Interlocked.Exchange(ref _diskEvicting, 0); }
        });
    }

    private void EvictIfNeeded()
    {
        if (_cache.Count <= MaxCachedChunks) return;
        var victims = _cache.Values
            .Where(c => !c.Pinned)
            .OrderBy(c => c.LastAccessTick)
            .Take(Math.Max(8, _cache.Count - MaxCachedChunks + 8))
            .ToList();
        foreach (var v in victims) _cache.TryRemove(v.CacheKey, out _);
        if (_cache.Count > MaxCachedChunks + 16)
        {
            var oldestPinned = _cache.Values
                .OrderBy(c => c.LastAccessTick)
                .Take(_cache.Count - MaxCachedChunks)
                .ToList();
            foreach (var v in oldestPinned) _cache.TryRemove(v.CacheKey, out _);
        }
    }

    private static async Task<string> ReadHttpHeaderAsync(NetworkStream ns, CancellationToken ct)
    {
        var buf = new byte[4096];
        int total = 0;
        while (total < buf.Length)
        {
            int n = await ns.ReadAsync(buf.AsMemory(total, buf.Length - total), ct);
            if (n <= 0) break;
            total += n;
            var str = Encoding.ASCII.GetString(buf, 0, total);
            int idx = str.IndexOf("\r\n\r\n", StringComparison.Ordinal);
            if (idx >= 0) return str[..idx];
        }
        return total > 0 ? Encoding.ASCII.GetString(buf, 0, total) : "";
    }

    private static string? ParseQueryParam(string target, string paramName)
    {
        int q = target.IndexOf('?');
        if (q < 0) return null;
        var qs = target[(q + 1)..];
        foreach (var pair in qs.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            int eq = pair.IndexOf('=');
            if (eq <= 0) continue;
            if (pair[..eq].Equals(paramName, StringComparison.OrdinalIgnoreCase))
            {
                return Uri.UnescapeDataString(pair[(eq + 1)..]);
            }
        }
        return null;
    }

    private static async Task WriteSimpleResponseAsync(NetworkStream ns, string status, string? contentType, long contentLength)
    {
        var sb = new StringBuilder();
        sb.Append($"HTTP/1.1 {status}\r\n");
        if (!string.IsNullOrEmpty(contentType)) sb.Append($"Content-Type: {contentType}\r\n");
        sb.Append($"Content-Length: {contentLength}\r\n");
        sb.Append("Access-Control-Allow-Origin: *\r\n");
        sb.Append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n");
        sb.Append("Access-Control-Allow-Headers: Range\r\n");
        sb.Append("Connection: close\r\n\r\n");
        await ns.WriteAsync(Encoding.ASCII.GetBytes(sb.ToString()));
    }

    public void Dispose()
    {
        _disposed = true;
        try { _cts.Cancel(); } catch { }
        try { _listener.Stop(); } catch { }
        _cache.Clear();
        _streams.Clear();
        try { _cts.Dispose(); } catch { }
        try { _fgGate.Dispose(); } catch { }
        try { _warmGate.Dispose(); } catch { }
    }
}
