package com.jiuyue.cinema.tv;

import android.content.Context;
import android.net.wifi.WifiManager;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 零依赖局域网 DLNA / UPnP 投屏引擎：
 * - SSDP 组播探测局域网支持 AVTransport:1 的电视、投影仪与投屏接收端
 * - 解析设备描述 XML，提取 friendlyName、AVTransport 与 RenderingControl 控制地址
 * - 支持标准 SOAP 指令：SetAVTransportURI / Play / Pause / Stop / Seek / GetPositionInfo / SetVolume
 */
public final class DlnaCaster {

    private static final String SSDP_ADDR = "239.255.255.250";
    private static final int SSDP_PORT = 1900;
    private static final String AV_TRANSPORT_NS = "urn:schemas-upnp-org:service:AVTransport:1";
    private static final String RENDERING_CONTROL_NS = "urn:schemas-upnp-org:service:RenderingControl:1";

    public static final class DlnaDevice {
        public final String id;
        public final String name;
        public final String manufacturer;
        public final String host;
        public final String location;
        public final String avTransportUrl;
        public final String renderingControlUrl;

        public DlnaDevice(
            String id,
            String name,
            String manufacturer,
            String host,
            String location,
            String avTransportUrl,
            String renderingControlUrl
        ) {
            this.id = id;
            this.name = name;
            this.manufacturer = manufacturer;
            this.host = host;
            this.location = location;
            this.avTransportUrl = avTransportUrl;
            this.renderingControlUrl = renderingControlUrl;
        }
    }

    public static final class CastStatus {
        public String state = "UNKNOWN";
        public int position = 0;
        public int duration = 0;
        public int volume = -1;
    }

    private final ConcurrentHashMap<String, DlnaDevice> deviceCache = new ConcurrentHashMap<>();

    public String getLanIpAddress() {
        try {
            String fallback = "";
            Enumeration<NetworkInterface> nics = NetworkInterface.getNetworkInterfaces();
            while (nics != null && nics.hasMoreElements()) {
                NetworkInterface nic = nics.nextElement();
                if (!nic.isUp() || nic.isLoopback() || nic.isVirtual()) continue;
                String name = nic.getName() != null ? nic.getName().toLowerCase(Locale.ROOT) : "";
                Enumeration<InetAddress> addrs = nic.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress() && addr.isSiteLocalAddress()) {
                        String ip = addr.getHostAddress();
                        if (ip == null) continue;
                        if (name.startsWith("wlan") || name.startsWith("eth") || name.startsWith("ap")) {
                            return ip;
                        }
                        if (fallback.isEmpty()) fallback = ip;
                    }
                }
            }
            return fallback;
        } catch (Exception ignored) {
            return "";
        }
    }

    public List<DlnaDevice> discoverDevices(Context context, int timeoutMs) {
        int scanMs = Math.max(1200, Math.min(5000, timeoutMs));
        WifiManager.MulticastLock mlock = null;
        try {
            WifiManager wm = (WifiManager) context.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                mlock = wm.createMulticastLock("SibaoCinemaDlnaLock");
                mlock.setReferenceCounted(false);
                mlock.acquire();
            }
        } catch (Exception ignored) {}

        Set<String> locations = new LinkedHashSet<>();
        DatagramSocket socket = null;
        try {
            socket = new DatagramSocket();
            socket.setReuseAddress(true);
            socket.setSoTimeout(350);
            InetAddress group = InetAddress.getByName(SSDP_ADDR);

            String[] searchTargets = new String[] {
                AV_TRANSPORT_NS,
                "urn:schemas-upnp-org:device:MediaRenderer:1",
                "ssdp:all",
            };

            // 连发两轮 M-SEARCH 提高局域网 UDP 发现成功率
            for (int round = 0; round < 2; round++) {
                for (String st : searchTargets) {
                    String msg = "M-SEARCH * HTTP/1.1\r\n"
                        + "HOST: 239.255.255.250:1900\r\n"
                        + "MAN: \"ssdp:discover\"\r\n"
                        + "MX: 2\r\n"
                        + "ST: " + st + "\r\n\r\n";
                    byte[] data = msg.getBytes(StandardCharsets.UTF_8);
                    try {
                        socket.send(new DatagramPacket(data, data.length, group, SSDP_PORT));
                    } catch (Exception ignored) {}
                }
                if (round == 0) {
                    try { Thread.sleep(160); } catch (InterruptedException ignored) {}
                }
            }

            long deadline = System.currentTimeMillis() + scanMs;
            byte[] buf = new byte[4096];
            while (System.currentTimeMillis() < deadline) {
                try {
                    DatagramPacket packet = new DatagramPacket(buf, buf.length);
                    socket.receive(packet);
                    String resp = new String(packet.getData(), 0, packet.getLength(), StandardCharsets.UTF_8);
                    String loc = extractHeader(resp, "LOCATION");
                    if (loc != null && (loc.startsWith("http://") || loc.startsWith("https://"))) {
                        locations.add(loc.trim());
                    }
                } catch (SocketTimeoutException ignored) {
                    // continue until deadline
                } catch (Exception ignored) {
                    break;
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (socket != null) {
                try { socket.close(); } catch (Exception ignored) {}
            }
            if (mlock != null) {
                try { if (mlock.isHeld()) mlock.release(); } catch (Exception ignored) {}
            }
        }

        if (locations.isEmpty()) {
            return Collections.emptyList();
        }

        ExecutorService pool = Executors.newFixedThreadPool(Math.min(locations.size(), 8));
        List<Future<DlnaDevice>> futures = new ArrayList<>();
        for (String loc : locations) {
            futures.add(pool.submit(() -> fetchAndParseDevice(loc)));
        }

        Map<String, DlnaDevice> dedup = new LinkedHashMap<>();
        for (Future<DlnaDevice> f : futures) {
            try {
                DlnaDevice dev = f.get(2200, TimeUnit.MILLISECONDS);
                if (dev != null && dev.avTransportUrl != null && !dev.avTransportUrl.isEmpty()) {
                    dedup.put(dev.id, dev);
                    deviceCache.put(dev.id, dev);
                }
            } catch (Exception ignored) {}
        }
        pool.shutdownNow();

        return new ArrayList<>(dedup.values());
    }

    private DlnaDevice fetchAndParseDevice(String locationUrl) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(locationUrl);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(1800);
            conn.setReadTimeout(2000);
            conn.setInstanceFollowRedirects(true);
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) return null;

            String xml = readAllUtf8(conn.getInputStream());
            if (xml == null || xml.isEmpty()) return null;

            String avUrl = findServiceControlUrl(xml, AV_TRANSPORT_NS, url);
            if (avUrl == null || avUrl.isEmpty()) return null;

            String rcUrl = findServiceControlUrl(xml, RENDERING_CONTROL_NS, url);
            String friendlyName = extractXmlTag(xml, "friendlyName");
            if (friendlyName == null || friendlyName.trim().isEmpty()) {
                friendlyName = url.getHost();
            }
            String manufacturer = extractXmlTag(xml, "manufacturer");
            String udn = extractXmlTag(xml, "UDN");
            String id = (udn != null && !udn.trim().isEmpty()) ? udn.trim() : (url.getHost() + ":" + url.getPort() + avUrl);

            return new DlnaDevice(
                id,
                friendlyName.trim(),
                manufacturer != null ? manufacturer.trim() : "",
                url.getHost(),
                locationUrl,
                avUrl,
                rcUrl != null ? rcUrl : ""
            );
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public boolean castMedia(String deviceId, String mediaUrl, String title, int startSeconds, String subtitleUrl) throws Exception {
        DlnaDevice dev = deviceCache.get(deviceId);
        if (dev == null) throw new Exception("未找到目标投屏设备，请重新搜索");

        // 1. 先停掉电视上旧任务（忽略失败）
        try {
            sendSoap(
                dev.avTransportUrl,
                AV_TRANSPORT_NS,
                "Stop",
                "<u:Stop xmlns:u=\"" + AV_TRANSPORT_NS + "\"><InstanceID>0</InstanceID></u:Stop>"
            );
        } catch (Exception ignored) {}

        // 2. 下发播放地址与 DIDL-Lite 元数据（若存在外挂字幕，同时附带 Samsung sec / PacketVideo pv / UPnP res 四种标准字幕标签）
        String safeTitle = xmlEscape(title != null && !title.isEmpty() ? title : "四宝影院");
        String safeUrl = xmlEscape(mediaUrl);
        boolean hasSub = subtitleUrl != null && !subtitleUrl.trim().isEmpty();
        String safeSub = hasSub ? xmlEscape(subtitleUrl.trim()) : "";

        StringBuilder didl = new StringBuilder();
        didl.append("<DIDL-Lite xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\" ")
            .append("xmlns:dc=\"http://purl.org/dc/elements/1.1/\" ")
            .append("xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\"");
        if (hasSub) {
            didl.append(" xmlns:sec=\"http://www.sec.co.kr/\" xmlns:pv=\"http://www.pv.com/pvns/\"");
        }
        didl.append("><item id=\"0\" parentID=\"-1\" restricted=\"1\">")
            .append("<dc:title>").append(safeTitle).append("</dc:title>")
            .append("<upnp:class>object.item.videoItem</upnp:class>");
        if (hasSub) {
            didl.append("<res protocolInfo=\"http-get:*:video/mp4:*\" pv:subtitleFileUri=\"")
                .append(safeSub).append("\" pv:subtitleFileType=\"SRT\">")
                .append(safeUrl).append("</res>")
                .append("<res protocolInfo=\"http-get:*:text/srt:*\">").append(safeSub).append("</res>")
                .append("<sec:CaptionInfoEx sec:type=\"srt\">").append(safeSub).append("</sec:CaptionInfoEx>")
                .append("<sec:CaptionInfo sec:type=\"srt\">").append(safeSub).append("</sec:CaptionInfo>");
        } else {
            didl.append("<res protocolInfo=\"http-get:*:video/mp4:*\">").append(safeUrl).append("</res>");
        }
        didl.append("</item></DIDL-Lite>");

        String setUriBody = "<u:SetAVTransportURI xmlns:u=\"" + AV_TRANSPORT_NS + "\">"
            + "<InstanceID>0</InstanceID>"
            + "<CurrentURI>" + safeUrl + "</CurrentURI>"
            + "<CurrentURIMetaData>" + xmlEscape(didl.toString()) + "</CurrentURIMetaData>"
            + "</u:SetAVTransportURI>";
        sendSoap(dev.avTransportUrl, AV_TRANSPORT_NS, "SetAVTransportURI", setUriBody);

        // 3. 启动播放
        String playBody = "<u:Play xmlns:u=\"" + AV_TRANSPORT_NS + "\">"
            + "<InstanceID>0</InstanceID><Speed>1</Speed>"
            + "</u:Play>";
        sendSoap(dev.avTransportUrl, AV_TRANSPORT_NS, "Play", playBody);

        // 4. 若当前已有续播进度，稍候自动跳到对应秒数
        if (startSeconds >= 5) {
            try {
                Thread.sleep(900);
                seek(deviceId, startSeconds);
            } catch (Exception ignored) {}
        }
        return true;
    }

    public boolean play(String deviceId) throws Exception {
        DlnaDevice dev = requireDevice(deviceId);
        sendSoap(
            dev.avTransportUrl,
            AV_TRANSPORT_NS,
            "Play",
            "<u:Play xmlns:u=\"" + AV_TRANSPORT_NS + "\"><InstanceID>0</InstanceID><Speed>1</Speed></u:Play>"
        );
        return true;
    }

    public boolean pause(String deviceId) throws Exception {
        DlnaDevice dev = requireDevice(deviceId);
        sendSoap(
            dev.avTransportUrl,
            AV_TRANSPORT_NS,
            "Pause",
            "<u:Pause xmlns:u=\"" + AV_TRANSPORT_NS + "\"><InstanceID>0</InstanceID></u:Pause>"
        );
        return true;
    }

    public boolean stop(String deviceId) throws Exception {
        DlnaDevice dev = requireDevice(deviceId);
        sendSoap(
            dev.avTransportUrl,
            AV_TRANSPORT_NS,
            "Stop",
            "<u:Stop xmlns:u=\"" + AV_TRANSPORT_NS + "\"><InstanceID>0</InstanceID></u:Stop>"
        );
        return true;
    }

    public boolean seek(String deviceId, int seconds) throws Exception {
        DlnaDevice dev = requireDevice(deviceId);
        String target = formatHms(Math.max(0, seconds));
        String body = "<u:Seek xmlns:u=\"" + AV_TRANSPORT_NS + "\">"
            + "<InstanceID>0</InstanceID>"
            + "<Unit>REL_TIME</Unit>"
            + "<Target>" + target + "</Target>"
            + "</u:Seek>";
        sendSoap(dev.avTransportUrl, AV_TRANSPORT_NS, "Seek", body);
        return true;
    }

    public boolean setVolume(String deviceId, int volume0to100) throws Exception {
        DlnaDevice dev = requireDevice(deviceId);
        if (dev.renderingControlUrl == null || dev.renderingControlUrl.isEmpty()) return false;
        int vol = Math.max(0, Math.min(100, volume0to100));
        String body = "<u:SetVolume xmlns:u=\"" + RENDERING_CONTROL_NS + "\">"
            + "<InstanceID>0</InstanceID>"
            + "<Channel>Master</Channel>"
            + "<DesiredVolume>" + vol + "</DesiredVolume>"
            + "</u:SetVolume>";
        sendSoap(dev.renderingControlUrl, RENDERING_CONTROL_NS, "SetVolume", body);
        return true;
    }

    public CastStatus getStatus(String deviceId) throws Exception {
        DlnaDevice dev = requireDevice(deviceId);
        CastStatus st = new CastStatus();
        try {
            String posXml = sendSoap(
                dev.avTransportUrl,
                AV_TRANSPORT_NS,
                "GetPositionInfo",
                "<u:GetPositionInfo xmlns:u=\"" + AV_TRANSPORT_NS + "\"><InstanceID>0</InstanceID></u:GetPositionInfo>"
            );
            st.position = parseHms(extractXmlTag(posXml, "RelTime"));
            st.duration = parseHms(extractXmlTag(posXml, "TrackDuration"));
        } catch (Exception ignored) {}

        try {
            String trXml = sendSoap(
                dev.avTransportUrl,
                AV_TRANSPORT_NS,
                "GetTransportInfo",
                "<u:GetTransportInfo xmlns:u=\"" + AV_TRANSPORT_NS + "\"><InstanceID>0</InstanceID></u:GetTransportInfo>"
            );
            String state = extractXmlTag(trXml, "CurrentTransportState");
            if (state != null && !state.trim().isEmpty()) {
                st.state = state.trim().toUpperCase(Locale.ROOT);
            }
        } catch (Exception ignored) {}

        if (dev.renderingControlUrl != null && !dev.renderingControlUrl.isEmpty()) {
            try {
                String volXml = sendSoap(
                    dev.renderingControlUrl,
                    RENDERING_CONTROL_NS,
                    "GetVolume",
                    "<u:GetVolume xmlns:u=\"" + RENDERING_CONTROL_NS + "\"><InstanceID>0</InstanceID><Channel>Master</Channel></u:GetVolume>"
                );
                String v = extractXmlTag(volXml, "CurrentVolume");
                if (v != null && !v.trim().isEmpty()) {
                    st.volume = Integer.parseInt(v.trim());
                }
            } catch (Exception ignored) {}
        }
        return st;
    }

    private DlnaDevice requireDevice(String deviceId) throws Exception {
        DlnaDevice dev = deviceCache.get(deviceId);
        if (dev == null) throw new Exception("投屏设备已离线或未找到");
        return dev;
    }

    private String sendSoap(String controlUrl, String serviceNs, String action, String bodyInner) throws Exception {
        String envelope = "<?xml version=\"1.0\" encoding=\"utf-8\"?>"
            + "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" "
            + "s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\">"
            + "<s:Body>" + bodyInner + "</s:Body>"
            + "</s:Envelope>";
        byte[] payload = envelope.getBytes(StandardCharsets.UTF_8);

        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(controlUrl).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(3500);
            conn.setReadTimeout(4500);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "text/xml; charset=\"utf-8\"");
            conn.setRequestProperty("SOAPACTION", "\"" + serviceNs + "#" + action + "\"");
            conn.setRequestProperty("Content-Length", String.valueOf(payload.length));
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload);
                os.flush();
            }
            int code = conn.getResponseCode();
            InputStream is = (code >= 200 && code < 400) ? conn.getInputStream() : conn.getErrorStream();
            String resp = is != null ? readAllUtf8(is) : "";
            if (code < 200 || code >= 300) {
                throw new Exception("DLNA " + action + " 失败 (HTTP " + code + ")");
            }
            return resp;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String findServiceControlUrl(String xml, String serviceType, URL baseUrl) {
        Pattern p = Pattern.compile("<service\\b[^>]*>([\\s\\S]*?)</service>", Pattern.CASE_INSENSITIVE);
        Matcher m = p.matcher(xml);
        while (m.find()) {
            String block = m.group(1);
            if (block != null && block.contains(serviceType)) {
                String ctrl = extractXmlTag(block, "controlURL");
                if (ctrl != null && !ctrl.trim().isEmpty()) {
                    try {
                        return new URL(baseUrl, ctrl.trim()).toString();
                    } catch (Exception ignored) {
                        return ctrl.trim();
                    }
                }
            }
        }
        return null;
    }

    private static String extractXmlTag(String xml, String tag) {
        if (xml == null) return null;
        Pattern p = Pattern.compile("<(?:[a-zA-Z0-9_-]+:)?" + tag + "\\b[^>]*>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?" + tag + ">", Pattern.CASE_INSENSITIVE);
        Matcher m = p.matcher(xml);
        if (m.find()) {
            return m.group(1)
                .replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&quot;", "\"")
                .replace("&apos;", "'");
        }
        return null;
    }

    private static String extractHeader(String raw, String name) {
        String[] lines = raw.split("\r?\n");
        String prefix = name.toLowerCase(Locale.ROOT) + ":";
        for (String line : lines) {
            if (line.toLowerCase(Locale.ROOT).startsWith(prefix)) {
                return line.substring(prefix.length()).trim();
            }
        }
        return null;
    }

    private static String readAllUtf8(InputStream in) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = in.read(buf)) != -1) {
            baos.write(buf, 0, n);
        }
        return new String(baos.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String xmlEscape(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;")
            .replace("'", "&apos;");
    }

    private static String formatHms(int sec) {
        int h = sec / 3600;
        int m = (sec % 3600) / 60;
        int s = sec % 60;
        return String.format(Locale.US, "%02d:%02d:%02d", h, m, s);
    }

    private static int parseHms(String hms) {
        if (hms == null) return 0;
        String t = hms.trim();
        if (t.isEmpty() || "NOT_IMPLEMENTED".equalsIgnoreCase(t)) return 0;
        String[] parts = t.split(":");
        try {
            if (parts.length == 3) {
                int h = Integer.parseInt(parts[0].trim());
                int m = Integer.parseInt(parts[1].trim());
                int s = (int) Double.parseDouble(parts[2].trim());
                return Math.max(0, h * 3600 + m * 60 + s);
            }
        } catch (Exception ignored) {}
        return 0;
    }
}
