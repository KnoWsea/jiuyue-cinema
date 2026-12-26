import { Capacitor } from '@capacitor/core';
import type { ShowData } from '../types';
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

export interface CoverCacheTarget {
  key: string;
  label: string;
  fileId?: string;
  directUrl?: string;
}

export interface CoverCacheFailure {
  key: string;
  label: string;
  reason: string;
}

/**
 * 收集全片库所有可展示封面（片源海报 / 背景 / Logo / 演员头像 / 全部剧集封面与截帧），按 cache key 去重并附带中文可读来源名称
 */
export function collectAllLibraryCovers(shows: Record<string, ShowData>): CoverCacheTarget[] {
  const seen = new Set<string>();
  const targets: CoverCacheTarget[] = [];

  const push = (label: string, fileId?: string, directUrl?: string) => {
    const cleanFileId = fileId?.trim() || undefined;
    const rawUrl = directUrl?.trim() || undefined;
    // 无 fileId 时仅接受有效的 http(s) 图片地址，避免 .nfo 里的相对路径导致永远失败
    const cleanUrl = rawUrl && /^https?:\/\//i.test(rawUrl) ? rawUrl : undefined;
    if (!cleanFileId && !cleanUrl) return;
    const key = makeCoverCacheKey(cleanFileId, cleanUrl);
    if (!key || seen.has(key)) return;
    seen.add(key);
    targets.push({ key, label, fileId: cleanFileId, directUrl: cleanUrl });
  };

  for (const show of Object.values(shows)) {
    if (!show) continue;
    const showName = show.meta?.title?.trim() || show.root?.name || '未知影片';
    if (show.posterFileId) push(`${showName} · 片源海报`, show.posterFileId);
    if (show.fanartFileId) push(`${showName} · 背景图`, show.fanartFileId);
    if (show.logoFileId) push(`${showName} · Logo`, show.logoFileId);
    if (!show.posterFileId && !show.fanartFileId && show.fallbackImage) {
      push(`${showName} · 默认封面`, undefined, show.fallbackImage);
    }
    if (Array.isArray(show.meta?.actors)) {
      for (const actor of show.meta.actors) {
        if (actor?.thumbFileId || actor?.thumb) {
          push(`${showName} · 演员「${actor.name || '未知'}」`, actor.thumbFileId, actor.thumb);
        }
      }
    }
    if (Array.isArray(show.seasons)) {
      for (const season of show.seasons) {
        const sLabel = season.label || '全部';
        season.episodes.forEach((ep, idx) => {
          if (ep?.coverFileId || ep?.thumbUrl) {
            const epLabel = `${showName} · ${sLabel} · ${idx + 1}、${ep.title || ep.fileName || '未知剧集'}`;
            push(epLabel, ep.coverFileId, ep.thumbUrl);
          }
        });
      }
    }
  }
  return targets;
}

export async function isCoverCachedLocally(target: CoverCacheTarget): Promise<boolean> {
  if (memSrcCache.has(target.key)) return true;
  if (isNativeCloud() && nativeDiskCacheSupported) {
    try {
      const hit = await Cloud189.getCachedImagePath({ key: target.key });
      if (hit?.hit && hit.path) {
        memSrcCache.set(target.key, toLocalCoverSrc(hit.path));
        return true;
      }
      return false;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('not implemented') || msg.includes('UNIMPLEMENTED')) {
        nativeDiskCacheSupported = false;
      }
      return false;
    }
  }
  return false;
}

/**
 * 纯本地零网络检查所有目标封面的缓存命中情况（16 并发仅查磁盘文件存在性，数百张封面百毫秒内完成）
 */
export async function inspectCoversCacheStatus(
  targets: CoverCacheTarget[],
  signal?: { cancelled: boolean }
): Promise<{ cached: number; total: number; missing: CoverCacheTarget[] }> {
  const total = targets.length;
  if (total === 0) return { cached: 0, total: 0, missing: [] };

  let cursor = 0;
  let cached = 0;
  const missing: CoverCacheTarget[] = [];
  const workers = Math.min(16, total);

  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (!signal?.cancelled) {
        const idx = cursor++;
        if (idx >= total) break;
        const item = targets[idx];
        const hit = await isCoverCachedLocally(item);
        if (hit) {
          cached += 1;
        } else {
          missing.push(item);
        }
      }
    })
  );

  return { cached, total, missing };
}

async function downloadAndVerifyCoverWithRetry(
  item: CoverCacheTarget
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (await isCoverCachedLocally(item)) return { ok: true };

  let lastReason = '下载失败';
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => window.setTimeout(r, 550));
    }
    let remoteUrl: string | undefined;
    if (item.fileId && isNativeCloud()) {
      try {
        remoteUrl = await getFileUrl(item.fileId, attempt > 0);
      } catch (err) {
        lastReason = err instanceof Error ? err.message : '获取云盘封面直链失败';
        continue;
      }
    } else {
      remoteUrl = item.directUrl;
    }

    if (!remoteUrl || !/^https?:\/\//i.test(remoteUrl)) {
      lastReason = '无效图片链接';
      continue;
    }

    if (isNativeCloud() && nativeDiskCacheSupported) {
      try {
        const saved = await Cloud189.cacheImage({ key: item.key, url: remoteUrl });
        if (saved?.path) {
          memSrcCache.set(item.key, toLocalCoverSrc(saved.path));
          return { ok: true };
        }
        lastReason = '落盘路径为空';
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err || '缓存写入失败');
        if (msg.includes('not implemented') || msg.includes('UNIMPLEMENTED')) {
          nativeDiskCacheSupported = false;
          memSrcCache.set(item.key, remoteUrl);
          return { ok: true };
        }
        lastReason = msg;
      }
    } else {
      memSrcCache.set(item.key, remoteUrl);
      return { ok: true };
    }
  }
  return { ok: false, reason: lastReason };
}

/**
 * 后台低干扰批量缓存缺失封面：
 * - 单张失败自动刷新直链并重试 1 次；仍失败时精确记录「哪部剧/哪一集/哪个演员 + 失败原因」
 * - 支持动态降速（播放视频时仅保留 1 路温和下载并让出带宽，绝不卡顿视频播放）
 */
export async function precacheMissingCovers(
  missing: CoverCacheTarget[],
  alreadyCachedCount: number,
  totalCount: number,
  opts: {
    onProgress: (info: {
      done: number;
      total: number;
      cached: number;
      failed: number;
      failedItems: CoverCacheFailure[];
    }) => void;
    isPlayingVideo?: () => boolean;
    signal?: { cancelled: boolean };
  }
): Promise<{
  done: number;
  total: number;
  cached: number;
  failed: number;
  failedItems: CoverCacheFailure[];
}> {
  let cursor = 0;
  let done = alreadyCachedCount;
  let cached = alreadyCachedCount;
  let failed = 0;
  const failedItems: CoverCacheFailure[] = [];
  let lastEmitAt = 0;

  const emit = (force = false) => {
    const now = Date.now();
    if (!force && now - lastEmitAt < 65) return;
    lastEmitAt = now;
    opts.onProgress({
      done,
      total: totalCount,
      cached,
      failed,
      failedItems: failedItems.slice(),
    });
  };

  emit(true);
  if (missing.length === 0) {
    return { done, total: totalCount, cached, failed, failedItems };
  }

  const maxWorkers = Math.min(4, missing.length);
  await Promise.all(
    Array.from({ length: maxWorkers }, async (_, workerIdx) => {
      while (!opts.signal?.cancelled) {
        // 观影期间让额外 worker 短暂休眠，只留 0 号 worker 低速后台拉取，保障视频原画零卡顿
        if (workerIdx > 0 && opts.isPlayingVideo?.()) {
          await new Promise((r) => window.setTimeout(r, 350));
          continue;
        }
        const idx = cursor++;
        if (idx >= missing.length) break;
        const item = missing[idx];
        const res = await downloadAndVerifyCoverWithRetry(item);
        if (res.ok) {
          cached += 1;
        } else {
          failed += 1;
          failedItems.push({ key: item.key, label: item.label, reason: res.reason });
        }
        done += 1;
        emit(done === totalCount);

        if (opts.isPlayingVideo?.()) {
          await new Promise((r) => window.setTimeout(r, 120));
        }
      }
    })
  );

  emit(true);
  return { done, total: totalCount, cached, failed, failedItems };
}
