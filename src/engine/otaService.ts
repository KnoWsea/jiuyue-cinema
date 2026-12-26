import { App as CapApp } from '@capacitor/app';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export const IS_TV_EDITION =
  ((import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_APP_VARIANT || '') === 'tv';
export const CINEMA_APP_VERSION = '1.9.1';
export const CINEMA_VERSION_CODE = 191;

let cachedNativeBuild: number | null = null;
export async function getInstalledNativeVersionCode(): Promise<number> {
  if (cachedNativeBuild !== null) return cachedNativeBuild;
  if (Capacitor.isNativePlatform()) {
    try {
      const info = await CapApp.getInfo();
      const n = parseInt(info.build, 10);
      if (Number.isFinite(n) && n > 0) {
        cachedNativeBuild = n;
        return n;
      }
    } catch {
      // ignore
    }
  }
  return CINEMA_VERSION_CODE;
}

export interface CinemaVersionManifest {
  appVersion: string;
  versionCode?: number;
  apkVersionCode?: number;
  bundleVersion?: string;
  bundleUrl?: string;
  bundleUrls?: string[];
  deltaBundleUrl?: string;
  deltaBundleUrls?: string[];
  deltaBaseVersionCode?: number;
  androidDownloadUrl?: string;
  androidDownloadUrls?: string[];
  releaseTitle?: string;
  releaseNotes?: string[];
}

export interface CinemaDownloadProgress {
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBytesPerSec?: number;
  stage?: 'apk' | 'ota';
}

interface ApkUpdaterPlugin {
  downloadAndInstall(options: {
    url?: string;
    urls?: string[];
    fileName?: string;
  }): Promise<{ status: 'installing' | 'need_permission' | 'manual_install'; filePath?: string; message?: string }>;
  downloadAndApplyWebBundle(options: {
    url?: string;
    urls?: string[];
    deltaUrl?: string;
    deltaUrls?: string[];
    baseVersionCode?: number;
    bundleVersion: string;
  }): Promise<{ status: 'applied'; bundleVersion: string; incremental?: boolean }>;
  readClipboardText(): Promise<{ text?: string }>;
  addListener(
    eventName: 'downloadProgress',
    listenerFunc: (data: CinemaDownloadProgress) => void
  ): Promise<PluginListenerHandle>;
}

const ApkUpdater = registerPlugin<ApkUpdaterPlugin>('ApkUpdater');

/**
 * 优先走 Android 原生 ClipboardManager（前台有焦点即可直接读取，绕过 WebView 静默权限拦截），
 * 网页/iOS 退回 navigator.clipboard.readText()
 */
export async function readClipboardTextSafe(): Promise<string> {
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('ApkUpdater')) {
    try {
      const res = await ApkUpdater.readClipboardText();
      if (res && typeof res.text === 'string' && res.text.trim()) {
        return res.text;
      }
    } catch {
      // fallback to browser clipboard API
    }
  }
  try {
    if (navigator.clipboard?.readText) {
      return (await navigator.clipboard.readText()) || '';
    }
  } catch {
    // ignore permission denied
  }
  return '';
}

/**
 * 实测国内低延迟高带宽多节点清单源（均支持实时同步最新 commit，无 12h CDN 旧缓存）
 */
const MANIFEST_FILE = IS_TV_EDITION ? 'tv-version.json' : 'version.json';
const MANIFEST_URLS = [
  `https://knowsea.github.io/jiuyue-cinema/${MANIFEST_FILE}`,
  `https://raw.githubusercontent.com/KnoWsea/jiuyue-cinema/main/docs/${MANIFEST_FILE}`,
  `https://gh-proxy.com/https://raw.githubusercontent.com/KnoWsea/jiuyue-cinema/main/docs/${MANIFEST_FILE}`,
  `https://hk.gh-proxy.com/https://raw.githubusercontent.com/KnoWsea/jiuyue-cinema/main/docs/${MANIFEST_FILE}`,
  `https://edgeone.gh-proxy.com/https://raw.githubusercontent.com/KnoWsea/jiuyue-cinema/main/docs/${MANIFEST_FILE}`,
  `https://gh-proxy.org/https://raw.githubusercontent.com/KnoWsea/jiuyue-cinema/main/docs/${MANIFEST_FILE}`,
];

export function compareVersion(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

function buildFastBundleUrls(manifest: CinemaVersionManifest): string[] {
  const rel = (manifest.bundleUrl || (manifest.bundleVersion ? `ota/bundle-v${manifest.bundleVersion}.zip` : '')).replace(/^\/+/, '');
  const list: string[] = [];
  const add = (u?: string) => {
    if (u && u.trim() && !list.includes(u.trim())) list.push(u.trim());
  };
  if (rel) {
    const raw = `https://raw.githubusercontent.com/KnoWsea/jiuyue-cinema/main/docs/${rel}`;
    add(`https://gh-proxy.com/${raw}`);
    add(`https://edgeone.gh-proxy.com/${raw}`);
    add(`https://gh-proxy.org/${raw}`);
    add(`https://knowsea.github.io/jiuyue-cinema/${rel}`);
    add(`https://hk.gh-proxy.com/${raw}`);
  }
  if (Array.isArray(manifest.bundleUrls)) {
    manifest.bundleUrls.forEach(add);
  }
  return list;
}

function buildFastDeltaUrls(manifest: CinemaVersionManifest): string[] {
  const rel = (manifest.deltaBundleUrl || '').replace(/^\/+/, '');
  const list: string[] = [];
  const add = (u?: string) => {
    if (u && u.trim() && !list.includes(u.trim())) list.push(u.trim());
  };
  if (rel) {
    const raw = `https://raw.githubusercontent.com/KnoWsea/jiuyue-cinema/main/docs/${rel}`;
    add(`https://gh-proxy.com/${raw}`);
    add(`https://edgeone.gh-proxy.com/${raw}`);
    add(`https://gh-proxy.org/${raw}`);
    add(`https://knowsea.github.io/jiuyue-cinema/${rel}`);
    add(`https://hk.gh-proxy.com/${raw}`);
  }
  if (Array.isArray(manifest.deltaBundleUrls)) {
    manifest.deltaBundleUrls.forEach(add);
  }
  return list;
}

/**
 * 多节点并发竞速获取版本清单：
 * - 同时发出全部国内镜像请求（单节点限时 4.5s），彻底消除串行等待死节点超时
 * - 一旦任意节点返回比本地更新的版本立即结束；否则在首个响应后再宽限 450ms 取最高版本
 */
export async function fetchCinemaManifest(): Promise<CinemaVersionManifest | null> {
  const ts = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    let remaining = MANIFEST_URLS.length;
    let best: CinemaVersionManifest | null = null;
    let graceTimer: number | null = null;
    const controllers: AbortController[] = [];

    const finish = (result: CinemaVersionManifest | null) => {
      if (settled) return;
      settled = true;
      if (graceTimer !== null) window.clearTimeout(graceTimer);
      controllers.forEach((c) => c.abort());
      resolve(result);
    };

    const pickBetter = (a: CinemaVersionManifest | null, b: CinemaVersionManifest): CinemaVersionManifest => {
      if (!a) return b;
      const va = a.bundleVersion || a.appVersion;
      const vb = b.bundleVersion || b.appVersion;
      return compareVersion(vb, va) > 0 ? b : a;
    };

    for (const base of MANIFEST_URLS) {
      const controller = new AbortController();
      controllers.push(controller);
      const timer = window.setTimeout(() => controller.abort(), 4500);

      fetch(`${base}?t=${ts}`, { cache: 'no-store', signal: controller.signal })
        .then(async (resp) => {
          window.clearTimeout(timer);
          if (!resp.ok) return null;
          const data = (await resp.json()) as CinemaVersionManifest;
          return data && (data.bundleVersion || data.appVersion) ? data : null;
        })
        .catch(() => {
          window.clearTimeout(timer);
          return null;
        })
        .then((data) => {
          remaining -= 1;
          if (settled) return;
          if (data) {
            best = pickBetter(best, data);
            const ver = best.bundleVersion || best.appVersion;
            if (compareVersion(ver, CINEMA_APP_VERSION) > 0) {
              finish(best);
              return;
            }
            if (graceTimer === null) {
              graceTimer = window.setTimeout(() => finish(best), 1800);
            }
          }
          if (remaining <= 0) {
            finish(best);
          }
        });
    }
  });
}

export async function checkCinemaUpdateSilent(): Promise<{
  hasUpdate: boolean;
  needsApkInstall: boolean;
  remoteVersion: string;
  manifest: CinemaVersionManifest | null;
}> {
  const manifest = await fetchCinemaManifest();
  if (!manifest) {
    return { hasUpdate: false, needsApkInstall: false, remoteVersion: CINEMA_APP_VERSION, manifest: null };
  }
  const remoteVersion = manifest.bundleVersion || manifest.appVersion;
  const nativeCode = await getInstalledNativeVersionCode();
  const needsApkInstall =
    Capacitor.isNativePlatform() &&
    typeof manifest.apkVersionCode === 'number' &&
    manifest.apkVersionCode > nativeCode;
  const hasWebUpdate = compareVersion(remoteVersion, CINEMA_APP_VERSION) > 0;
  return {
    hasUpdate: needsApkInstall || hasWebUpdate,
    needsApkInstall,
    remoteVersion,
    manifest,
  };
}

export async function applyCinemaUpdate(
  manifest: CinemaVersionManifest,
  onProgress?: (p: CinemaDownloadProgress) => void
): Promise<{ updated: boolean; message: string }> {
  const remoteVer = manifest.bundleVersion || manifest.appVersion;
  const nativeCode = await getInstalledNativeVersionCode();
  const needApk =
    typeof manifest.apkVersionCode === 'number' && manifest.apkVersionCode > nativeCode;
  const apkUrls = Array.isArray(manifest.androidDownloadUrls)
    ? manifest.androidDownloadUrls
    : manifest.androidDownloadUrl
      ? [manifest.androidDownloadUrl]
      : [];

  const urls = buildFastBundleUrls(manifest);
  const deltaUrls = buildFastDeltaUrls(manifest);
  const hasWebUpdate = compareVersion(remoteVer, CINEMA_APP_VERSION) > 0;

  if (needApk && Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('ApkUpdater') && apkUrls.length > 0) {
    let listener: PluginListenerHandle | null = null;
    let fallbackToWebOta = false;
    let manualHint = '';
    try {
      if (onProgress) {
        listener = await ApkUpdater.addListener('downloadProgress', onProgress);
      }
      const res = await ApkUpdater.downloadAndInstall({
        urls: apkUrls,
        fileName: IS_TV_EDITION
          ? `jiuyue-cinema-tv-v${manifest.appVersion}.apk`
          : `jiuyue-cinema-v${manifest.appVersion}.apk`,
      });
      if (res.status === 'manual_install') {
        fallbackToWebOta = true;
        manualHint =
          res.message || '当前设备系统限制应用内安装 APK，请使用手机电视助手或 U 盘安装新版 APK';
      } else {
        return {
          updated: false,
          message:
            res.status === 'need_permission'
              ? '请允许安装未知来源应用后，再次点击「升级」完成安装'
              : `已下载 v${manifest.appVersion} 安装包，正在拉起系统安装…`,
        };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '');
      if (/no activity found|activitynotfound|调起安装失败|未知来源/i.test(msg)) {
        fallbackToWebOta = true;
        manualHint = '当前设备系统未开放应用内安装入口，请用手机电视助手或 U 盘安装新版 APK';
      } else {
        throw err;
      }
    } finally {
      if (listener) await listener.remove();
    }

    if (fallbackToWebOta) {
      if (hasWebUpdate && urls.length > 0) {
        let otaListener: PluginListenerHandle | null = null;
        try {
          if (onProgress) {
            otaListener = await ApkUpdater.addListener('downloadProgress', onProgress);
          }
          await ApkUpdater.downloadAndApplyWebBundle({
            urls,
            deltaUrls: deltaUrls.length > 0 ? deltaUrls : undefined,
            baseVersionCode: manifest.deltaBaseVersionCode || 0,
            bundleVersion: remoteVer,
          });
          return {
            updated: true,
            message: `设备系统限制直装 APK，已自动热更界面至 v${remoteVer}（更换桌面图标请用电视助手安装一次新版 APK）`,
          };
        } finally {
          if (otaListener) await otaListener.remove();
        }
      }
      return { updated: false, message: manualHint };
    }
  }

  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('ApkUpdater') && urls.length > 0) {
    let listener: PluginListenerHandle | null = null;
    try {
      if (onProgress) {
        listener = await ApkUpdater.addListener('downloadProgress', onProgress);
      }
      await ApkUpdater.downloadAndApplyWebBundle({
        urls,
        deltaUrls: deltaUrls.length > 0 ? deltaUrls : undefined,
        baseVersionCode: manifest.deltaBaseVersionCode || 0,
        bundleVersion: remoteVer,
      });
      return { updated: true, message: `已更新至 v${remoteVer}，即将自动刷新！` };
    } finally {
      if (listener) await listener.remove();
    }
  }

  // Web / iOS PWA 直接清理缓存并刷新拿最新版
  if ('caches' in window) {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  }
  if ('serviceWorker' in navigator) {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((r) => r.update().catch(() => {})));
  }
  await fetch('./index.html', { cache: 'reload' }).catch(() => {});
  window.location.reload();
  return { updated: true, message: `正在更新至 v${remoteVer}...` };
}
