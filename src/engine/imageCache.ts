import { Capacitor } from '@capacitor/core';
import { Cloud189, getFileUrl, isNativeCloud } from './cloud189';

/**
 * 双层本地封面缓存（内存热缓存 + Android 原生磁盘永久缓存）：
 * - 解决天翼云盘每次退出重进签发新 CDN URL 导致 WebView 缓存失效、所有封面重复下载的问题
 * - 首次加载封面时自动下载并落盘到 App 私有缓存目录（cinema_covers/），按 fileId 永久索引
 * - 下次重启 App 直接 < 1ms 读取本地文件（Capacitor.convertFileSrc），零网络请求秒开封面
 */

const memSrcCache = new Map<string, string>();
const inFlightCache = new Map<string, Promise<string | undefined>>();
let nativeDiskCacheSupported = true;

function simpleHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function makeCoverCacheKey(fileId?: string, directUrl?: string): string | null {
  if (fileId && fileId.trim()) return `f_${fileId.trim()}`;
  if (directUrl && directUrl.trim()) {
    // 去掉易变签名参数以复用静态 URL 缓存；如果是动态链接则做完整 hash
    const clean = directUrl.trim();
    return `u_${simpleHash(clean)}`;
  }
  return null;
}

export function getMemoryCachedCover(fileId?: string, directUrl?: string): string | undefined {
  const key = makeCoverCacheKey(fileId, directUrl);
  return key ? memSrcCache.get(key) : undefined;
}

export function invalidateMemoryCover(fileId?: string, directUrl?: string): void {
  const key = makeCoverCacheKey(fileId, directUrl);
  if (key) memSrcCache.delete(key);
}

function toLocalCoverSrc(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return Capacitor.convertFileSrc(path);
}

export async function resolveCachedCover(
  fileId?: string,
  directUrl?: string,
  fallbackUrl?: string
): Promise<string | undefined> {
  const key = makeCoverCacheKey(fileId, directUrl);
  if (key) {
    const mem = memSrcCache.get(key);
    if (mem) return mem;
    const pending = inFlightCache.get(key);
    if (pending) return pending;
  }

  const job = (async (): Promise<string | undefined> => {
    const useNative = isNativeCloud() && nativeDiskCacheSupported;

    // 1. 优先命中本地磁盘缓存（零网络请求、退出重启依然秒出）
    if (useNative && key) {
      try {
        const hit = await Cloud189.getCachedImagePath({ key });
        if (hit?.hit && hit.path) {
          const localSrc = toLocalCoverSrc(hit.path);
          memSrcCache.set(key, localSrc);
          return localSrc;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('not implemented') || msg.includes('UNIMPLEMENTED')) {
          nativeDiskCacheSupported = false;
        }
      }
    }

    // 2. 缓存未命中 -> 解析远端图片地址
    let remoteUrl: string | undefined;
    let usedFallback = false;
    if (fileId && isNativeCloud()) {
      try {
        remoteUrl = await getFileUrl(fileId);
      } catch {
        // 原图获取失败（如会话刚过期/IP变动），仅临时展示兜底图，绝不可把兜底图写进 fileId 的磁盘缓存（防止缓存投毒）
        usedFallback = true;
        remoteUrl = directUrl || fallbackUrl;
      }
    } else {
      remoteUrl = directUrl || fallbackUrl;
    }

    if (!remoteUrl) return undefined;
    if (usedFallback) return remoteUrl;

    // 3. 原生环境下将真实原图下载落盘到 App 私有缓存，并返回本地文件路径
    if (isNativeCloud() && nativeDiskCacheSupported && key && /^https?:\/\//i.test(remoteUrl)) {
      try {
        const saved = await Cloud189.cacheImage({ key, url: remoteUrl });
        if (saved?.path) {
          const localSrc = toLocalCoverSrc(saved.path);
          memSrcCache.set(key, localSrc);
          return localSrc;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('not implemented') || msg.includes('UNIMPLEMENTED')) {
          nativeDiskCacheSupported = false;
        }
      }
    }

    if (key) memSrcCache.set(key, remoteUrl);
    return remoteUrl;
  })();

  if (key) {
    inFlightCache.set(key, job);
    try {
      return await job;
    } finally {
      inFlightCache.delete(key);
    }
  }
  return job;
}

export async function clearAllCoverCache(): Promise<void> {
  memSrcCache.clear();
  if (isNativeCloud() && nativeDiskCacheSupported) {
    try {
      await Cloud189.clearImageCache();
    } catch {
      // ignore
    }
  }
}
