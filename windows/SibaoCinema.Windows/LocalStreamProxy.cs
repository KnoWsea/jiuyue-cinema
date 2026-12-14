using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;

namespace SibaoCinema.Windows;

/// <summary>
/// 本机多线程并发 Range 流媒体加速代理（127.0.0.1 随机空闲端口）：
/// - 512 KB 固定分片 + 6 线程并发预读窗口，把天翼单连接限速拉满到满速宽带（10MB/s+）
/// - 64 MB 滑动内存缓存 + 自动常驻首片与末尾 2 片（MP4 头/尾 moov 索引零延迟命中）
/// - Seek 跳转时通过 epoch 代际号立即取消旧位置后台预读，把全部并发线程瞬间切给新进度
/// - 严格绑定 127.0.0.1 仅本机回环访问，退出自动释放全部连接与内存
/// </summary>
public sealed class LocalStreamProxy : IDisposable
{
    private const int ChunkSize = 512 * 1024; // 512 KB per chunk -> ~80-150ms first-byte latency
    private const int PrefetchAhead = 6;      // 6 concurrent workers -> saturates 10 MB/s+
    private const int MaxCachedChunks = 128;  // 64 MB max RAM cache on Windows Desktop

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
    private readonly Action<string> _log;
    private readonly TcpListener _listener;
    private readonly CancellationTokenSource _cts = new();
    private readonly SemaphoreSlim _workerGate = new(PrefetchAhead, PrefetchAhead);

    private readonly ConcurrentDictionary<string, StreamEntry> _streams = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, CachedChunk> _cache = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, Task<byte[]?>> _inFlight = new(StringComparer.Ordinal);

    private static readonly Regex RangeRegex = new(@"bytes=(\d*)-(\d*)", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex ContentRangeTotalRegex = new(@"/(\d+)\s*$", RegexOptions.Compiled);

    public int Port { get; }

    public LocalStreamProxy(HttpClient sharedHttp, CookieVault vault, Action<string> log)
    {
        _http = sharedHttp;
        _vault = vault;
        _log = log;

        _listener = new TcpListener(IPAddress.Loopback, 0);
        _listener.Start(64);
        Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        _log($"LocalStreamProxy listening on http://127.0.0.1:{Port}/");

        _ = Task.Run(AcceptLoopAsync);
    }

    public async Task<(string ProxyUrl, long TotalSize, string ContentType)> PrepareStreamAsync(
        string key,
        string upstreamUrl,
        long knownTotalSize,
        bool warmup)
    {
        long totalSize = knownTotalSize;
        string contentType = "video/mp4";

        if (totalSize <= 0)
        {
            (totalSize, contentType) = await ProbeUpstreamAsync(upstreamUrl);
        }

        if (totalSize <= 0)
        {
            // 上游不支持 Range 或无 Content-Length，直接退回直链播放
            return (upstreamUrl, 0, contentType);
        }

        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var existing = _streams.TryGetValue(key, out var old) ? old : null;
        if (existing != null && !string.Equals(existing.UpstreamUrl, upstreamUrl, StringComparison.Ordinal))
        {
            // 上游直链刷新（如换了新 CDN 地址），仅更新 URL，保留已缓存的有效分片
            existing.UpstreamUrl = upstreamUrl;
            existing.TotalSize = totalSize;
            existing.ContentType = contentType;
            existing.UpdatedAtMs = now;
        }
        else if (existing == null)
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
        else
        {
            existing.TotalSize = totalSize;
            existing.UpdatedAtMs = now;
        }

        if (warmup)
        {
            // 后台静默预热首片（0..512KB）与末尾 2 片（应对 moov 在文件尾部的 MP4），不阻塞调用方
            var entry = existing;
            var totalChunks = (entry.TotalSize + ChunkSize - 1) / ChunkSize;
            var epoch = Volatile.Read(ref entry.ActiveEpoch);
            _ = Task.Run(() => TriggerPrefetchChunk(entry, 0, epoch, pin: true));
            if (totalChunks >= 2)
            {
                _ = Task.Run(() => TriggerPrefetchChunk(entry, totalChunks - 1, epoch, pin: true));
            }
            if (totalChunks >= 3)
            {
                _ = Task.Run(() => TriggerPrefetchChunk(entry, totalChunks - 2, epoch, pin: true));
            }
        }

        var proxyUrl = $"http://127.0.0.1:{Port}/stream?key={Uri.EscapeDataString(key)}&t={now}";
        return (proxyUrl, totalSize, contentType);
    }

    private async Task<(long TotalSize, string ContentType)> ProbeUpstreamAsync(string url)
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(12));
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

                // 识别大跨度 Seek：递增 epoch 取消旧位置后台预读队列，把全部 6 线程瞬间让给新位置
                long prevChunk = Interlocked.Exchange(ref entry.LastChunkIndex, firstChunk);
                bool isLargeSeek = prevChunk >= 0 && Math.Abs(firstChunk - prevChunk) > 6 && firstChunk > 1 && firstChunk < totalChunks - 2;
                long epoch = isLargeSeek
                    ? Interlocked.Increment(ref entry.ActiveEpoch)
                    : Volatile.Read(ref entry.ActiveEpoch);

                long pos = start;
                while (pos <= end && !_cts.IsCancellationRequested)
                {
                    long chunkIdx = pos / ChunkSize;
                    bool pin = chunkIdx == 0 || chunkIdx >= totalChunks - 2;

                    // 启动后续并发预读窗口（最高 6 线程同时拉取）
                    for (int ahead = 1; ahead <= PrefetchAhead; ahead++)
                    {
                        long targetIdx = chunkIdx + ahead;
                        if (targetIdx < totalChunks && targetIdx * ChunkSize <= end + (long)PrefetchAhead * ChunkSize)
                        {
                            long capturedIdx = targetIdx;
                            _ = Task.Run(() => TriggerPrefetchChunk(entry, capturedIdx, epoch, pin: capturedIdx >= totalChunks - 2));
                        }
                    }

                    var chunkData = await GetChunkAsync(entry, chunkIdx, epoch, pin, isPrefetch: false, _cts.Token);
                    if (chunkData == null || chunkData.Length == 0)
                    {
                        // 上游失败（如 CDN 过期），主动断开让播放器触发 onError 刷新直链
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
                // 浏览器/播放器拖动进度主动断开旧 Range 连接，属正常现象
            }
            catch (SocketException)
            {
                // 同上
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

    private void TriggerPrefetchChunk(StreamEntry entry, long chunkIdx, long epoch, bool pin)
    {
        var cacheKey = $"{entry.Key}:{chunkIdx}";
        if (_cache.ContainsKey(cacheKey) || _inFlight.ContainsKey(cacheKey)) return;
        if (Volatile.Read(ref entry.ActiveEpoch) != epoch && !pin) return;
        _ = GetChunkAsync(entry, chunkIdx, epoch, pin, isPrefetch: true, _cts.Token);
    }

    private Task<byte[]?> GetChunkAsync(StreamEntry entry, long chunkIdx, long epoch, bool pin, bool isPrefetch, CancellationToken ct)
    {
        var cacheKey = $"{entry.Key}:{chunkIdx}";
        if (_cache.TryGetValue(cacheKey, out var cached))
        {
            cached.LastAccessTick = Environment.TickCount64;
            if (pin) cached.Pinned = true;
            return Task.FromResult<byte[]?>(cached.Data);
        }

        return _inFlight.GetOrAdd(cacheKey, _ => DownloadChunkCoreAsync(entry, chunkIdx, cacheKey, epoch, pin, isPrefetch, ct));
    }

    private async Task<byte[]?> DownloadChunkCoreAsync(
        StreamEntry entry,
        long chunkIdx,
        string cacheKey,
        long epoch,
        bool pin,
        bool isPrefetch,
        CancellationToken ct)
    {
        try
        {
            await _workerGate.WaitAsync(ct);
            try
            {
                // 等待并发门锁期间可能已经被旧 Seek 淘汰，或已被其他路径命中缓存
                if (_cache.TryGetValue(cacheKey, out var hit))
                {
                    hit.LastAccessTick = Environment.TickCount64;
                    return hit.Data;
                }
                if (isPrefetch && !pin && Volatile.Read(ref entry.ActiveEpoch) != epoch)
                {
                    return null;
                }

                long start = chunkIdx * ChunkSize;
                long end = Math.Min(entry.TotalSize - 1, start + ChunkSize - 1);
                if (start > end) return null;

                for (int attempt = 0; attempt < 2; attempt++)
                {
                    try
                    {
                        using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                        reqCts.CancelAfter(TimeSpan.FromSeconds(18));
                        var uri = new Uri(entry.UpstreamUrl);
                        using var req = new HttpRequestMessage(HttpMethod.Get, uri);
                        req.Headers.TryAddWithoutValidation("User-Agent", Cloud189Bridge.DesktopUserAgent);
                        req.Headers.TryAddWithoutValidation("Range", $"bytes={start}-{end}");
                        req.Headers.TryAddWithoutValidation("Accept-Encoding", "identity");
                        var cookie = _vault.GetCookieHeader(uri);
                        if (!string.IsNullOrEmpty(cookie)) req.Headers.TryAddWithoutValidation("Cookie", cookie);

                        using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseContentRead, reqCts.Token);
                        if (!resp.IsSuccessStatusCode)
                        {
                            if (attempt == 0 && (int)resp.StatusCode >= 500) continue;
                            _log($"proxy chunk {chunkIdx} HTTP {(int)resp.StatusCode}");
                            return null;
                        }

                        var data = await resp.Content.ReadAsByteArrayAsync(reqCts.Token);
                        if (data.Length == 0) continue;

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
                        return data;
                    }
                    catch (Exception ex) when (attempt == 0 && !ct.IsCancellationRequested)
                    {
                        _log($"proxy chunk {chunkIdx} retry: {ex.Message}");
                        await Task.Delay(120, ct);
                    }
                }
                return null;
            }
            finally
            {
                _workerGate.Release();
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
        try { _workerGate.Dispose(); } catch { }
    }
}
