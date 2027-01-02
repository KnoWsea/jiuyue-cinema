# -*- coding: utf-8 -*-
"""
九月影院双端打包发布脚本（手机版 + 投影仪 TV 版）：
- 手机版：com.jiuyue.cinema.tv -> docs/releases/jiuyue-cinema-v<ver>.apk + docs/ota/bundle-v<ver>.zip + docs/version.json
- 投影仪 TV 版：com.jiuyue.cinema.tvbox -> docs/releases/jiuyue-cinema-tv-v<ver>.apk + docs/ota/bundle-tv-v<ver>.zip + docs/tv-version.json
- 双端安装引导页：docs/index.html（手机版按钮 + 投影仪 TV 版按钮，带 #setup=JYC1:... 分享口令）
"""
import datetime
import hashlib
import json
import os
import re
import shutil
import sys
import zipfile

REPO_ROOT = r"C:\Users\admin\jiuyue-cinema"
DOCS_DIR = os.path.join(REPO_ROOT, "docs")
DOCS_APP_DIR = os.path.join(DOCS_DIR, "app")
DOCS_OTA_DIR = os.path.join(DOCS_DIR, "ota")
DOCS_RELEASES_DIR = os.path.join(DOCS_DIR, "releases")
GH_REPO = "KnoWsea/jiuyue-cinema"
PAGES_BASE = "https://knowsea.github.io/jiuyue-cinema"


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _is_always_in_delta(rel: str) -> bool:
    low = rel.lower()
    if low in ("index.html", "sw.js", "manifest.webmanifest"):
        return True
    if low.startswith("assets/") and (low.endswith(".js") or low.endswith(".css")):
        return True
    return False


def _ver_code(ver: str) -> int:
    parts = [int(p) for p in re.findall(r"\d+", ver)[:3]]
    while len(parts) < 3:
        parts.append(0)
    return parts[0] * 100 + parts[1] * 10 + parts[2]


OTA_EXCLUDE_NAMES = {"icon-source.png", "icon-512.png", "apple-touch-icon.png", "icon-192.png", "favicon.svg"}


def _zip_dir(src_dir: str, dst_zip: str) -> tuple[float, dict[str, str]]:
    hashes: dict[str, str] = {}
    with zipfile.ZipFile(dst_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for root, _, files in os.walk(src_dir):
            for fn in files:
                if fn in OTA_EXCLUDE_NAMES:
                    continue
                full = os.path.join(root, fn)
                rel = os.path.relpath(full, src_dir).replace("\\", "/")
                hashes[rel] = _sha256_file(full)
                zf.write(full, rel)
    return os.path.getsize(dst_zip) / (1024.0 * 1024.0), hashes


def _find_latest_win_exe() -> tuple[str, str] | None:
    if not os.path.isdir(DOCS_RELEASES_DIR):
        return None
    best: tuple[int, str, str] | None = None
    for fn in os.listdir(DOCS_RELEASES_DIR):
        m = re.match(r"^jiuyue-cinema-win-v(\d+\.\d+\.\d+)\.exe$", fn)
        if not m:
            continue
        ver = m.group(1)
        code = _ver_code(ver)
        if best is None or code > best[0]:
            best = (code, ver, fn)
    return (best[1], best[2]) if best else None


def _write_manifest(manifest_path: str, version: str, apk_ver: str, ota_name: str, delta_name: str, delta_base_code: int, apk_name: str, title: str, notes: list[str]):
    raw_ota = f"https://raw.githubusercontent.com/{GH_REPO}/main/docs/ota/{ota_name}"
    raw_delta = f"https://raw.githubusercontent.com/{GH_REPO}/main/docs/ota/{delta_name}"
    raw_apk = f"https://raw.githubusercontent.com/{GH_REPO}/main/docs/releases/{apk_name}"
    rel_apk = f"https://github.com/{GH_REPO}/releases/download/v{apk_ver}/{apk_name}"
    manifest = {
        "appVersion": version,
        "versionCode": _ver_code(version),
        "apkVersionCode": _ver_code(apk_ver),
        "bundleVersion": version,
        "bundleUrl": f"ota/{ota_name}",
        "bundleUrls": [
            f"https://gh-proxy.com/{raw_ota}",
            f"https://edgeone.gh-proxy.com/{raw_ota}",
            f"https://gh-proxy.org/{raw_ota}",
            f"{PAGES_BASE}/ota/{ota_name}",
            f"https://hk.gh-proxy.com/{raw_ota}",
        ],
        "deltaBundleUrl": f"ota/{delta_name}",
        "deltaBundleUrls": [
            f"https://gh-proxy.com/{raw_delta}",
            f"https://edgeone.gh-proxy.com/{raw_delta}",
            f"https://gh-proxy.org/{raw_delta}",
            f"{PAGES_BASE}/ota/{delta_name}",
            f"https://hk.gh-proxy.com/{raw_delta}",
        ],
        "deltaBaseVersionCode": delta_base_code,
        "androidDownloadUrl": f"https://gh-proxy.com/{raw_apk}",
        "androidDownloadUrls": [
            f"https://gh-proxy.com/{raw_apk}",
            f"https://edgeone.gh-proxy.com/{raw_apk}",
            f"https://gh-proxy.org/{raw_apk}",
            f"{PAGES_BASE}/releases/{apk_name}",
            f"https://hk.gh-proxy.com/{raw_apk}",
            f"https://gh-proxy.com/{rel_apk}",
        ],
        "appUrl": f"{PAGES_BASE}/app/",
        "releaseTitle": title,
        "releaseNotes": notes,
        "updatedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
    }
    win_info = _find_latest_win_exe()
    if win_info:
        win_ver, win_exe = win_info
        raw_win = f"https://raw.githubusercontent.com/{GH_REPO}/main/docs/releases/{win_exe}"
        manifest["windowsVersion"] = win_ver
        manifest["windowsDownloadUrl"] = f"https://gh-proxy.com/{raw_win}"
        manifest["windowsDownloadUrls"] = [
            f"https://gh-proxy.com/{raw_win}",
            f"https://hk.gh-proxy.com/{raw_win}",
            f"https://edgeone.gh-proxy.com/{raw_win}",
            f"https://gh-proxy.org/{raw_win}",
            f"https://ghfast.top/{raw_win}",
            f"{PAGES_BASE}/releases/{win_exe}",
        ]
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)


def package_variant(variant: str, version: str, apk_ver: str | None = None):
    dist_dir = os.path.join(REPO_ROOT, "dist")
    if not os.path.isdir(dist_dir):
        raise SystemExit("dist/ 不存在，请先运行 npm run build")

    apk_ver = apk_ver or version
    os.makedirs(DOCS_DIR, exist_ok=True)
    os.makedirs(DOCS_OTA_DIR, exist_ok=True)
    os.makedirs(DOCS_RELEASES_DIR, exist_ok=True)
    with open(os.path.join(DOCS_DIR, ".nojekyll"), "w", encoding="utf-8") as f:
        f.write("")

    if variant == "phone":
        if os.path.exists(DOCS_APP_DIR):
            shutil.rmtree(DOCS_APP_DIR)
        shutil.copytree(dist_dir, DOCS_APP_DIR)
        ota_name = f"bundle-v{version}.zip"
        delta_name = f"delta-v{version}.zip"
        apk_name = f"jiuyue-cinema-v{apk_ver}.apk"
        apk_src = os.path.join(REPO_ROOT, "android", "app", "build", "outputs", "apk", "phone", "debug", "app-phone-debug.apk")
        manifest_path = os.path.join(DOCS_DIR, "version.json")
        title = "全端新增杜比音效（AC-3/E-AC-3/DTS/TrueHD）+ MKV + HEVC 10-bit + 内封字幕支持（v2.4.0）"
        notes = [
            "Android 端（手机 + 投影仪 TV）内置 Media3 ExoPlayer + FFmpeg 音频扩展内核，原生硬解视频 + 软解杜比 AC-3 / E-AC-3 / DTS / TrueHD 多声道混音出声，彻底告别杜比片源静音或无法播放",
            "Windows 端本机流媒体代理新增 /probe、/transcode（自动探测 GPU 硬编 NVENC/AMF/QSV + libx264 兜底）与 /embedded-sub 接口，流畅解码 MKV / HEVC 10-bit 与杜比音轨并自动提取内封中文字幕",
            "智能无缝切换：普通 H.264+AAC MP4 零回归直播；遇到 MKV/杜比/HEVC 或运行期检测到静音/解码错误自动切至增强解码，播放栏新增「解码模式」与「多音轨切换」按钮",
        ]
    else:
        ota_name = f"bundle-tv-v{version}.zip"
        delta_name = f"delta-tv-v{version}.zip"
        apk_name = f"jiuyue-cinema-tv-v{apk_ver}.apk"
        apk_src = os.path.join(REPO_ROOT, "android", "app", "build", "outputs", "apk", "tv", "debug", "app-tv-debug.apk")
        manifest_path = os.path.join(DOCS_DIR, "tv-version.json")
        title = "投影仪 TV 版内置 Media3 + FFmpeg 杜比解码引擎，全面支持 MKV / HEVC 10-bit 与内封字幕（v2.4.0）"
        notes = [
            "内置 Media3 ExoPlayer + Jellyfin FFmpeg 音频扩展，全面支持 Dolby AC-3 / E-AC-3 / DTS / TrueHD 解码并强制 PCM 立体声下混，解决投影仪扬声器放杜比片源静音问题",
            "完整支持 MKV 容器、HEVC 10-bit 硬解/软解兜底与内封 SRT/ASS 字幕直渲染，遥控器支持切换「杜比增强」解码模式与多音轨",
        ]

    ota_path = os.path.join(DOCS_OTA_DIR, ota_name)
    ota_mb, cur_hashes = _zip_dir(dist_dir, ota_path)
    print(f"[OK] ({variant}) OTA: {ota_path} ({ota_mb:.2f} MB)")

    baseline_file = os.path.join(REPO_ROOT, "scripts", f".apk_baseline_{variant}.json")
    apk_code = _ver_code(apk_ver)
    if apk_ver == version:
        baseline = {"apkVersion": apk_ver, "apkVersionCode": apk_code, "files": cur_hashes}
        with open(baseline_file, "w", encoding="utf-8") as bf:
            json.dump(baseline, bf, ensure_ascii=False, indent=2)
    elif os.path.isfile(baseline_file):
        with open(baseline_file, "r", encoding="utf-8") as bf:
            baseline = json.load(bf)
    else:
        baseline = {"apkVersion": apk_ver, "apkVersionCode": apk_code, "files": {}}

    base_files: dict[str, str] = baseline.get("files", {})
    delta_base_code = int(baseline.get("apkVersionCode", apk_code))
    delta_path = os.path.join(DOCS_OTA_DIR, delta_name)
    with zipfile.ZipFile(delta_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as dzf:
        for root, _, files in os.walk(dist_dir):
            for fn in files:
                if fn in OTA_EXCLUDE_NAMES:
                    continue
                full = os.path.join(root, fn)
                rel = os.path.relpath(full, dist_dir).replace("\\", "/")
                if _is_always_in_delta(rel) or base_files.get(rel) != cur_hashes.get(rel):
                    dzf.write(full, rel)
    print(f"[OK] ({variant}) Delta OTA: {delta_path} ({os.path.getsize(delta_path)/1024:.1f} KB, baseCode={delta_base_code})")

    apk_dst = os.path.join(DOCS_RELEASES_DIR, apk_name)
    if apk_ver == version and os.path.isfile(apk_src):
        shutil.copy2(apk_src, apk_dst)
        print(f"[OK] ({variant}) APK: {apk_dst} ({os.path.getsize(apk_dst)/1048576:.2f} MB)")

    _write_manifest(manifest_path, version, apk_ver, ota_name, delta_name, delta_base_code, apk_name, title, notes)
    write_landing_page(version)


def write_landing_page(version: str):
    phone_apk = f"jiuyue-cinema-v{version}.apk"
    tv_apk = f"jiuyue-cinema-tv-v{version}.apk"
    for mp, is_tv in ((os.path.join(DOCS_DIR, "version.json"), False), (os.path.join(DOCS_DIR, "tv-version.json"), True)):
        if os.path.isfile(mp):
            with open(mp, "r", encoding="utf-8") as f:
                m = json.load(f)
            u = m.get("androidDownloadUrl", "")
            bn = u.rsplit("/", 1)[-1] if "/" in u else ""
            if bn.endswith(".apk"):
                if is_tv:
                    tv_apk = bn
                else:
                    phone_apk = bn
    raw_phone = f"https://raw.githubusercontent.com/{GH_REPO}/main/docs/releases/{phone_apk}"
    raw_tv = f"https://raw.githubusercontent.com/{GH_REPO}/main/docs/releases/{tv_apk}"
    win_info = _find_latest_win_exe()
    win_exe = win_info[1] if win_info else f"jiuyue-cinema-win-v{version}.exe"
    raw_win = f"https://raw.githubusercontent.com/{GH_REPO}/main/docs/releases/{win_exe}"

    html = f"""<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>四宝影院 · 安卓手机 &amp; 投影仪 TV &amp; Windows 下载页</title>
  <link rel="icon" type="image/png" href="./app/icon-192.png" />
  <link rel="apple-touch-icon" sizes="180x180" href="./app/apple-touch-icon.png" />
  <style>
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0; font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
      background-color: #FFF9F1;
      background-image: radial-gradient(rgba(217, 83, 79, 0.08) 1.2px, transparent 1.2px);
      background-size: 22px 22px; color: #3D261C;
      display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 20px;
    }}
    .card {{
      background: #FFFCF8; border: 1.5px solid #EFE0CF; border-radius: 28px;
      padding: 28px 22px 24px; max-width: 440px; width: 100%; text-align: center;
      box-shadow: 0 10px 28px rgba(122, 74, 42, 0.10);
    }}
    .logo {{ width: 90px; height: 90px; border-radius: 22px; border: 2px solid #F2DFC5; margin-bottom: 12px; }}
    h1 {{ margin: 0 0 6px; font-size: 22px; font-weight: 800; }}
    .sub-title {{ font-size: 12px; color: #8C705F; font-weight: 700; margin-bottom: 12px; }}
    .pill {{
      display: inline-block; background: #FFF0ED; color: #C43E3A; border: 1px solid #F8C6BF;
      border-radius: 99px; padding: 4px 13px; font-size: 12px; font-weight: 800; margin-bottom: 14px;
    }}
    .setup-badge {{
      display: none; background: #E8F9F0; border: 1px solid #B5E8CE; color: #1F7A50;
      border-radius: 14px; padding: 10px 12px; font-size: 12px; font-weight: 700; text-align: left; margin-bottom: 14px;
    }}
    .setup-badge.show {{ display: block; }}
    a.btn {{
      display: block; color: #fff; text-decoration: none; font-weight: 800;
      padding: 13.5px 14px; border-radius: 16px; margin-bottom: 12px; font-size: 14.5px;
    }}
    a.btn-phone {{ background: #D9534F; box-shadow: 0 4px 0 #B53B38; }}
    a.btn-tv {{ background: #E8922D; box-shadow: 0 4px 0 #C06E12; }}
    a.btn-win {{ background: #2D6CDF; box-shadow: 0 4px 0 #1E50B0; }}
    a.btn:active {{ transform: translateY(2px); }}
    .tip {{
      font-size: 12px; color: #7D6354; line-height: 1.65; background: #FFF7EC;
      border: 1px solid #F1DFC7; border-radius: 14px; padding: 11px 13px; text-align: left; margin: 4px 0 14px;
    }}
    .mirrors {{ display: flex; justify-content: center; gap: 14px; flex-wrap: wrap; }}
    a.sub {{ color: #8C705F; font-size: 12px; font-weight: 700; text-decoration: none; }}
  </style>
</head>
<body>
  <div class="card">
    <img class="logo" src="./app/icon-192.png" alt="四宝影院" />
    <h1>四宝影院</h1>
    <div class="sub-title">天翼云盘直连原画 · 手机 / 投影仪 TV / Windows 三端通用</div>
    <div id="ver" class="pill">v{version} · 支持免重装热更新</div>

    <div id="setupBadge" class="setup-badge">
      ✅ 已附带片库目录分享口令，下载安装后打开 App 即可自动导入目录！
    </div>

    <a id="phoneBtn" class="btn btn-phone" href="https://gh-proxy.com/{raw_phone}">
      安卓手机版 · 下载 APK（手势倍速 / 滑屏快进）
    </a>
    <a id="tvBtn" class="btn btn-tv" href="https://gh-proxy.com/{raw_tv}">
      投影仪 / 电视 TV 版 · 下载 APK（横屏遥控器专用）
    </a>
    <a id="winBtn" class="btn btn-win" href="https://gh-proxy.com/{raw_win}">
      Windows 电脑版 · 下载 EXE（单文件便携版）
    </a>

    <div class="tip">
      <strong>怎么选？</strong><br />
      • <strong>手机</strong>装红色按钮（支持长按 2 倍速、左右滑进度、亮度/音量手势）；<br />
      • <strong>投影仪/电视</strong>装橙色按钮（强制横屏 + 兼容老旧系统 WebView + 遥控器方向键操作）；<br />
      • <strong>Windows 10/11 电脑</strong>装蓝色按钮（仅 3.5 MB 单文件，直接双击运行，支持硬解原画与账号进度云同步）。
    </div>

    <div class="mirrors">
      <a class="sub" href="./releases/{phone_apk}">手机版直下</a>
      <a class="sub" href="./releases/{tv_apk}">TV 版直下</a>
      <a id="winBackup" class="sub" href="./releases/{win_exe}">Windows 版直下</a>
    </div>
  </div>
  <script>
    (function () {{
      var m = (location.hash || '').match(/setup=([^&]+)/);
      var setupCode = m ? decodeURIComponent(m[1]) : '';
      if (setupCode) {{
        document.getElementById('setupBadge').classList.add('show');
        var copy = function () {{
          if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(setupCode).catch(function () {{}});
        }};
        document.getElementById('phoneBtn').addEventListener('click', copy);
        document.getElementById('tvBtn').addEventListener('click', copy);
        document.getElementById('winBtn').addEventListener('click', copy);
      }}
      fetch('./version.json?t=' + Date.now()).then(function (r) {{ return r.json(); }}).then(function (d) {{
        if (d.appVersion) document.getElementById('ver').textContent = 'v' + d.appVersion + ' · 支持免重装热更新';
        if (d.androidDownloadUrl) document.getElementById('phoneBtn').href = d.androidDownloadUrl;
        if (d.windowsDownloadUrl) document.getElementById('winBtn').href = d.windowsDownloadUrl;
        var wlist = Array.isArray(d.windowsDownloadUrls) ? d.windowsDownloadUrls : [];
        var wpg = wlist.find(function (u) {{ return u.indexOf('knowsea.github.io') !== -1; }});
        if (wpg) document.getElementById('winBackup').href = wpg;
      }}).catch(function () {{}});
      fetch('./tv-version.json?t=' + Date.now()).then(function (r) {{ return r.json(); }}).then(function (d) {{
        if (d.androidDownloadUrl) document.getElementById('tvBtn').href = d.androidDownloadUrl;
      }}).catch(function () {{}});
    }})();
  </script>
</body>
</html>
"""
    with open(os.path.join(DOCS_DIR, "index.html"), "w", encoding="utf-8") as f:
        f.write(html)


if __name__ == "__main__":
    variant = sys.argv[1] if len(sys.argv) > 1 else "phone"
    ver = sys.argv[2] if len(sys.argv) > 2 else "1.1.0"
    apk_ver = sys.argv[3] if len(sys.argv) > 3 else None
    package_variant(variant, ver, apk_ver)
