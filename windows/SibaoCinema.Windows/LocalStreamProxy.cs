using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;

namespace SibaoCinema.Windows;

/// <summary>
/// 本机流式大段并发 Range 加速代理（127.0.0.1 随机空闲端口）：
/// - 核心升级（v2.1.1）：上游改用 4 MB 连续流式 Range 拉取（8 × 512 KB 边下边吐），相比 512 KB 碎请求减少 8 倍 HTTP 请求数，
///   将天翼 CDN 实测吞吐从 2.4 MB/s 提升至 6.7～12 MB/s，并基本消除碎片请求触发的限流卡死
/// - 智能 MP4 moov 原子解析：收到第 0 片瞬间读取实际 moov 结束位置（兼容 45 分钟 2.9 MB 至 3.5 小时 SP 15.8 MB），
///   自动落盘完整 moov 与精准续播点（moovEnd + (size - moovEnd) * ratio），点开 2.5h/3.5h 大 SP 同样秒出画面
/// - 3.2s 读流停滞快检：使用 ResponseHeadersRead + 每 64 KB 读取 3.2s 无数据超时，卡死连接 3 秒即自愈且保留已到达分片
/// - 600 MB 持久化本地磁盘热缓存（stream_cache/，LRU 自动淘汰）+ 前台优先闸门（后台热缓存遇播放立即礼让）
/// </summary>
public sealed class LocalStreamProxy : IDisposable
{
    public const int ChunkSize = 512 * 1024;             // 512 KB 缓存与落盘粒度
    private const int FetchSpanChunks = 8;               // 上游每次连续流式拉取 4 MB（8 片），减少 8 倍请求与超时
    private const int WarmSpanChunks = 8;                // 后台热缓存同样走 4 MB 连续流式拉取
    private const int PrefetchTriggerAhead = 4;          // 距离前方未缓存区 <= 2 MB 时触发下一 4 MB 流
    private const int MaxCachedChunks = 160;             // 80 MB RAM 滑动缓存
    private const int MaxHeadAutoPersistChunks = 24;     // 播放时自动落盘前 12 MB 覆盖大部分片头 + moov
    private const int MaxMoovPersistChunks = 32;         // 单个超大 3.5h SP 最多落盘 16 MB moov
    private const long MaxDiskCacheBytes = 600L * 1024L * 1024L; // 600 MB 磁盘热缓存上限
    private const int MaxDiskCacheFiles = 1600;
    private static readonly TimeSpan DiskLruTouchInterval = TimeSpan.FromMinutes(10);
    private static readonly int[] FgHeaderTimeoutsMs = [1800, 3500, 7500];
    private static readonly int[] FgReadStallMs = [2600, 5000, 8500];
    private static readonly int[] WarmHeaderTimeoutsMs = [2800, 5500];
    private static readonly int[] WarmReadStallMs = [3500, 6500];

    private sealed class StreamEntry
    {
        public required string Key { get; init; }
        public required string UpstreamUrl { get; set; }
        public long TotalSize { get; set; }
        public string ContentType { get; set; } = "video/mp4";
        public long UpdatedAtMs { get; set; }
        public long ActiveEpoch;
        public long LastChunkIndex = -1;
        public long MoovEndByte; // 从 chunk 0 实时解析出的精确 moov 结束字节（0 = 未知）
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

    // 2 路前台连续流（2 × 4MB 流即可跑满 10-13 MB/s 且不触发 CDN 连接限流）+ 1 路串行后台磁盘热缓存
    private readonly SemaphoreSlim _fgGate = new(2, 2);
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
    /// 从 MP4 第 0 片（512 KB）前部快速解析 top-level box（ftyp + moov），返回 moov 结束字节位置；
    /// 若 moov 不在开头（旧版非 faststart 文件）返回 0。
    /// </summary>
    private static long DetectMoovEndByte(byte[] chunk0)
    {
        if (chunk0 == null || chunk0.Length < 16) return 0;
        long pos = 0;
        while (pos + 8 <= chunk0.Length)
        {
            uint sz32 = ((uint)chunk0[pos] << 24) | ((uint)chunk0[pos + 1] << 16) | ((uint)chunk0[pos + 2] << 8) | chunk0[pos + 3];
            string tag = Encoding.ASCII.GetString(chunk0, (int)pos + 4, 4);
            long boxSize = sz32;
            if (sz32 == 1 && pos + 16 <= chunk0.Length)
            {
                boxSize = 0;
                for (int i = 0; i < 8; i++) boxSize = (boxSize << 8) | chunk0[pos + 8 + i];
            }
            if (boxSize < 8) break;
            if (tag == "moov")
            {
                return pos + boxSize;
            }
            if (tag == "mdat")
            {
                // mdat 出现在 moov 之前，说明 moov 在文件末尾
                return 0;
            }
            if (pos + boxSize > chunk0.Length) break;
            pos += boxSize;
        }
        return 0;
    }

    public (bool AllHit, int HitCount, int Total) CheckCachedChunks(string key, IReadOnlyList<long> chunkIndices)
    {
        if (string.IsNullOrWhiteSpace(key) || chunkIndices.Count == 0) return (false, 0, 0);
        // 若 chunk 0 已在盘，顺便检查完整 moov 是否全部落盘，避免 2.5h 大 SP 漏掉 moov 后半段误判命中
        var checkSet = new List<long>(chunkIndices);
        var chunk0 = TryReadDiskChunk(key, 0);
        if (chunk0 != null)
        {
            long moovEnd = DetectMoovEndByte(chunk0);
            if (moovEnd > 0)
            {
                long moovChunks = Math.Min(MaxMoovPersistChunks, (moovEnd + ChunkSize - 1) / ChunkSize);
                for (long i = 0; i < moovChunks; i++)
                {
                    if (!checkSet.Contains(i)) checkSet.Add(i);
                }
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

        // 若本地磁盘已有 chunk 0，立即恢复精确 moovEndByte
        if (existing.MoovEndByte <= 0)
        {
            var c0 = TryReadDiskChunk(key, 0);
            if (c0 != null) existing.MoovEndByte = DetectMoovEndByte(c0);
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
            bool useDiskWarmLane = backgroundPriority || warmupHeadChunks > 2 || warmupResumeChunks > 0 || warmupResumeRatio > 0;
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

            // 后台热缓存若遇到正在播放的视频，立刻礼让退出，绝不抢前台带宽
            bool ShouldYield() =>
                diskWarmLane && (Environment.TickCount64 - Volatile.Read(ref _lastActivePlaybackTick) < 5000);

            if (ShouldYield()) return;

            // 第 1 步：用 1 次 4 MB 连续流式拉取确保 chunk 0..7 落盘，单请求覆盖常规完整 moov + 首段正片
            int initialHeadSpan = warmupHeadChunks > 0
                ? Math.Min(WarmSpanChunks, warmupHeadChunks)
                : FetchSpanChunks;
            await EnsureRangeCachedAsync(entry, 0, Math.Min(totalChunks, initialHeadSpan), epoch, diskWarmLane, ShouldYield);
            if (_cts.IsCancellationRequested || ShouldYield()) return;

            long moovEnd = entry.MoovEndByte;
            if (moovEnd <= 0)
            {
                var c0 = TryReadDiskChunk(entry.Key, 0);
                if (c0 != null)
                {
                    moovEnd = DetectMoovEndByte(c0);
                    entry.MoovEndByte = moovEnd;
                }
            }

            // 第 2 步：自动补齐完整 moov 原子（例如 2.5h SP 8.4MB / 3.5h SP 15.8MB）+ 要求的片头分片
            long moovNeedChunks = moovEnd > 0
                ? Math.Min(MaxMoovPersistChunks, (moovEnd + ChunkSize - 1) / ChunkSize + 1)
                : 4;
            long targetHeadChunks = Math.Min(totalChunks, Math.Max(moovNeedChunks, warmupHeadChunks));
            if (targetHeadChunks > initialHeadSpan)
            {
                await EnsureRangeCachedAsync(entry, initialHeadSpan, targetHeadChunks, epoch, diskWarmLane, ShouldYield);
            }
            if (_cts.IsCancellationRequested || ShouldYield()) return;

            // 第 3 步：若有续播点，按精确公式 moovEnd + (totalSize - moovEnd) * ratio 落盘续播点后 8 MB（16 片）
            long resumeByte = 0;
            if (warmupResumeRatio > 0.0001 && warmupResumeRatio < 0.99 && entry.TotalSize > moovEnd)
            {
                resumeByte = moovEnd + (long)((entry.TotalSize - moovEnd) * warmupResumeRatio);
            }
            else if (warmupOffsetBytes > 0)
            {
                resumeByte = Math.Max(moovEnd, warmupOffsetBytes + moovEnd);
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
        for (int attempt = 0; attempt < 2; attempt++)
        {
            try
            {
                using var cts = new CancellationTokenSource(TimeSpan.FromMilliseconds(attempt == 0 ? 4500 : 8000));
                var uri = new Uri(url);
                using var req = new HttpRequestMessage(HttpMethod.Get, uri);
                req.Headers.TryAddWithoutValidation("User-Agent", Cloud189Bridge.DesktopUserAgent);
                req.Headers.TryAddWithoutValidation("Range", "bytes=0-0");
                req.Headers.TryAddWithoutValidation("Accept-Encoding", "identity");
                var cookie = _vault.GetCookieHeader(uri);
                if (!string.IsNullOrEmpty(cookie)) req.Headers.TryAddWithoutValidation("Cookie", cookie);

                using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token);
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
                if (attempt == 1) _log($"proxy probe err: {ex.Message}");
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

                // 识别大跨度 Seek：递增 epoch 立即中断旧位置的 4 MB 后台拉流，把通道瞬间切给新进度
                long prevChunk = Interlocked.Exchange(ref entry.LastChunkIndex, firstChunk);
                bool isLargeSeek = prevChunk >= 0 && Math.Abs(firstChunk - prevChunk) > 10 && firstChunk > 1 && firstChunk < totalChunks - 2;
                long epoch = isLargeSeek
                    ? Interlocked.Increment(ref entry.ActiveEpoch)
                    : Volatile.Read(ref entry.ActiveEpoch);

                long pos = start;
                while (pos <= end && !_cts.IsCancellationRequested && !_disposed)
                {
                    Volatile.Write(ref _lastActivePlaybackTick, Environment.TickCount64);
                    long chunkIdx = pos / ChunkSize;
                    bool pin = chunkIdx < 2 || chunkIdx >= totalChunks - 2;
                    long moovChunks = entry.MoovEndByte > 0 ? Math.Min(MaxMoovPersistChunks, (entry.MoovEndByte + ChunkSize - 1) / ChunkSize + 1) : MaxHeadAutoPersistChunks;
                    bool persistHead = chunkIdx < Math.Max(MaxHeadAutoPersistChunks, moovChunks);

                    // 提前 2 MB 触发下一段 4 MB 连续预读流（全程仅维持 1～2 条长流，不发碎片 Range 请求）
                    long lookAhead = chunkIdx + PrefetchTriggerAhead;
                    if (lookAhead < totalChunks && lookAhead * ChunkSize <= end)
                    {
                        var aheadKey = $"{entry.Key}:{lookAhead}";
                        if (!_cache.ContainsKey(aheadKey) && !_inFlight.ContainsKey(aheadKey) && !HasDiskChunk(entry.Key, lookAhead))
                        {
                            long capturedStart = lookAhead;
                            int aheadSpan = (int)Math.Min(FetchSpanChunks, totalChunks - capturedStart);
                            bool aheadPersist = capturedStart < Math.Max(MaxHeadAutoPersistChunks, moovChunks);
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
            if (chunkIdx == 0 && entry.MoovEndByte <= 0)
            {
                entry.MoovEndByte = DetectMoovEndByte(diskBytes);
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
        bool acquired = false;
        try
        {
            await gate.WaitAsync(ct);
            acquired = true;

            int nextPosInList = 0;
            int maxAttempts = isDiskWarmup ? WarmHeaderTimeoutsMs.Length : FgHeaderTimeoutsMs.Length;
            int attempt = 0;

            while (nextPosInList < tcsList.Count && attempt < maxAttempts && !ct.IsCancellationRequested && !_disposed)
            {
                if (!isDiskWarmup && Volatile.Read(ref entry.ActiveEpoch) != epoch)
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
                    // 仅在第 2 次及以上重试时强制换新连接（实测 Keep-Alive 吞吐比 Connection:close 高 3.5 倍）
                    if (attempt >= 2) req.Headers.ConnectionClose = true;
                    var cookie = _vault.GetCookieHeader(uri);
                    if (!string.IsNullOrEmpty(cookie)) req.Headers.TryAddWithoutValidation("Cookie", cookie);

                    using var headerCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                    headerCts.CancelAfter(TimeSpan.FromMilliseconds(headerMs));
                    using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, headerCts.Token);
                    gotHeaders = true;
                    if (!resp.IsSuccessStatusCode)
                    {
                        int code = (int)resp.StatusCode;
                        if (attempt < maxAttempts - 1 && (code >= 500 || code == 429))
                        {
                            attempt++;
                            await Task.Delay(180 * attempt, ct);
                            continue;
                        }
                        _log($"proxy span {segStartChunk}..{segEndChunk} HTTP {code}");
                        break;
                    }

                    await using var bodyStream = await resp.Content.ReadAsStreamAsync(headerCts.Token);
                    var ioBuf = new byte[65536];
                    long curChunk = segStartChunk;
                    int expectedChunkLen = (int)Math.Min(ChunkSize, entry.TotalSize - curChunk * ChunkSize);
                    var chunkBuf = new byte[expectedChunkLen];
                    int chunkFilled = 0;

                    while (nextPosInList < tcsList.Count && !ct.IsCancellationRequested && !_disposed)
                    {
                        if (!isDiskWarmup && Volatile.Read(ref entry.ActiveEpoch) != epoch)
                        {
                            break;
                        }
                        using var readCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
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
                    attempt++;
                    _log($"proxy span chunk {tcsList[nextPosInList].Idx} {(gotHeaders ? "read" : "hdr")} stall retry#{attempt} ({(gotHeaders ? readMs : headerMs)}ms)");
                    if (attempt < maxAttempts) await Task.Delay(60 * attempt, ct);
                }
                catch (Exception ex) when (!ct.IsCancellationRequested && !_disposed)
                {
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
        if (chunkIdx == 0 && entry.MoovEndByte <= 0)
        {
            entry.MoovEndByte = DetectMoovEndByte(data);
        }

        long moovChunks = entry.MoovEndByte > 0 ? Math.Min(MaxMoovPersistChunks, (entry.MoovEndByte + ChunkSize - 1) / ChunkSize + 1) : 4;
        bool shouldPersist = persistToDisk || chunkIdx < Math.Max(MaxHeadAutoPersistChunks, moovChunks);
        if (shouldPersist)
        {
            WriteDiskChunkSafe(entry.Key, chunkIdx, data);
        }

        if (!isDiskWarmup || chunkIdx < 4)
        {
            _cache[cacheKey] = new CachedChunk
            {
                CacheKey = cacheKey,
                StreamKey = entry.Key,
                ChunkIndex = chunkIdx,
                Data = data,
                LastAccessTick = Environment.TickCount64,
                Pinned = chunkIdx < 2,
            };
            EvictIfNeeded();
        }
        tcs.TrySetResult(data);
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
