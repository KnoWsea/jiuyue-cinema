using System.Collections.Concurrent;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;

namespace SibaoCinema.Windows;

public sealed record DlnaDeviceInfo(
    string Id,
    string Name,
    string Manufacturer,
    string Host,
    string Location,
    string AvTransportUrl,
    string RenderingControlUrl
);

public sealed class DlnaCastStatus
{
    public string State { get; set; } = "UNKNOWN";
    public int Position { get; set; }
    public int Duration { get; set; }
    public int Volume { get; set; } = -1;
}

/// <summary>
/// Windows 桌面端局域网 DLNA / UPnP 投屏引擎：
/// - 枚举全部活跃 IPv4 局域网网卡分别发送 SSDP M-SEARCH（避免虚拟网卡/VPN 吞掉组播包）
/// - 并行抓取设备描述 XML，支持标准 AVTransport:1 与 RenderingControl:1 SOAP 遥控
/// </summary>
public sealed class DlnaCaster
{
    private const string AvTransportNs = "urn:schemas-upnp-org:service:AVTransport:1";
    private const string RenderingControlNs = "urn:schemas-upnp-org:service:RenderingControl:1";
    private static readonly IPEndPoint SsdpEndpoint = new(IPAddress.Parse("239.255.255.250"), 1900);

    private readonly HttpClient _http;
    private readonly ConcurrentDictionary<string, DlnaDeviceInfo> _devices = new(StringComparer.Ordinal);

    public DlnaCaster()
    {
        var handler = new SocketsHttpHandler
        {
            UseProxy = false,
            AllowAutoRedirect = true,
            ConnectTimeout = TimeSpan.FromSeconds(3),
        };
        _http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(5) };
    }

    public List<IPAddress> GetLanIpv4Addresses()
    {
        var result = new List<IPAddress>();
        try
        {
            foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (nic.OperationalStatus != OperationalStatus.Up) continue;
                if (nic.NetworkInterfaceType == NetworkInterfaceType.Loopback ||
                    nic.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
                var desc = (nic.Description ?? "").ToLowerInvariant();
                if (desc.Contains("hyper-v") || desc.Contains("wsl") || desc.Contains("virtual") || desc.Contains("vmware"))
                    continue;

                foreach (var ua in nic.GetIPProperties().UnicastAddresses)
                {
                    if (ua.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(ua.Address))
                    {
                        result.Add(ua.Address);
                    }
                }
            }
        }
        catch { }
        return result;
    }

    public string GetPrimaryLanIp()
    {
        var list = GetLanIpv4Addresses();
        return list.Count > 0 ? list[0].ToString() : "";
    }

    public async Task<List<DlnaDeviceInfo>> DiscoverAsync(int timeoutMs = 2400)
    {
        int scanMs = Math.Clamp(timeoutMs, 1200, 5000);
        var locations = new ConcurrentDictionary<string, byte>(StringComparer.OrdinalIgnoreCase);

        var localIps = GetLanIpv4Addresses();
        if (localIps.Count == 0) localIps.Add(IPAddress.Any);

        var scanTasks = localIps.Select(ip => ScanInterfaceAsync(ip, scanMs, locations)).ToArray();
        await Task.WhenAll(scanTasks);

        if (locations.IsEmpty) return new List<DlnaDeviceInfo>();

        var parseTasks = locations.Keys.Select(FetchAndParseDeviceAsync).ToArray();
        var parsed = await Task.WhenAll(parseTasks);

        var dedup = new Dictionary<string, DlnaDeviceInfo>(StringComparer.Ordinal);
        foreach (var dev in parsed)
        {
            if (dev != null && !string.IsNullOrWhiteSpace(dev.AvTransportUrl))
            {
                dedup[dev.Id] = dev;
                _devices[dev.Id] = dev;
            }
        }
        return dedup.Values.ToList();
    }

    private static async Task ScanInterfaceAsync(IPAddress localIp, int scanMs, ConcurrentDictionary<string, byte> locations)
    {
        using var udp = new UdpClient();
        try
        {
            udp.Client.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
            udp.Client.Bind(new IPEndPoint(localIp, 0));

            string[] targets =
            {
                AvTransportNs,
                "urn:schemas-upnp-org:device:MediaRenderer:1",
                "ssdp:all",
            };

            for (int round = 0; round < 2; round++)
            {
                foreach (var st in targets)
                {
                    var req =
                        "M-SEARCH * HTTP/1.1\r\n" +
                        "HOST: 239.255.255.250:1900\r\n" +
                        "MAN: \"ssdp:discover\"\r\n" +
                        "MX: 2\r\n" +
                        $"ST: {st}\r\n\r\n";
                    var bytes = Encoding.UTF8.GetBytes(req);
                    try { await udp.SendAsync(bytes, bytes.Length, SsdpEndpoint); } catch { }
                }
                if (round == 0) await Task.Delay(150);
            }

            using var cts = new CancellationTokenSource(scanMs);
            while (!cts.IsCancellationRequested)
            {
                try
                {
                    var recv = await udp.ReceiveAsync(cts.Token);
                    var text = Encoding.UTF8.GetString(recv.Buffer);
                    var loc = ExtractHeader(text, "LOCATION");
                    if (!string.IsNullOrWhiteSpace(loc) &&
                        (loc.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                         loc.StartsWith("https://", StringComparison.OrdinalIgnoreCase)))
                    {
                        locations.TryAdd(loc.Trim(), 1);
                    }
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                catch
                {
                    break;
                }
            }
        }
        catch { }
    }

    private async Task<DlnaDeviceInfo?> FetchAndParseDeviceAsync(string locationUrl)
    {
        try
        {
            using var cts = new CancellationTokenSource(2200);
            var xml = await _http.GetStringAsync(locationUrl, cts.Token);
            if (string.IsNullOrWhiteSpace(xml)) return null;

            var baseUri = new Uri(locationUrl);
            var avUrl = FindServiceControlUrl(xml, AvTransportNs, baseUri);
            if (string.IsNullOrWhiteSpace(avUrl)) return null;

            var rcUrl = FindServiceControlUrl(xml, RenderingControlNs, baseUri) ?? "";
            var name = ExtractXmlTag(xml, "friendlyName")?.Trim();
            if (string.IsNullOrWhiteSpace(name)) name = baseUri.Host;
            var manufacturer = ExtractXmlTag(xml, "manufacturer")?.Trim() ?? "";
            var udn = ExtractXmlTag(xml, "UDN")?.Trim();
            var id = !string.IsNullOrWhiteSpace(udn) ? udn : $"{baseUri.Host}:{baseUri.Port}{avUrl}";

            return new DlnaDeviceInfo(id, name, manufacturer, baseUri.Host, locationUrl, avUrl, rcUrl);
        }
        catch
        {
            return null;
        }
    }

    public async Task<bool> CastMediaAsync(string deviceId, string mediaUrl, string title, int startSeconds, string? subtitleUrl = null)
    {
        var dev = RequireDevice(deviceId);
        try
        {
            await SendSoapAsync(
                dev.AvTransportUrl,
                AvTransportNs,
                "Stop",
                $"<u:Stop xmlns:u=\"{AvTransportNs}\"><InstanceID>0</InstanceID></u:Stop>"
            );
        }
        catch { }

        var safeTitle = XmlEscape(string.IsNullOrWhiteSpace(title) ? "四宝影院" : title);
        var safeUrl = XmlEscape(mediaUrl);
        bool hasSub = !string.IsNullOrWhiteSpace(subtitleUrl);
        var safeSub = hasSub ? XmlEscape(subtitleUrl!.Trim()) : "";

        var didl = new StringBuilder();
        didl.Append("<DIDL-Lite xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\" ")
            .Append("xmlns:dc=\"http://purl.org/dc/elements/1.1/\" ")
            .Append("xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\"");
        if (hasSub)
        {
            didl.Append(" xmlns:sec=\"http://www.sec.co.kr/\" xmlns:pv=\"http://www.pv.com/pvns/\"");
        }
        didl.Append("><item id=\"0\" parentID=\"-1\" restricted=\"1\">")
            .Append($"<dc:title>{safeTitle}</dc:title>")
            .Append("<upnp:class>object.item.videoItem</upnp:class>");
        if (hasSub)
        {
            didl.Append($"<res protocolInfo=\"http-get:*:video/mp4:*\" pv:subtitleFileUri=\"{safeSub}\" pv:subtitleFileType=\"SRT\">{safeUrl}</res>")
                .Append($"<res protocolInfo=\"http-get:*:text/srt:*\">{safeSub}</res>")
                .Append($"<sec:CaptionInfoEx sec:type=\"srt\">{safeSub}</sec:CaptionInfoEx>")
                .Append($"<sec:CaptionInfo sec:type=\"srt\">{safeSub}</sec:CaptionInfo>");
        }
        else
        {
            didl.Append($"<res protocolInfo=\"http-get:*:video/mp4:*\">{safeUrl}</res>");
        }
        didl.Append("</item></DIDL-Lite>");

        var setUriBody =
            $"<u:SetAVTransportURI xmlns:u=\"{AvTransportNs}\">" +
            "<InstanceID>0</InstanceID>" +
            $"<CurrentURI>{safeUrl}</CurrentURI>" +
            $"<CurrentURIMetaData>{XmlEscape(didl.ToString())}</CurrentURIMetaData>" +
            "</u:SetAVTransportURI>";
        await SendSoapAsync(dev.AvTransportUrl, AvTransportNs, "SetAVTransportURI", setUriBody);

        await SendSoapAsync(
            dev.AvTransportUrl,
            AvTransportNs,
            "Play",
            $"<u:Play xmlns:u=\"{AvTransportNs}\"><InstanceID>0</InstanceID><Speed>1</Speed></u:Play>"
        );

        if (startSeconds >= 5)
        {
            try
            {
                await Task.Delay(900);
                await SeekAsync(deviceId, startSeconds);
            }
            catch { }
        }
        return true;
    }

    public async Task<bool> PlayAsync(string deviceId)
    {
        var dev = RequireDevice(deviceId);
        await SendSoapAsync(dev.AvTransportUrl, AvTransportNs, "Play",
            $"<u:Play xmlns:u=\"{AvTransportNs}\"><InstanceID>0</InstanceID><Speed>1</Speed></u:Play>");
        return true;
    }

    public async Task<bool> PauseAsync(string deviceId)
    {
        var dev = RequireDevice(deviceId);
        await SendSoapAsync(dev.AvTransportUrl, AvTransportNs, "Pause",
            $"<u:Pause xmlns:u=\"{AvTransportNs}\"><InstanceID>0</InstanceID></u:Pause>");
        return true;
    }

    public async Task<bool> StopAsync(string deviceId)
    {
        var dev = RequireDevice(deviceId);
        await SendSoapAsync(dev.AvTransportUrl, AvTransportNs, "Stop",
            $"<u:Stop xmlns:u=\"{AvTransportNs}\"><InstanceID>0</InstanceID></u:Stop>");
        return true;
    }

    public async Task<bool> SeekAsync(string deviceId, int seconds)
    {
        var dev = RequireDevice(deviceId);
        var ts = TimeSpan.FromSeconds(Math.Max(0, seconds));
        var target = $"{(int)ts.TotalHours:D2}:{ts.Minutes:D2}:{ts.Seconds:D2}";
        await SendSoapAsync(dev.AvTransportUrl, AvTransportNs, "Seek",
            $"<u:Seek xmlns:u=\"{AvTransportNs}\"><InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>{target}</Target></u:Seek>");
        return true;
    }

    public async Task<bool> SetVolumeAsync(string deviceId, int volume)
    {
        var dev = RequireDevice(deviceId);
        if (string.IsNullOrWhiteSpace(dev.RenderingControlUrl)) return false;
        int v = Math.Clamp(volume, 0, 100);
        await SendSoapAsync(dev.RenderingControlUrl, RenderingControlNs, "SetVolume",
            $"<u:SetVolume xmlns:u=\"{RenderingControlNs}\"><InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>{v}</DesiredVolume></u:SetVolume>");
        return true;
    }

    public async Task<DlnaCastStatus> GetStatusAsync(string deviceId)
    {
        var dev = RequireDevice(deviceId);
        var st = new DlnaCastStatus();
        try
        {
            var posXml = await SendSoapAsync(dev.AvTransportUrl, AvTransportNs, "GetPositionInfo",
                $"<u:GetPositionInfo xmlns:u=\"{AvTransportNs}\"><InstanceID>0</InstanceID></u:GetPositionInfo>");
            st.Position = ParseHms(ExtractXmlTag(posXml, "RelTime"));
            st.Duration = ParseHms(ExtractXmlTag(posXml, "TrackDuration"));
        }
        catch { }

        try
        {
            var trXml = await SendSoapAsync(dev.AvTransportUrl, AvTransportNs, "GetTransportInfo",
                $"<u:GetTransportInfo xmlns:u=\"{AvTransportNs}\"><InstanceID>0</InstanceID></u:GetTransportInfo>");
            var s = ExtractXmlTag(trXml, "CurrentTransportState")?.Trim();
            if (!string.IsNullOrEmpty(s)) st.State = s.ToUpperInvariant();
        }
        catch { }

        if (!string.IsNullOrWhiteSpace(dev.RenderingControlUrl))
        {
            try
            {
                var volXml = await SendSoapAsync(dev.RenderingControlUrl, RenderingControlNs, "GetVolume",
                    $"<u:GetVolume xmlns:u=\"{RenderingControlNs}\"><InstanceID>0</InstanceID><Channel>Master</Channel></u:GetVolume>");
                var v = ExtractXmlTag(volXml, "CurrentVolume")?.Trim();
                if (int.TryParse(v, out int parsed)) st.Volume = parsed;
            }
            catch { }
        }
        return st;
    }

    private DlnaDeviceInfo RequireDevice(string deviceId)
    {
        if (_devices.TryGetValue(deviceId, out var dev)) return dev;
        throw new InvalidOperationException("未找到目标投屏设备，请重新搜索");
    }

    private async Task<string> SendSoapAsync(string controlUrl, string serviceNs, string action, string bodyInner)
    {
        var envelope =
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>" +
            "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\">" +
            $"<s:Body>{bodyInner}</s:Body></s:Envelope>";
        using var req = new HttpRequestMessage(HttpMethod.Post, controlUrl);
        req.Content = new StringContent(envelope, Encoding.UTF8, "text/xml");
        req.Headers.TryAddWithoutValidation("SOAPACTION", $"\"{serviceNs}#{action}\"");
        using var resp = await _http.SendAsync(req);
        var txt = await resp.Content.ReadAsStringAsync();
        if (!resp.IsSuccessStatusCode)
            throw new InvalidOperationException($"DLNA {action} 失败 (HTTP {(int)resp.StatusCode})");
        return txt;
    }

    private static string? FindServiceControlUrl(string xml, string serviceType, Uri baseUri)
    {
        foreach (Match m in Regex.Matches(xml, @"<service\b[^>]*>([\s\S]*?)</service>", RegexOptions.IgnoreCase))
        {
            var block = m.Groups[1].Value;
            if (!block.Contains(serviceType, StringComparison.OrdinalIgnoreCase)) continue;
            var ctrl = ExtractXmlTag(block, "controlURL")?.Trim();
            if (!string.IsNullOrEmpty(ctrl))
            {
                return Uri.TryCreate(baseUri, ctrl, out var abs) ? abs.ToString() : ctrl;
            }
        }
        return null;
    }

    private static string? ExtractXmlTag(string xml, string tag)
    {
        var m = Regex.Match(xml, $@"<(?:[a-zA-Z0-9_-]+:)?{tag}\b[^>]*>([\s\S]*?)</(?:[a-zA-Z0-9_-]+:)?{tag}>", RegexOptions.IgnoreCase);
        if (!m.Success) return null;
        return m.Groups[1].Value
            .Replace("&amp;", "&")
            .Replace("&lt;", "<")
            .Replace("&gt;", ">")
            .Replace("&quot;", "\"")
            .Replace("&apos;", "'");
    }

    private static string? ExtractHeader(string raw, string name)
    {
        var prefix = name + ":";
        foreach (var line in raw.Split(new[] { "\r\n", "\n" }, StringSplitOptions.RemoveEmptyEntries))
        {
            if (line.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                return line[prefix.Length..].Trim();
        }
        return null;
    }

    private static string XmlEscape(string s) => s
        .Replace("&", "&amp;")
        .Replace("<", "&lt;")
        .Replace(">", "&gt;")
        .Replace("\"", "&quot;")
        .Replace("'", "&apos;");

    private static int ParseHms(string? hms)
    {
        if (string.IsNullOrWhiteSpace(hms) || hms.Equals("NOT_IMPLEMENTED", StringComparison.OrdinalIgnoreCase))
            return 0;
        var parts = hms.Trim().Split(':');
        if (parts.Length == 3 &&
            int.TryParse(parts[0], out int h) &&
            int.TryParse(parts[1], out int m) &&
            double.TryParse(parts[2], out double s))
        {
            return Math.Max(0, h * 3600 + m * 60 + (int)s);
        }
        return 0;
    }
}
