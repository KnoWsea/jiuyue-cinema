# -*- coding: utf-8 -*-
"""
九月影院 OTA 打包、APK 同步与 GitHub Pages 下载分享页发布脚本（对齐饼饼小厨房 / 老丢丢背诵）：
1. 同步 dist/ -> docs/app/
2. 打包 docs/ota/bundle-v<ver>.zip（Android 手机 & 投影仪免重装秒更包）
3. 若已编译 APK，同步至 docs/releases/jiuyue-cinema-v<ver>.apk
4. 生成分享安装引导页 docs/index.html（支持 #setup=JYC1:... 自动复制片库分享口令）与 docs/version.json
"""
import datetime
import json
import os
import re
import shutil
import sys
import zipfile

REPO_ROOT = r"C:\Users\admin\jiuyue-cinema"
DIST_DIR = os.path.join(REPO_ROOT, "dist")
DOCS_DIR = os.path.join(REPO_ROOT, "docs")
DOCS_APP_DIR = os.path.join(DOCS_DIR, "app")
DOCS_OTA_DIR = os.path.join(DOCS_DIR, "ota")
DOCS_RELEASES_DIR = os.path.join(DOCS_DIR, "releases")
APK_DEBUG_PATH = os.path.join(REPO_ROOT, "android", "app", "build", "outputs", "apk", "debug", "app-debug.apk")
GH_REPO = "KnoWsea/jiuyue-cinema"
PAGES_BASE = "https://knowsea.github.io/jiuyue-cinema"


def sync_docs(version: str = "1.0.2", apk_version: str | None = None, title: str = "修复手机登录页排版与状态栏遮挡", notes: list[str] | None = None):
    if not os.path.isdir(DIST_DIR):
        raise SystemExit("dist/ 不存在，请先运行 npm run build")

    apk_ver = apk_version or version
    os.makedirs(DOCS_DIR, exist_ok=True)
    os.makedirs(DOCS_OTA_DIR, exist_ok=True)
    os.makedirs(DOCS_RELEASES_DIR, exist_ok=True)

    with open(os.path.join(DOCS_DIR, ".nojekyll"), "w", encoding="utf-8") as f:
        f.write("")

    if os.path.exists(DOCS_APP_DIR):
        shutil.rmtree(DOCS_APP_DIR)
    shutil.copytree(DIST_DIR, DOCS_APP_DIR)

    ota_name = f"bundle-v{version}.zip"
    ota_path = os.path.join(DOCS_OTA_DIR, ota_name)
    with zipfile.ZipFile(ota_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for root, _, files in os.walk(DIST_DIR):
            for fn in files:
                full = os.path.join(root, fn)
                rel = os.path.relpath(full, DIST_DIR).replace("\\", "/")
                zf.write(full, rel)
    ota_mb = os.path.getsize(ota_path) / (1024.0 * 1024.0)
    print(f"[OK] OTA 热更新包: {ota_path} ({ota_mb:.2f} MB)")

    apk_name = f"jiuyue-cinema-v{apk_ver}.apk"
    apk_dst = os.path.join(DOCS_RELEASES_DIR, apk_name)
    if os.path.isfile(APK_DEBUG_PATH) and (apk_ver == version or not os.path.isfile(apk_dst)):
        shutil.copy2(APK_DEBUG_PATH, apk_dst)
        apk_mb = os.path.getsize(apk_dst) / (1024.0 * 1024.0)
        print(f"[OK] Android APK: {apk_dst} ({apk_mb:.2f} MB)")
    elif os.path.isfile(apk_dst):
        apk_mb = os.path.getsize(apk_dst) / (1024.0 * 1024.0)
        print(f"[OK] 保留已发布 Android APK: {apk_dst} ({apk_mb:.2f} MB)")

    raw_ota = f"https://raw.githubusercontent.com/{GH_REPO}/main/docs/ota/{ota_name}"
    raw_apk = f"https://raw.githubusercontent.com/{GH_REPO}/main/docs/releases/{apk_name}"
    rel_apk = f"https://github.com/{GH_REPO}/releases/download/v{apk_ver}/{apk_name}"

    landing_html = f"""<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>九月影院 · 安卓手机 &amp; 投影仪安装页</title>
  <link rel="icon" type="image/png" href="./app/icon-192.png" />
  <link rel="apple-touch-icon" sizes="180x180" href="./app/apple-touch-icon.png" />
  <style>
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
      background-color: #FFF9F1;
      background-image: radial-gradient(rgba(217, 83, 79, 0.08) 1.2px, transparent 1.2px);
      background-size: 22px 22px;
      color: #3D261C;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      padding: 20px;
    }}
    .card {{
      background: #FFFCF8;
      border: 1.5px solid #EFE0CF;
      border-radius: 28px;
      padding: 28px 22px 24px;
      max-width: 420px;
      width: 100%;
      text-align: center;
      box-shadow: 0 10px 28px rgba(122, 74, 42, 0.10);
    }}
    .logo {{
      width: 92px; height: 92px; border-radius: 22px;
      border: 2px solid #F2DFC5;
      box-shadow: 0 6px 14px rgba(122, 74, 42, 0.12);
      margin-bottom: 12px;
    }}
    h1 {{ margin: 0 0 6px; font-size: 22px; font-weight: 800; }}
    .sub-title {{ font-size: 12px; color: #8C705F; font-weight: 700; margin-bottom: 12px; }}
    .pill {{
      display: inline-block; background: #FFF0ED; color: #C43E3A;
      border: 1px solid #F8C6BF; border-radius: 99px;
      padding: 4px 13px; font-size: 12px; font-weight: 800; margin-bottom: 14px;
    }}
    .setup-badge {{
      display: none; background: #E8F9F0; border: 1px solid #B5E8CE; color: #1F7A50;
      border-radius: 14px; padding: 10px 12px; font-size: 12px; font-weight: 700;
      line-height: 1.5; text-align: left; margin-bottom: 14px;
    }}
    .setup-badge.show {{ display: block; }}
    .setup-copy-btn {{
      margin-top: 6px; display: inline-block; background: #fff;
      border: 1px solid #96DBB8; color: #1F7A50; border-radius: 10px;
      padding: 4px 10px; font-size: 11px; font-weight: 800; cursor: pointer;
    }}
    a.btn {{
      display: block; background: #D9534F; color: #fff; text-decoration: none;
      font-weight: 800; padding: 13.5px 14px; border-radius: 16px;
      box-shadow: 0 4px 0 #B53B38; margin-bottom: 12px; font-size: 14.5px;
    }}
    a.btn:active {{ transform: translateY(2px); }}
    .tip {{
      font-size: 12px; color: #7D6354; line-height: 1.65;
      background: #FFF7EC; border: 1px solid #F1DFC7; border-radius: 14px;
      padding: 11px 13px; text-align: left; margin: 4px 0 14px;
    }}
    .mirrors {{ display: flex; justify-content: center; gap: 14px; flex-wrap: wrap; }}
    a.sub {{ color: #8C705F; font-size: 12px; font-weight: 700; text-decoration: none; }}
    a.sub:hover {{ color: #C43E3A; }}
  </style>
</head>
<body>
  <div class="card">
    <img class="logo" src="./app/icon-192.png" alt="九月影院" />
    <h1>九月影院</h1>
    <div class="sub-title">天翼云盘直连原画 · 手机 &amp; 投影仪二合一</div>
    <div id="ver" class="pill">v{version} · 支持免重装热更新</div>

    <div id="setupBadge" class="setup-badge">
      <div id="setupBadgeText">✅ 已附带片库目录分享口令，下载安装后打开 App 即可自动导入目录！</div>
      <button id="copySetupBtn" type="button" class="setup-copy-btn">复制分享口令（备用）</button>
    </div>

    <a id="apkBtn" class="btn" href="https://gh-proxy.org/{raw_apk}">
      安卓手机 / 安卓投影仪 · 下载 APK
    </a>
    <div class="tip">
      <strong>安卓手机 / 投影仪（极米、当贝、坚果等）：</strong><br />
      同一份 APK 同时适配手机触摸与投影仪遥控器方向键，安装后内置自动热更新，后续升级无需重装 APK。
    </div>

    <div class="mirrors">
      <a class="sub" href="./releases/{apk_name}">备用线路 1（Pages 直下）</a>
      <a class="sub" href="https://github.com/{GH_REPO}/releases">备用线路 2（GitHub Releases）</a>
    </div>
  </div>
  <script>
    (function () {{
      var m = (location.hash || '').match(/setup=([^&]+)/);
      var setupCode = m ? decodeURIComponent(m[1]) : '';
      var badge = document.getElementById('setupBadge');
      var apkBtn = document.getElementById('apkBtn');
      var copyBtn = document.getElementById('copySetupBtn');
      function copyStr(text) {{
        if (!text) return;
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).catch(function () {{}});
      }}
      if (setupCode) {{
        badge.classList.add('show');
        apkBtn.addEventListener('click', function () {{ copyStr(setupCode); }});
        copyBtn.addEventListener('click', function () {{ copyStr(setupCode); copyBtn.textContent = '✓ 已复制分享口令'; }});
      }}
      fetch('./version.json?t=' + Date.now()).then(function (r) {{ return r.json(); }}).then(function (d) {{
        if (d.appVersion) document.getElementById('ver').textContent = 'v' + d.appVersion + ' · 支持免重装热更新';
        if (d.androidDownloadUrl) apkBtn.href = d.androidDownloadUrl;
      }}).catch(function () {{}});
    }})();
  </script>
</body>
</html>
"""
    with open(os.path.join(DOCS_DIR, "index.html"), "w", encoding="utf-8") as f:
        f.write(landing_html)

    ver_parts = [int(p) for p in re.findall(r"\d+", version)[:3]]
    while len(ver_parts) < 3:
        ver_parts.append(0)
    ver_code = ver_parts[0] * 100 + ver_parts[1] * 10 + ver_parts[2]

    apk_parts = [int(p) for p in re.findall(r"\d+", apk_ver)[:3]]
    while len(apk_parts) < 3:
        apk_parts.append(0)
    apk_ver_code = apk_parts[0] * 100 + apk_parts[1] * 10 + apk_parts[2]

    manifest = {
        "appVersion": version,
        "versionCode": ver_code,
        "apkVersionCode": apk_ver_code,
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
        "releaseNotes": notes or [
            "天翼云盘网页账号直连原画播放，无需中继服务器",
            "按根目录命名节目，自动识别中文/S季/年份分季与日期排序",
            "安卓手机与投影仪 TV 二合一，内置极速免重装热更新与分享口令",
        ],
        "updatedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
    }
    with open(os.path.join(DOCS_DIR, "version.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)

    print(f"[OK] 已更新安装页、OTA 与 version.json -> {DOCS_DIR} (v{version})")


if __name__ == "__main__":
    ver = sys.argv[1] if len(sys.argv) > 1 else "1.0.0"
    apk_ver = sys.argv[2] if len(sys.argv) > 2 else None
    sync_docs(ver, apk_ver)
