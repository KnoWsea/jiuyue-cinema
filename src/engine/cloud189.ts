import { Capacitor, registerPlugin } from '@capacitor/core';
import type { CloudFile, CloudFolder, PortableCookie } from '../types';

/**
 * 天翼云盘网页版接口（与网页版本身调用的接口一致）。
 * 登录由用户在内嵌的官方登录页完成；这里只复用登录后的 cookie 发起原生请求。
 */

interface NativeResponse {
  status: number;
  url: string;
  location?: string;
  contentType?: string;
  body: string;
}

export interface DlnaDevice {
  id: string;
  name: string;
  manufacturer?: string;
  host: string;
}

export interface DlnaStatus {
  state: string;
  position: number;
  duration: number;
  volume: number;
}

export type DlnaControlAction = 'play' | 'pause' | 'stop' | 'seek' | 'volume';

interface Cloud189Native {
  openLogin(options?: { url?: string }): Promise<{ completed: boolean }>;
  request(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    followRedirects?: boolean;
    timeout?: number;
    body?: string;
  }): Promise<NativeResponse>;
  resolveRedirect(options: { url: string }): Promise<{ status: number; url: string; contentRange?: string }>;
  prepareStream?(options: {
    key: string;
    url: string;
    fileName?: string;
    totalSize?: number;
    warmup?: boolean;
    warmupHeadChunks?: number;
    warmupOffsetBytes?: number;
    warmupResumeChunks?: number;
    warmupResumeRatio?: number;
    backgroundPriority?: boolean;
  }): Promise<{ proxyUrl: string; totalSize: number; contentType?: string; cachedHeadChunks?: number }>;
  getNativePlaybackCaps?(): Promise<{
    available: boolean;
    engine: string;
    hasFfmpeg?: boolean;
    hasFfprobe?: boolean;
    hwEncoder?: string;
    proxyPort?: number;
    codecs?: string[];
  }>;
  stopTranscode?(options?: { key?: string }): Promise<{ ok: boolean }>;
  hasStreamChunks?(options: {
    key: string;
    chunks: number[];
  }): Promise<{ allHit: boolean; hitCount: number; total: number }>;
  getCachedImagePath(options: { key: string }): Promise<{ hit: boolean; path?: string; size?: number }>;
  cacheImage(options: { key: string; url: string }): Promise<{ path: string; size?: number; cached?: boolean }>;
  clearImageCache(): Promise<{ removed: number }>;
  logout(): Promise<void>;
  exportCookies?(): Promise<{ cookies: PortableCookie[] }>;
  importCookies?(options: { cookies: PortableCookie[]; clearFirst?: boolean }): Promise<{ imported: number }>;
  silentRenew?(): Promise<{ renewed: boolean }>;
  getEnv(): Promise<{
    isTv: boolean;
    isDesktop?: boolean;
    hasTouch: boolean;
    model: string;
    sdk: number;
    widthPx: number;
    heightPx: number;
    density: number;
    supportsPip?: boolean;
  }>;
  setImmersive(options: { on: boolean }): Promise<void>;
  setOrientation(options: { mode: 'auto' | 'landscape' | 'portrait' }): Promise<void>;
  setKeepScreenOn(options: { on: boolean }): Promise<void>;
  getVolume?(): Promise<{ level: number; index?: number; max?: number }>;
  setVolume?(options: { level: number }): Promise<{ level: number; index?: number; max?: number }>;
  getBrightness?(): Promise<{ level: number }>;
  setBrightness(options: { level: number }): Promise<void>;
  setPipState?(options: { enabled: boolean; playing?: boolean; width?: number; height?: number }): Promise<void>;
  enterPip?(options?: { width?: number; height?: number }): Promise<{ entered: boolean }>;
  setMiniWindow?(options: { on: boolean; width?: number; height?: number }): Promise<{ active: boolean }>;
  startWindowDrag?(): Promise<void>;
  startWindowResize?(options: { edge: 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' }): Promise<void>;
  getLanStreamUrl?(options: { key: string }): Promise<{ url: string; lanIp?: string }>;
  registerCastSubtitle?(options: { key: string; content: string }): Promise<{ url: string; lanIp?: string }>;
  dlnaDiscover?(options?: { timeoutMs?: number }): Promise<{ devices: DlnaDevice[]; lanIp?: string }>;
  dlnaCast?(options: {
    deviceId: string;
    url: string;
    title?: string;
    startPosition?: number;
    subtitleUrl?: string;
  }): Promise<{ ok: boolean }>;
  dlnaControl?(options: { deviceId: string; action: DlnaControlAction; value?: number }): Promise<{ ok: boolean }>;
  dlnaStatus?(options: { deviceId: string }): Promise<DlnaStatus>;
  getRemoteServerInfo?(): Promise<{
    lanIp: string;
    port: number;
    pairCode: string;
    deviceName: string;
    isTv: boolean;
    lastRemoteActiveMs: number;
  }>;
  updateRemoteState?(options: { stateJson: string }): Promise<void>;
  scanLanRemotes?(options?: { port?: number }): Promise<{
    lanIp: string;
    devices: Array<{ host: string; port: number; device: string; isTv: boolean }>;
  }>;
}

const CapacitorCloud189 = registerPlugin<Cloud189Native>('Cloud189');

function getDesktopBridge(): Cloud189Native | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { __SIBAO_DESKTOP__?: Cloud189Native }).__SIBAO_DESKTOP__;
}

export function isDesktopCloud(): boolean {
  return Boolean(getDesktopBridge());
}

export const Cloud189: Cloud189Native = {
  openLogin: (opts) => (getDesktopBridge() || CapacitorCloud189).openLogin(opts),
  request: (opts) => (getDesktopBridge() || CapacitorCloud189).request(opts),
  resolveRedirect: (opts) => (getDesktopBridge() || CapacitorCloud189).resolveRedirect(opts),
  prepareStream: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.prepareStream !== 'function') {
      return { proxyUrl: opts.url, totalSize: opts.totalSize || 0, contentType: 'video/mp4', cachedHeadChunks: 0 };
    }
    return impl.prepareStream(opts);
  },
  getNativePlaybackCaps: async () => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.getNativePlaybackCaps !== 'function') {
      return { available: false, engine: 'none', hasFfmpeg: false, codecs: [] };
    }
    try {
      return await impl.getNativePlaybackCaps();
    } catch {
      return { available: false, engine: 'none', hasFfmpeg: false, codecs: [] };
    }
  },
  stopTranscode: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.stopTranscode !== 'function') return { ok: false };
    try {
      return await impl.stopTranscode(opts || {});
    } catch {
      return { ok: false };
    }
  },
  hasStreamChunks: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.hasStreamChunks !== 'function') {
      return { allHit: false, hitCount: 0, total: opts.chunks.length };
    }
    try {
      return await impl.hasStreamChunks(opts);
    } catch {
      return { allHit: false, hitCount: 0, total: opts.chunks.length };
    }
  },
  getCachedImagePath: (opts) => (getDesktopBridge() || CapacitorCloud189).getCachedImagePath(opts),
  cacheImage: (opts) => (getDesktopBridge() || CapacitorCloud189).cacheImage(opts),
  clearImageCache: () => (getDesktopBridge() || CapacitorCloud189).clearImageCache(),
  logout: () => (getDesktopBridge() || CapacitorCloud189).logout(),
  exportCookies: async () => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.exportCookies !== 'function') return { cookies: [] };
    return impl.exportCookies();
  },
  importCookies: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.importCookies !== 'function') return { imported: 0 };
    return impl.importCookies(opts);
  },
  silentRenew: async () => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.silentRenew !== 'function') return { renewed: false };
    return impl.silentRenew();
  },
  getEnv: () => (getDesktopBridge() || CapacitorCloud189).getEnv(),
  setImmersive: (opts) => (getDesktopBridge() || CapacitorCloud189).setImmersive(opts),
  setOrientation: (opts) => (getDesktopBridge() || CapacitorCloud189).setOrientation(opts),
  setKeepScreenOn: (opts) => (getDesktopBridge() || CapacitorCloud189).setKeepScreenOn(opts),
  getVolume: async () => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.getVolume !== 'function') return { level: -1 };
    return impl.getVolume();
  },
  setVolume: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.setVolume !== 'function') return { level: -1 };
    return impl.setVolume(opts);
  },
  getBrightness: async () => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.getBrightness !== 'function') return { level: -1 };
    return impl.getBrightness();
  },
  setBrightness: (opts) => (getDesktopBridge() || CapacitorCloud189).setBrightness(opts),
  setPipState: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.setPipState !== 'function') return;
    await impl.setPipState(opts);
  },
  enterPip: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.enterPip !== 'function') return { entered: false };
    return impl.enterPip(opts || {});
  },
  setMiniWindow: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.setMiniWindow !== 'function') return { active: false };
    return impl.setMiniWindow(opts);
  },
  startWindowDrag: async () => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.startWindowDrag !== 'function') return;
    await impl.startWindowDrag();
  },
  startWindowResize: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.startWindowResize !== 'function') return;
    await impl.startWindowResize(opts);
  },
  getLanStreamUrl: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.getLanStreamUrl !== 'function') return { url: '', lanIp: '' };
    return impl.getLanStreamUrl(opts);
  },
  registerCastSubtitle: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.registerCastSubtitle !== 'function') return { url: '', lanIp: '' };
    return impl.registerCastSubtitle(opts);
  },
  dlnaDiscover: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.dlnaDiscover !== 'function') {
      throw new Error('当前安装包暂不支持投屏，请先升级到 v1.7.4 安装包');
    }
    return impl.dlnaDiscover(opts || {});
  },
  dlnaCast: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.dlnaCast !== 'function') {
      throw new Error('当前安装包暂不支持投屏，请先升级到 v1.7.4 安装包');
    }
    return impl.dlnaCast(opts);
  },
  dlnaControl: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.dlnaControl !== 'function') return { ok: false };
    return impl.dlnaControl(opts);
  },
  dlnaStatus: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.dlnaStatus !== 'function') {
      return { state: 'UNKNOWN', position: 0, duration: 0, volume: -1 };
    }
    return impl.dlnaStatus(opts);
  },
  getRemoteServerInfo: async () => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.getRemoteServerInfo !== 'function') {
      return { lanIp: '', port: 0, pairCode: '', deviceName: '', isTv: false, lastRemoteActiveMs: 0 };
    }
    return impl.getRemoteServerInfo();
  },
  updateRemoteState: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.updateRemoteState !== 'function') return;
    await impl.updateRemoteState(opts);
  },
  scanLanRemotes: async (opts) => {
    const impl = getDesktopBridge() || CapacitorCloud189;
    if (typeof impl.scanLanRemotes !== 'function') {
      return { lanIp: '', devices: [] };
    }
    return impl.scanLanRemotes(opts || {});
  },
};

export const BASE = 'https://cloud.189.cn';
export const ROOT_FOLDER_ID = '-11';

export class SessionExpiredError extends Error {
  constructor() {
    super('天翼云盘登录已失效，请重新登录');
    this.name = 'SessionExpiredError';
  }
}

export function isNativeCloud(): boolean {
  return isDesktopCloud() || (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('Cloud189'));
}

/** 超过 2^53 的文件 id 先转成字符串，避免 JSON 精度丢失 */
function fixBigIds(txt: string): string {
  return txt.replace(/"(id|parentId|folderId|fileId)":\s*(-?\d{15,})/g, '"$1":"$2"');
}

let silentRenewInFlight: Promise<boolean> | null = null;

async function apiGetRaw<T = any>(path: string): Promise<T> {
  if (!isNativeCloud()) {
    throw new Error('请在安卓 App 中使用（浏览器无法直接访问天翼云盘接口）');
  }
  const sep = path.includes('?') ? '&' : '?';
  const res = await Cloud189.request({
    url: `${BASE}${path}${sep}noCache=${Math.random()}`,
    headers: {
      Accept: 'application/json;charset=UTF-8',
      Referer: `${BASE}/web/main/`,
    },
    followRedirects: false,
  });
  if (res.status === 401 || res.status === 302 || /^\s*</.test(res.body || '')) {
    throw new SessionExpiredError();
  }
  let data: any;
  try {
    data = JSON.parse(fixBigIds(res.body || '{}'));
  } catch {
    throw new Error(`云盘返回异常（HTTP ${res.status}）`);
  }
  const code = data?.res_code ?? data?.errorCode;
  const errMsg = String(data?.res_message || data?.errorMsg || '');
  if (
    code === 'InvalidSessionKey' ||
    code === 'UserInvalidOpenToken' ||
    code === 'InvalidAccessToken' ||
    /check ip error/i.test(errMsg) ||
    /check ip error/i.test(res.body || '')
  ) {
    throw new SessionExpiredError();
  }
  if (res.status >= 400 && code !== 0) {
    throw new Error(data?.res_message || data?.errorMsg || `云盘请求失败（HTTP ${res.status}）`);
  }
  return data as T;
}

/**
 * 统一请求天翼云盘接口：若遇 IP 切换 / 会话过期（InvalidSessionKey / check ip error），
 * 自动合并并发做一次无感 SSO 续期并重试，避免切 Wi-Fi/代理后扫描变 0 集或封面错乱。
 */
async function apiGet<T = any>(path: string, allowRenew = true): Promise<T> {
  try {
    return await apiGetRaw<T>(path);
  } catch (err) {
    if (allowRenew && err instanceof SessionExpiredError) {
      const renewed = await trySilentRenewSession();
      if (renewed) {
        return await apiGetRaw<T>(path);
      }
    }
    throw err;
  }
}

export interface CloudUser {
  loginName?: string;
  nickname?: string;
}

/**
 * 利用已持久化的 30 天 SSO Cookie 静默走一次官方 loginUrl 跳转链，无感刷新 SESSION / COOKIE_LOGIN_USER。
 * 优先使用原生隐藏 WebView（支持完整 JS + 302 SSO 换票），旧版原生壳退回 HTTP 请求。
 */
export async function trySilentRenewSession(): Promise<boolean> {
  if (!isNativeCloud()) return false;
  if (silentRenewInFlight) return silentRenewInFlight;
  silentRenewInFlight = (async () => {
    try {
      let usedNativeWebView = false;
      try {
        const sr = await Cloud189.silentRenew?.();
        if (sr && typeof sr.renewed === 'boolean') {
          usedNativeWebView = true;
          if (sr.renewed) {
            const d = await apiGetRaw('/api/open/user/getUserInfoForPortal.action');
            if (d?.res_code === 0 || d?.res_code === undefined) return true;
          }
        }
      } catch {
        // 旧版 APK 无 silentRenew 方法，退回 request
      }
      if (!usedNativeWebView) {
        await Cloud189.request({
          url: `${BASE}/api/portal/loginUrl.action?redirectURL=${encodeURIComponent(`${BASE}/web/main/`)}`,
          headers: { Referer: `${BASE}/web/login.html` },
          followRedirects: true,
          timeout: 12000,
        });
      }
      const d = await apiGetRaw('/api/open/user/getUserInfoForPortal.action');
      return d?.res_code === 0 || d?.res_code === undefined;
    } catch {
      return false;
    } finally {
      silentRenewInFlight = null;
    }
  })();
  return silentRenewInFlight;
}

export async function exportCloudCookies(): Promise<PortableCookie[]> {
  if (!isNativeCloud()) return [];
  try {
    const res = await Cloud189.exportCookies?.();
    if (!res || !Array.isArray(res.cookies)) return [];
    return res.cookies.filter(
      (c) => c && typeof c.name === 'string' && c.name.trim() && typeof c.domain === 'string' && /189\.cn/i.test(c.domain)
    );
  } catch {
    return [];
  }
}

export async function importCloudCookies(cookies: PortableCookie[], clearFirst = true): Promise<number> {
  if (!isNativeCloud() || !cookies.length) return 0;
  try {
    const res = await Cloud189.importCookies?.({ cookies, clearFirst });
    return Number(res?.imported) || 0;
  } catch {
    return 0;
  }
}

export async function getUserInfo(): Promise<CloudUser> {
  const d = await apiGet('/api/open/user/getUserInfoForPortal.action', true);
  if (d?.res_code !== 0 && d?.res_code !== undefined) throw new SessionExpiredError();
  return { loginName: d?.loginName, nickname: d?.nickname || d?.nickName };
}

export async function openLogin(): Promise<boolean> {
  if (!isNativeCloud()) throw new Error('请在安卓 App 中登录');
  const r = await Cloud189.openLogin();
  return Boolean(r?.completed);
}

export async function logout(): Promise<void> {
  if (isNativeCloud()) await Cloud189.logout();
}

export async function listFolder(folderId: string): Promise<{ folders: CloudFolder[]; files: CloudFile[] }> {
  const folders: CloudFolder[] = [];
  const files: CloudFile[] = [];
  for (let pageNum = 1; pageNum <= 50; pageNum++) {
    const d = await apiGet(
      `/api/open/file/listFiles.action?pageSize=100&pageNum=${pageNum}&mediaType=0&folderId=${encodeURIComponent(folderId)}&iconOption=5&orderBy=filename&descending=false`
    );
    const fl = d?.fileListAO || {};
    const fo: any[] = fl.folderList || [];
    const fi: any[] = fl.fileList || [];
    for (const f of fo) {
      folders.push({ id: String(f.id), name: f.name, parentId: f.parentId ? String(f.parentId) : undefined, fileCount: f.fileCount, lastOpTime: f.lastOpTime });
    }
    for (const f of fi) {
      files.push({
        id: String(f.id),
        name: f.name,
        size: Number(f.size) || 0,
        mediaType: f.mediaType,
        md5: f.md5,
        lastOpTime: f.lastOpTime,
        createDate: f.createDate,
        thumbUrl: f.icon?.largeUrl,
        smallThumbUrl: f.icon?.smallUrl,
      });
    }
    const total = Number(fl.count) || 0;
    if (fo.length + fi.length < 100 || folders.length + files.length >= total) break;
  }
  return { folders, files };
}

// ---------------- 小文件（图片 / nfo）下载地址，带内存 + localStorage 持久化缓存 ----------------

const URL_CACHE_LS_KEY = 'jyc_file_url_cache_v1';
const urlCache = new Map<string, { url: string; at: number }>();
const URL_TTL = 45 * 60 * 1000;

try {
  const raw = localStorage.getItem(URL_CACHE_LS_KEY);
  if (raw) {
    const parsed = JSON.parse(raw) as Record<string, { url: string; at: number }>;
    const now = Date.now();
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v.url === 'string' && typeof v.at === 'number' && now - v.at < URL_TTL) {
        urlCache.set(k, v);
      }
    }
  }
} catch {
  // ignore
}

let persistUrlTimer: number | null = null;
function schedulePersistUrlCache(): void {
  if (persistUrlTimer !== null) return;
  persistUrlTimer = window.setTimeout(() => {
    persistUrlTimer = null;
    try {
      const now = Date.now();
      const obj: Record<string, { url: string; at: number }> = {};
      let count = 0;
      for (const [k, v] of urlCache.entries()) {
        if (now - v.at < URL_TTL && count < 400) {
          obj[k] = v;
          count++;
        }
      }
      localStorage.setItem(URL_CACHE_LS_KEY, JSON.stringify(obj));
    } catch {
      // ignore quota errors
    }
  }, 800);
}

/** 小文件直链（大文件会返回 FileTooLarge，视频请用 getPlayableUrl） */
export async function getFileUrl(fileId: string, forceRefresh = false): Promise<string> {
  if (!forceRefresh) {
    const hit = urlCache.get(fileId);
    if (hit && Date.now() - hit.at < URL_TTL) return hit.url;
  }
  const d = await apiGet(`/api/open/file/getFileDownloadUrl.action?fileId=${encodeURIComponent(fileId)}`);
  const raw = String(d?.fileDownloadUrl || '').replace(/&amp;/g, '&');
  if (!raw) throw new Error(d?.res_message || '获取文件地址失败');
  // 解析一次跳转得到 CDN 地址，后续 <img> 直接使用，不消耗一次性地址
  const cdn = await Cloud189.resolveRedirect({ url: raw }).then((r) => r.url).catch(() => raw);
  urlCache.set(fileId, { url: cdn, at: Date.now() });
  schedulePersistUrlCache();
  return cdn;
}

function isCloudErrorDocument(body: string): { isErr: boolean; code?: string } {
  const head = (body || '').slice(0, 600).trim();
  if (!head) return { isErr: false };
  if (/^<\?xml[\s\S]*?<Error>/i.test(head) || /^<Error>/i.test(head)) {
    const m = head.match(/<Code>([^<]+)<\/Code>/i);
    return { isErr: true, code: m ? m[1].trim() : 'CloudError' };
  }
  if (/^<!doctype\s+html/i.test(head) || /^<html[\s>]/i.test(head)) {
    return { isErr: true, code: 'HtmlErrorPage' };
  }
  return { isErr: false };
}

export async function getFileText(fileId: string): Promise<string> {
  // 文本小文件（tvshow.nfo / .srt）直接向官方下载接口取一次直链并用 followRedirects 读取正文，
  // 避免 resolveRedirect 的 Range: bytes=0-0 消耗一次性下载票据或遇到 OBS 503 时白白阻塞 24 秒。
  const fetchOnce = async (): Promise<{ status: number; body: string }> => {
    const d = await apiGet(`/api/open/file/getFileDownloadUrl.action?fileId=${encodeURIComponent(fileId)}`);
    const resCode = String(d?.res_code ?? d?.errorCode ?? '');
    if (resCode === 'FileNotFound' || resCode === 'FileNotExist' || /不存在|已删除/.test(String(d?.res_message || ''))) {
      throw new Error('HTTP 404：云端文件已变动或被移除');
    }
    const raw = String(d?.fileDownloadUrl || '').replace(/&amp;/g, '&');
    if (!raw) throw new Error(d?.res_message || '获取文件地址失败');
    const r = await Cloud189.request({ url: raw, followRedirects: true, timeout: 15000 });
    return { status: r.status, body: r.body || '' };
  };

  let lastStatus = 0;
  let lastErrCode = '';

  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => window.setTimeout(resolve, lastStatus === 429 ? 1200 : 550));
    }
    const r = await fetchOnce();
    lastStatus = r.status;

    if (r.status >= 200 && r.status < 300) {
      const check = isCloudErrorDocument(r.body);
      if (!check.isErr) {
        return r.body;
      }
      lastErrCode = check.code || 'CloudError';
      if (/ServiceUnavailable/i.test(lastErrCode)) {
        lastStatus = 503;
        continue;
      }
      if (/NoSuchKey|NotFound/i.test(lastErrCode)) {
        throw new Error('HTTP 404：云端文件已变动或被移除');
      }
      continue;
    }

    // 404 / 410 直接快速失败，避免无意义重试
    if (r.status === 404 || r.status === 410) {
      throw new Error(`HTTP ${r.status}：云端文件已变动或被移除`);
    }
    // 503 / 429 / 5xx 仅快速重试 1 次（直接重取下载链接，不走慢速 resolveRedirect）
    if (r.status === 503 || r.status === 429 || r.status >= 500) {
      continue;
    }
    break;
  }

  if (lastStatus === 503) {
    throw new Error('HTTP 503：云盘存储节点暂时维护不可用');
  }
  if (lastStatus === 429) {
    throw new Error('HTTP 429：云盘请求限流，请稍后重试');
  }
  if (lastErrCode) {
    throw new Error(`云盘返回异常内容（${lastErrCode}）`);
  }
  throw new Error(`读取文件失败（HTTP ${lastStatus || '网络异常'}）`);
}

// ---------------- 视频播放地址（带 20 分钟直链缓存、单飞合并、DNS 预连接与本机多线程并发代理） ----------------

interface ResolvedPlayEntry {
  directUrl: string;
  proxyUrl?: string;
  totalSize: number;
  kbps?: number;
  at: number;
}

const PLAY_URL_TTL = 20 * 60 * 1000;
const playUrlCache = new Map<string, ResolvedPlayEntry>();
const playUrlInFlight = new Map<string, Promise<ResolvedPlayEntry>>();
const preconnectedOrigins = new Set<string>();

function parseTotalSizeFromContentRange(cr?: string): number {
  if (!cr) return 0;
  const m = cr.match(/\/(\d+)\s*$/);
  return m ? Number(m[1]) || 0 : 0;
}

function preconnectOrigin(rawUrl: string): void {
  if (typeof document === 'undefined') return;
  try {
    const origin = new URL(rawUrl).origin;
    if (!origin.startsWith('http') || preconnectedOrigins.has(origin)) return;
    preconnectedOrigins.add(origin);
    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = origin;
    document.head.appendChild(link);
  } catch {
    // ignore
  }
}

async function resolvePlayEntry(fileId: string, forceRefresh = false): Promise<ResolvedPlayEntry> {
  if (!forceRefresh) {
    const hit = playUrlCache.get(fileId);
    if (hit && Date.now() - hit.at < PLAY_URL_TTL) {
      return hit;
    }
    const inflight = playUrlInFlight.get(fileId);
    if (inflight) return inflight;
  } else {
    playUrlCache.delete(fileId);
  }

  const task = (async (): Promise<ResolvedPlayEntry> => {
    const d = await apiGet(`/api/portal/getNewVlcVideoPlayUrl.action?fileId=${encodeURIComponent(fileId)}&type=2`);
    const raw = String(d?.normal?.url || '').replace(/&amp;/g, '&');
    if (!raw) throw new Error(d?.res_message || d?.normal?.message || '获取播放地址失败');
    const r = await Cloud189.resolveRedirect({ url: raw });
    preconnectOrigin(r.url);
    const totalSize = parseTotalSizeFromContentRange(r.contentRange);
    const entry: ResolvedPlayEntry = {
      directUrl: r.url,
      totalSize,
      kbps: d?.normal?.videoKbps,
      at: Date.now(),
    };
    playUrlCache.set(fileId, entry);
    return entry;
  })();

  playUrlInFlight.set(fileId, task);
  try {
    return await task;
  } finally {
    if (playUrlInFlight.get(fileId) === task) {
      playUrlInFlight.delete(fileId);
    }
  }
}

export const STREAM_CHUNK_SIZE = 512 * 1024;

export interface PrefetchStreamOptions {
  fileName?: string;
  warmupBytes?: boolean;
  /** 落盘预热的片头分片数（每片 512 KB，16 片 = 8 MB ≈ 15～20 秒） */
  warmupHeadChunks?: number;
  /** 续播点估算字节偏移（兼容旧版，新版优先配合 warmupResumeRatio + moovEndByte 精准定位） */
  warmupOffsetBytes?: number;
  /** 续播时间比例 (position - 5) / duration，由原生端按 moovEnd + (size - moovEnd) * ratio 精确换算字节 */
  warmupResumeRatio?: number;
  /** 续播位置起落盘预热的分片数 */
  warmupResumeChunks?: number;
  /** 是否走低优先级后台通道（当前有播放时自动礼让） */
  backgroundPriority?: boolean;
  /** 先纯本地查磁盘缓存（0 网络请求），全命中则直接跳过 */
  skipIfDiskCached?: boolean;
}

function buildTargetChunkIndices(opts: PrefetchStreamOptions): number[] {
  const set = new Set<number>();
  const addRange = (start: number, count: number) => {
    const safe = Math.max(0, Math.min(32, Math.floor(count)));
    for (let i = 0; i < safe; i++) {
      if (start + i >= 0) set.add(start + i);
    }
  };
  if (opts.warmupHeadChunks && opts.warmupHeadChunks > 0) {
    addRange(0, opts.warmupHeadChunks);
  } else if (opts.warmupBytes) {
    addRange(0, 2);
  }
  if (opts.warmupOffsetBytes && opts.warmupOffsetBytes > 0 && opts.warmupResumeChunks && opts.warmupResumeChunks > 0) {
    addRange(0, 4);
    const offChunk = Math.max(0, Math.floor(opts.warmupOffsetBytes / STREAM_CHUNK_SIZE));
    addRange(offChunk, opts.warmupResumeChunks);
  }
  return Array.from(set);
}

/**
 * 静默预热指定剧集的播放地址与本地磁盘热缓存：
 * - 支持纯本地磁盘命中快检（skipIfDiskCached=true），已落盘剧集 0 网络请求直接跳过
 * - 在首页「继续观看」「最近上新」、详情页主播放/焦点集、当前集播起来后的下一集调用
 * - 真正点播放时直接从本地硬盘 < 1ms 读取前 15～20 秒，实现真正零等待秒开
 */
export async function prefetchEpisodeStream(
  fileId: string,
  warmupOrOpts: boolean | PrefetchStreamOptions = false
): Promise<{ skippedDiskHit: boolean; warmed: boolean }> {
  if (!isNativeCloud() || !fileId) return { skippedDiskHit: false, warmed: false };
  const opts: PrefetchStreamOptions =
    typeof warmupOrOpts === 'boolean' ? { warmupBytes: warmupOrOpts } : warmupOrOpts;

  const targetChunks = buildTargetChunkIndices(opts);
  const needDiskWarm =
    Boolean(opts.warmupBytes) ||
    Boolean(opts.warmupHeadChunks && opts.warmupHeadChunks > 0) ||
    Boolean(opts.warmupResumeChunks && opts.warmupResumeChunks > 0 && (opts.warmupOffsetBytes || opts.warmupResumeRatio));

  if (opts.skipIfDiskCached && targetChunks.length > 0) {
    const chk = await Cloud189.hasStreamChunks?.({ key: fileId, chunks: targetChunks });
    if (chk?.allHit) {
      return { skippedDiskHit: true, warmed: false };
    }
  }

  try {
    const entry = await resolvePlayEntry(fileId, false);
    if (needDiskWarm) {
      const prepared = await Cloud189.prepareStream?.({
        key: fileId,
        url: entry.directUrl,
        fileName: opts.fileName,
        totalSize: entry.totalSize,
        warmup: Boolean(opts.warmupBytes || !opts.warmupHeadChunks),
        warmupHeadChunks: opts.warmupHeadChunks || 0,
        warmupOffsetBytes: opts.warmupOffsetBytes || 0,
        warmupResumeChunks: opts.warmupResumeChunks || 0,
        warmupResumeRatio: opts.warmupResumeRatio || 0,
        backgroundPriority: opts.backgroundPriority ?? true,
      });
      if (prepared?.proxyUrl) {
        entry.proxyUrl = prepared.proxyUrl;
        if (prepared.totalSize > 0) entry.totalSize = prepared.totalSize;
      }
    }
    return { skippedDiskHit: false, warmed: true };
  } catch {
    // 后台预取失败静默忽略，不影响正常交互
    return { skippedDiskHit: false, warmed: false };
  }
}

/**
 * 取网页版在线播放地址（原画），并自动挂载本机多线程并发 Range 加速代理（支持本地磁盘热缓存秒开与秒拖）。
 */
export async function getPlayableUrl(
  fileId: string,
  forceRefresh = false,
  opts?: { resumeOffsetBytes?: number; resumeRatio?: number; fileName?: string }
): Promise<{ url: string; directUrl: string; kbps?: number; contentType?: string }> {
  const entry = await resolvePlayEntry(fileId, forceRefresh);
  try {
    const resumeOff = opts?.resumeOffsetBytes && opts.resumeOffsetBytes > 0 ? Math.floor(opts.resumeOffsetBytes) : 0;
    const resumeRatio = opts?.resumeRatio && opts.resumeRatio > 0 ? opts.resumeRatio : 0;
    const prepared = await Cloud189.prepareStream?.({
      key: fileId,
      url: entry.directUrl,
      fileName: opts?.fileName,
      totalSize: entry.totalSize,
      warmup: true,
      warmupOffsetBytes: resumeOff,
      warmupResumeRatio: resumeRatio,
      warmupResumeChunks: resumeOff > 0 || resumeRatio > 0 ? 8 : 0,
      backgroundPriority: false,
    });
    if (prepared?.proxyUrl) {
      entry.proxyUrl = prepared.proxyUrl;
      if (prepared.totalSize > 0) entry.totalSize = prepared.totalSize;
      return {
        url: prepared.proxyUrl,
        directUrl: entry.directUrl,
        kbps: entry.kbps,
        contentType: prepared.contentType,
      };
    }
  } catch {
    // 降级直连 CDN
  }
  return { url: entry.directUrl, directUrl: entry.directUrl, kbps: entry.kbps };
}

/**
 * 获取天翼云盘视频的已签名 CDN 直链（供 DLNA 电视直连投屏使用）。
 */
export async function getDirectPlayableUrl(fileId: string, forceRefresh = false): Promise<string> {
  const entry = await resolvePlayEntry(fileId, forceRefresh);
  return entry.directUrl;
}

/**
 * 轻量解析直链与码率（不启动 6 线程预读代理），专供后台时长元数据探测使用，避免抢占带宽。
 */
export async function resolvePlayMetaLight(
  fileId: string
): Promise<{ url: string; kbps?: number }> {
  const entry = await resolvePlayEntry(fileId, false);
  return { url: entry.directUrl, kbps: entry.kbps };
}
