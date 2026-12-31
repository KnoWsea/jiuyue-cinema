using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;

namespace SibaoCinema.Windows;

/// <summary>
/// 本机多线程并发 Range 流媒体加速代理（127.0.0.1 随机空闲端口）：
/// - 512 KB 固定分片 + 前台播放优先通道（3 路专享）与后台预读通道（3 路独立），前台关键分片绝不被后台预读堵死
/// - 去掉盲目拉取大文件末尾 2 片（避免触发天翼冷 CDN 回源卡死）；非 faststart 老片由播放器按需实时拉取并常驻
/// - 快速故障恢复：单片超时从 18s 优化为 5.5s -> 9s -> 14s 三次渐进重试（重试时强制换新连接）
/// - 持久化本地磁盘热缓存（stream_cache/，600 MB LRU）：支持按需落盘片头/续播点 15～20 秒，重启 App 秒开零等待
/// </summary>
public sealed class LocalStreamProxy : IDisposable
{
    public const int ChunkSize = 512 * 1024;           // 512 KB per chunk
    private const int PrefetchAheadStartup = 2;        // 起播前 2 片温和并发，避免冷 CDN 节点瞬间限流
    private const int PrefetchAheadSteady = 4;         // 稳态 4 路并发，跑满宽带同时大幅降低断流率
    private const int MaxCachedChunks = 128;           // 64 MB max RAM cache on Windows Desktop
    private const int MaxHeadAutoPersistChunks = 16;   // 正常播放时自动落盘前 8 MB（~15-20秒），二次重看秒开
    private const long MaxDiskCacheBytes = 600L * 1024L * 1024L; // 600 MB 持久化磁盘热缓存上限
    private const int MaxDiskCacheFiles = 1500;
    private static readonly TimeSpan DiskLruTouchInterval = TimeSpan.FromMinutes(10);
    private static readonly int[] AttemptTimeoutsMs = [5500, 9000, 14000];

    private sealed class StreamEntry
    {
        public required string Key { get; init; }
        public required string UpstreamUrl { get; set; }
        public long TotalSize { get; set; }
        public string ContentType { get; set; } = "video/mp4";
        public long UpdatedAtMs { get; set; }
        public long ActiveEpoch;
        public long LastChunkIndex = -1;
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

    // 三级隔离并发闸门：前台播放专享 3 路 + 播放预读 3 路 + 低优先级磁盘热缓存 2 路
    private readonly SemaphoreSlim _fgGate = new(3, 3);
    private readonly SemaphoreSlim _bgGate = new(3, 3);
    private readonly SemaphoreSlim _warmGate = new(2, 2);

    private readonly ConcurrentDictionary<string, StreamEntry> _streams = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, CachedChunk> _cache = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, Task<byte[]?>> _inFlight = new(StringComparer.Ordinal);

    private long _lastActivePlaybackTick;
    private long _lastDiskEvictTick;
    private int _diskEvicting;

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
        _log($"LocalStreamProxy listening on http://127.0.0.1:{Port}/ (diskCache={_diskCacheDir})");

        _ = Task.Run(AcceptLoopAsync);
    }

    public (bool AllHit, int HitCount, int Total) CheckCachedChunks(string key, IReadOnlyList<long> chunkIndices)
    {
        if (string.IsNullOrWhiteSpace(key) || chunkIndices.Count == 0) return (false, 0, 0);
        int hits = 0;
        foreach (var idx in chunkIndices)
        {
            if (idx < 0) continue;
            var cacheKey = $"{key}:{idx}";
            if (_cache.ContainsKey(cacheKey) || HasDiskChunk(key, idx))
            {
                hits++;
            }
        }
        return (hits == chunkIndices.Count, hits, chunkIndices.Count);
    }

    public async Task<(string ProxyUrl, long TotalSize, string ContentType, int CachedHeadChunks)> PrepareStreamAsync(
        string key,
        string upstreamUrl,
        long knownTotalSize,
        bool warmup,
        int warmupHeadChunks = 0,
        long warmupOffsetBytes = 0,
        int warmupResumeChunks = 0,
        bool backgroundPriority = false)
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

        long totalChunks = (totalSize + ChunkSize - 1) / ChunkSize;
        int cachedHead = 0;
        for (long i = 0; i < Math.Min(4, totalChunks); i++)
        {
            if (_cache.ContainsKey($"{key}:{i}") || HasDiskChunk(key, i)) cachedHead++;
        }

        // 构造待预热分片列表（彻底取消盲目预读文件末尾 2 片，避免冷 CDN 节点回源卡死）
        var targets = new List<long>();
        var targetSet = new HashSet<long>();
        void AddRange(long startChunk, int count)
        {
            int safeCount = Math.Clamp(count, 0, 32);
            for (int i = 0; i < safeCount; i++)
            {
                long c = startChunk + i;
                if (c >= 0 && c < totalChunks && targetSet.Add(c))
                {
                    targets.Add(c);
                }
            }
        }

        if (warmupHeadChunks > 0)
        {
            AddRange(0, warmupHeadChunks);
        }
        else if (warmup)
        {
            // 点播放/详情页快捷预热：仅预热片头 0..1（1 MB），不抢占首帧并发
            AddRange(0, 2);
        }

        if (warmupOffsetBytes > 0 && warmupResumeChunks > 0)
        {
            // 续播点精准热缓存：先保底前 4 片（2 MB moov 索引），再缓存续播位置起的 N 片
            AddRange(0, 4);
            long offsetChunk = Math.Clamp(warmupOffsetBytes / ChunkSize, 0, Math.Max(0, totalChunks - 1));
            AddRange(offsetChunk, warmupResumeChunks);
        }

        if (targets.Count > 0)
        {
            var entry = existing;
            var epoch = Volatile.Read(ref entry.ActiveEpoch);
            bool useDiskWarmLane = backgroundPriority || warmupHeadChunks > 2 || warmupResumeChunks > 0;
            _ = Task.Run(() => RunWarmupPlanAsync(entry, targets, epoch, useDiskWarmLane));
        }

        var proxyUrl = $"http://127.0.0.1:{Port}/stream?key={Uri.EscapeDataString(key)}&t={now}";
        return (proxyUrl, totalSize, contentType, cachedHead);
    }

    private async Task RunWarmupPlanAsync(StreamEntry entry, List<long> chunks, long epoch, bool diskWarmLane)
    {
        foreach (var chunkIdx in chunks)
        {
            if (_cts.IsCancellationRequested) return;
            var cacheKey = $"{entry.Key}:{chunkIdx}";
            if (_cache.ContainsKey(cacheKey) || HasDiskChunk(entry.Key, chunkIdx))
            {
                continue;
            }
            if (diskWarmLane)
            {
                // 若用户当前正在播放视频，后台热缓存主动礼让，绝不抢占前台观看带宽
                if (Environment.TickCount64 - Volatile.Read(ref _lastActivePlaybackTick) < 5000)
                {
                    await Task.Delay(1500, _cts.Token).ConfigureAwait(false);
                    if (Environment.TickCount64 - Volatile.Read(ref _lastActivePlaybackTick) < 5000)
                    {
                        return;
                    }
                }
                await GetChunkAsync(entry, chunkIdx, epoch, pin: chunkIdx < 2, isPrefetch: true, isDiskWarmup: true, persistToDisk: true, _cts.Token).ConfigureAwait(false);
            }
            else
            {
                _ = GetChunkAsync(entry, chunkIdx, epoch, pin: chunkIdx < 2, isPrefetch: true, isDiskWarmup: false, persistToDisk: true, _cts.Token);
            }
        }
    }

    private async Task<(long TotalSize, string ContentType)> ProbeUpstreamAsync(string url)
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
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
            _log($"proxy probe err: {ex.Message}");
        }
        return (0, "video/mp4");
    }

    private async Task AcceptLoopAsync()
    {
        while (!_cts.IsCancellationRequested)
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
            catch (OperationCanceledException)
            {
                break;
            }
            catch (ObjectDisposedException)
            {
                break;
            }
            catch (Exception ex)
            {
                client?.Dispose();
                _log($"proxy accept err: {ex.Message}");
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

                // 识别大跨度 Seek：递增 epoch 取消旧位置后台预读，立刻把全部带宽让给新进度
                long prevChunk = Interlocked.Exchange(ref entry.LastChunkIndex, firstChunk);
                bool isLargeSeek = prevChunk >= 0 && Math.Abs(firstChunk - prevChunk) > 6 && firstChunk > 1 && firstChunk < totalChunks - 2;
                long epoch = isLargeSeek
                    ? Interlocked.Increment(ref entry.ActiveEpoch)
                    : Volatile.Read(ref entry.ActiveEpoch);

                long pos = start;
                while (pos <= end && !_cts.IsCancellationRequested)
                {
                    Volatile.Write(ref _lastActivePlaybackTick, Environment.TickCount64);
                    long chunkIdx = pos / ChunkSize;
                    bool pin = chunkIdx < 2 || chunkIdx >= totalChunks - 2;
                    bool persistHead = chunkIdx < MaxHeadAutoPersistChunks;

                    // 起播瞬间温和 2 路预读，稳态 4 路并发预读，走独立后台闸门不阻挡前台关键分片
                    int aheadLimit = chunkIdx <= 1 ? PrefetchAheadStartup : PrefetchAheadSteady;
                    for (int ahead = 1; ahead <= aheadLimit; ahead++)
                    {
                        long targetIdx = chunkIdx + ahead;
                        if (targetIdx < totalChunks && targetIdx * ChunkSize <= end + (long)aheadLimit * ChunkSize)
                        {
                            long capturedIdx = targetIdx;
                            bool capPersist = capturedIdx < MaxHeadAutoPersistChunks;
                            _ = Task.Run(() => TriggerPrefetchChunk(entry, capturedIdx, epoch, pin: capturedIdx >= totalChunks - 2, persistToDisk: capPersist));
                        }
                    }

                    var chunkData = await GetChunkAsync(entry, chunkIdx, epoch, pin, isPrefetch: false, isDiskWarmup: false, persistToDisk: persistHead, _cts.Token);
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
            catch (IOException)
            {
                // 播放器拖动进度主动断开旧 Range 连接，属正常现象
            }
            catch (SocketException)
            {
            }
            catch (OperationCanceledException)
            {
            }
            catch (Exception ex)
            {
                _log($"proxy client err: {ex.Message}");
            }
        }
    }

    private void TriggerPrefetchChunk(StreamEntry entry, long chunkIdx, long epoch, bool pin, bool persistToDisk)
    {
        var cacheKey = $"{entry.Key}:{chunkIdx}";
        if (_cache.ContainsKey(cacheKey) || _inFlight.ContainsKey(cacheKey)) return;
        if (Volatile.Read(ref entry.ActiveEpoch) != epoch && !pin) return;
        _ = GetChunkAsync(entry, chunkIdx, epoch, pin, isPrefetch: true, isDiskWarmup: false, persistToDisk: persistToDisk, _cts.Token);
    }

    private Task<byte[]?> GetChunkAsync(
        StreamEntry entry,
        long chunkIdx,
        long epoch,
        bool pin,
        bool isPrefetch,
        bool isDiskWarmup,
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

        // 二级命中：本地持久化磁盘热缓存（< 0.5 ms，重启 App 依然秒开）
        var diskBytes = TryReadDiskChunk(entry.Key, chunkIdx);
        if (diskBytes != null && diskBytes.Length > 0)
        {
            if (!isDiskWarmup)
            {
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
            }
            return Task.FromResult<byte[]?>(diskBytes);
        }

        return _inFlight.GetOrAdd(
            cacheKey,
            _ => DownloadChunkCoreAsync(entry, chunkIdx, cacheKey, epoch, pin, isPrefetch, isDiskWarmup, persistToDisk, ct));
    }

    private async Task<byte[]?> DownloadChunkCoreAsync(
        StreamEntry entry,
        long chunkIdx,
        string cacheKey,
        long epoch,
        bool pin,
        bool isPrefetch,
        bool isDiskWarmup,
        bool persistToDisk,
        CancellationToken ct)
    {
        var gate = isDiskWarmup ? _warmGate : (isPrefetch ? _bgGate : _fgGate);
        try
        {
            await gate.WaitAsync(ct);
            try
            {
                if (_cache.TryGetValue(cacheKey, out var hit))
                {
                    hit.LastAccessTick = Environment.TickCount64;
                    return hit.Data;
                }
                var diskHit = TryReadDiskChunk(entry.Key, chunkIdx);
                if (diskHit != null && diskHit.Length > 0)
                {
                    return diskHit;
                }
                if (isPrefetch && !isDiskWarmup && !pin && Volatile.Read(ref entry.ActiveEpoch) != epoch)
                {
                    return null;
                }

                long start = chunkIdx * ChunkSize;
                long end = Math.Min(entry.TotalSize - 1, start + ChunkSize - 1);
                if (start > end) return null;

                int maxAttempts = isDiskWarmup ? 2 : AttemptTimeoutsMs.Length;
                for (int attempt = 0; attempt < maxAttempts; attempt++)
                {
                    try
                    {
                        int timeoutMs = AttemptTimeoutsMs[Math.Min(attempt, AttemptTimeoutsMs.Length - 1)];
                        using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                        reqCts.CancelAfter(TimeSpan.FromMilliseconds(timeoutMs));
                        var uri = new Uri(entry.UpstreamUrl);
                        using var req = new HttpRequestMessage(HttpMethod.Get, uri);
                        req.Headers.TryAddWithoutValidation("User-Agent", Cloud189Bridge.DesktopUserAgent);
                        req.Headers.TryAddWithoutValidation("Range", $"bytes={start}-{end}");
                        req.Headers.TryAddWithoutValidation("Accept-Encoding", "identity");
                        if (attempt > 0)
                        {
                            // 重试时强制走新连接，避免复用已卡死的半开 TCP
                            req.Headers.ConnectionClose = true;
                        }
                        var cookie = _vault.GetCookieHeader(uri);
                        if (!string.IsNullOrEmpty(cookie)) req.Headers.TryAddWithoutValidation("Cookie", cookie);

                        using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, reqCts.Token);
                        if (!resp.IsSuccessStatusCode)
                        {
                            if (attempt < maxAttempts - 1 && ((int)resp.StatusCode >= 500 || (int)resp.StatusCode == 429))
                            {
                                await Task.Delay(180 * (attempt + 1), ct);
                                continue;
                            }
                            _log($"proxy chunk {chunkIdx} HTTP {(int)resp.StatusCode}");
                            return null;
                        }

                        var data = await resp.Content.ReadAsByteArrayAsync(reqCts.Token);
                        if (data.Length == 0) continue;

                        if (persistToDisk)
                        {
                            WriteDiskChunkSafe(entry.Key, chunkIdx, data);
                        }

                        if (!isDiskWarmup || chunkIdx < 2)
                        {
                            _cache[cacheKey] = new CachedChunk
                            {
                                CacheKey = cacheKey,
                                StreamKey = entry.Key,
                                ChunkIndex = chunkIdx,
                                Data = data,
                                LastAccessTick = Environment.TickCount64,
                                Pinned = pin,
                            };
                            EvictIfNeeded();
                        }
                        return data;
                    }
                    catch (Exception ex) when (attempt < maxAttempts - 1 && !ct.IsCancellationRequested)
                    {
                        _log($"proxy chunk {chunkIdx} retry#{attempt + 1}: {ex.Message}");
                        await Task.Delay(100 * (attempt + 1), ct);
                    }
                }
                return null;
            }
            finally
            {
                gate.Release();
            }
        }
        catch (OperationCanceledException)
        {
            return null;
        }
        finally
        {
            _inFlight.TryRemove(cacheKey, out _);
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
            var path = GetDiskChunkPath(key, chunkIdx);
            var fi = new FileInfo(path);
            return fi.Exists && fi.Length > 0;
        }
        catch
        {
            return false;
        }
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
                {
                    File.SetLastWriteTimeUtc(path, DateTime.UtcNow);
                }
            }
            catch { }
            return bytes;
        }
        catch
        {
            return null;
        }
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
        catch
        {
            // 磁盘写入异常静默降级，不影响正常播放
        }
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
            finally
            {
                Interlocked.Exchange(ref _diskEvicting, 0);
            }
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
        foreach (var v in victims)
        {
            _cache.TryRemove(v.CacheKey, out _);
        }
        if (_cache.Count > MaxCachedChunks + 16)
        {
            var oldestPinned = _cache.Values
                .OrderBy(c => c.LastAccessTick)
                .Take(_cache.Count - MaxCachedChunks)
                .ToList();
            foreach (var v in oldestPinned)
            {
                _cache.TryRemove(v.CacheKey, out _);
            }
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
        try { _cts.Cancel(); } catch { }
        try { _listener.Stop(); } catch { }
        _cache.Clear();
        _streams.Clear();
        try { _cts.Dispose(); } catch { }
        try { _fgGate.Dispose(); } catch { }
        try { _bgGate.Dispose(); } catch { }
        try { _warmGate.Dispose(); } catch { }
    }
}
