# -*- coding: utf-8 -*-
"""
九月影院双端打包发布脚本（手机版 + 投影仪 TV 版）：
- 手机版：com.jiuyue.cinema.tv -> docs/releases/jiuyue-cinema-v<ver>.apk + docs/ota/bundle-v<ver>.zip + docs/version.json
- 投影仪 TV 版：com.jiuyue.cinema.tvbox -> docs/releases/jiuyue-cinema-tv-v<ver>.apk + docs/ota/bundle-tv-v<ver>.zip + docs/tv-version.json
- 双端安装引导页：docs/index.html（手机版按钮 + 投影仪 TV 版按钮，带 #setup=JYC1:... 分享口令）
"""
import datetime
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


def _ver_code(ver: str) -> int:
    parts = [int(p) for p in re.findall(r"\d+", ver)[:3]]
    while len(parts) < 3:
        parts.append(0)
    return parts[0] * 100 + parts[1] * 10 + parts[2]


def _zip_dir(src_dir: str, dst_zip: str) -> float:
    with zipfile.ZipFile(dst_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for root, _, files in os.walk(src_dir):
            for fn in files:
                full = os.path.join(root, fn)
                rel = os.path.relpath(full, src_dir).replace("\\", "/")
                zf.write(full, rel)
    return os.path.getsize(dst_zip) / (1024.0 * 1024.0)


def _write_manifest(manifest_path: str, version: str, apk_ver: str, ota_name: str, apk_name: str, title: str, notes: list[str]):
    raw_ota = f"https://raw.githubusercontent.com/{GH_REPO}/main/docs/ota/{ota_name}"
    raw_apk = f"https://raw.githubusercontent.com/{GH_REPO}/main/docs/releases/{apk_name}"
    rel_apk = f"https://github.com/{GH_REPO}/releases/download/v{apk_ver}/{apk_name}"
    manifest = {
        "appVersion": version,
        "versionCode": _ver_code(version),
        "apkVersionCode": _ver_code(apk_ver),
        "bundleVersion": version,
        "bundleUrl": f"ota/{ota_name}",
        "bundleUrls": [
            f"https://gh-proxy.org/{raw_ota}",
            f"https://gh-proxy.com/{raw_ota}",
            f"https://hk.gh-proxy.com/{raw_ota}",
            f"https://edgeone.gh-proxy.com/{raw_ota}",
            f"{PAGES_BASE}/ota/{ota_name}",
            f"https://ghfast.top/{raw_ota}",
        ],
        "androidDownloadUrl": f"https://gh-proxy.org/{raw_apk}",
        "androidDownloadUrls": [
            f"https://gh-proxy.org/{raw_apk}",
            f"https://gh-proxy.com/{raw_apk}",
            f"https://hk.gh-proxy.com/{raw_apk}",
            f"https://edgeone.gh-proxy.com/{raw_apk}",
            f"{PAGES_BASE}/releases/{apk_name}",
            f"https://ghfast.top/{raw_apk}",
            f"https://gh-proxy.org/{rel_apk}",
        ],
        "appUrl": f"{PAGES_BASE}/app/",
        "releaseTitle": title,
        "releaseNotes": notes,
        "updatedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
    }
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
        apk_name = f"jiuyue-cinema-v{apk_ver}.apk"
        apk_src = os.path.join(REPO_ROOT, "android", "app", "build", "outputs", "apk", "phone", "debug", "app-phone-debug.apk")
        manifest_path = os.path.join(DOCS_DIR, "version.json")
        title = "免重装热更 · 自动扫库 / 单排选集 / 演员置顶 / 默认登录页"
        notes = [
            "默认自动扫描天翼云盘 /我的备份 下所有视频文件夹；未登录默认先展示登录页；精简设置页与首页顶栏排版不再挤压",
            "详情页演员移到分季上方，单集改为单排横滑并修复显示每集专属帧封面，看完 >=95% 右上角打绿勾，片库封面右下角显示共几季",
        ]
    else:
        ota_name = f"bundle-tv-v{version}.zip"
        apk_name = f"jiuyue-cinema-tv-v{apk_ver}.apk"
        apk_src = os.path.join(REPO_ROOT, "android", "app", "build", "outputs", "apk", "tv", "debug", "app-tv-debug.apk")
        manifest_path = os.path.join(DOCS_DIR, "tv-version.json")
        title = "免重装热更 · 自动扫库 / 单排横选 / 演员置顶 / 默认登录页"
        notes = [
            "默认自动扫描 /我的备份 下视频目录；详情页演员置于季标签上方，剧集单排横向遥控器畅选，看完 >=95% 右上角显示小勾",
            "片库封面右下角展示季数与集数，单集优先展示每集专属视频帧封面，移除冗余排序与显示设置",
        ]

    ota_path = os.path.join(DOCS_OTA_DIR, ota_name)
    ota_mb = _zip_dir(dist_dir, ota_path)
    print(f"[OK] ({variant}) OTA: {ota_path} ({ota_mb:.2f} MB)")

    apk_dst = os.path.join(DOCS_RELEASES_DIR, apk_name)
    if apk_ver == version and os.path.isfile(apk_src):
        shutil.copy2(apk_src, apk_dst)
        print(f"[OK] ({variant}) APK: {apk_dst} ({os.path.getsize(apk_dst)/1048576:.2f} MB)")

    _write_manifest(manifest_path, version, apk_ver, ota_name, apk_name, title, notes)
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

    html = f"""<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>九月影院 · 安卓手机 &amp; 投影仪 TV 下载页</title>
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
    <img class="logo" src="./app/icon-192.png" alt="九月影院" />
    <h1>九月影院</h1>
    <div class="sub-title">天翼云盘直连原画 · 手机版 &amp; 投影仪 TV 专用版</div>
    <div id="ver" class="pill">v{version} · 支持免重装热更新</div>

    <div id="setupBadge" class="setup-badge">
      ✅ 已附带片库目录分享口令，下载安装后打开 App 即可自动导入目录！
    </div>

    <a id="phoneBtn" class="btn btn-phone" href="https://gh-proxy.org/{raw_phone}">
      安卓手机版 · 下载 APK（手势倍速 / 滑屏快进）
    </a>
    <a id="tvBtn" class="btn btn-tv" href="https://gh-proxy.org/{raw_tv}">
      投影仪 / 电视 TV 版 · 下载 APK（横屏遥控器专用）
    </a>

    <div class="tip">
      <strong>怎么选？</strong><br />
      • <strong>手机</strong>装红色按钮（支持长按 2 倍速、左右滑进度、亮度/音量手势）；<br />
      • <strong>投影仪/电视</strong>装橙色按钮（强制横屏 + 兼容老旧系统 WebView + 遥控器方向键操作）。
    </div>

    <div class="mirrors">
      <a class="sub" href="./releases/{phone_apk}">手机版 Pages 直下</a>
      <a class="sub" href="./releases/{tv_apk}">TV 版 Pages 直下</a>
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
      }}
      fetch('./version.json?t=' + Date.now()).then(function (r) {{ return r.json(); }}).then(function (d) {{
        if (d.appVersion) document.getElementById('ver').textContent = 'v' + d.appVersion + ' · 支持免重装热更新';
        if (d.androidDownloadUrl) document.getElementById('phoneBtn').href = d.androidDownloadUrl;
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
