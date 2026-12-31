import { isNativeCloud, resolvePlayMetaLight } from './cloud189';

const DURATION_CACHE_KEY = 'jyc_ep_durations_v1';

const durationMap = new Map<string, number>();
const inFlight = new Map<string, Promise<number>>();
const failedAt = new Map<string, number>();
const listeners = new Set<() => void>();

let activeProbes = 0;
const MAX_CONCURRENT_PROBES = 3;
const queue: Array<() => void> = [];

try {
  const raw = localStorage.getItem(DURATION_CACHE_KEY);
  if (raw) {
    const parsed = JSON.parse(raw) as Record<string, number>;
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        durationMap.set(k, Math.round(v));
      }
    }
  }
} catch {
  // ignore corrupted localStorage
}

let persistTimer: number | null = null;
function schedulePersist(): void {
  if (persistTimer !== null) return;
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    try {
      const obj: Record<string, number> = {};
      for (const [k, v] of durationMap.entries()) {
        if (v > 0) obj[k] = v;
      }
      localStorage.setItem(DURATION_CACHE_KEY, JSON.stringify(obj));
    } catch {
      // ignore quota error
    }
  }, 400);
}

function notify(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore
    }
  });
}

export function subscribeDurationCache(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getCachedEpisodeDuration(fileId: string): number {
  return durationMap.get(fileId) || 0;
}

export function clearFailedDurationProbes(): void {
  failedAt.clear();
}

export function saveEpisodeDuration(fileId: string, seconds: number): void {
  if (!fileId || !Number.isFinite(seconds) || seconds <= 0) return;
  const rounded = Math.round(seconds);
  if (durationMap.get(fileId) === rounded) return;
  durationMap.set(fileId, rounded);
  schedulePersist();
  notify();
}

export function saveEpisodeDurationsBatch(entries: Array<[string, number]>): void {
  let changed = false;
  for (const [id, sec] of entries) {
    if (!id || !Number.isFinite(sec) || sec <= 0) continue;
    const rounded = Math.round(sec);
    if (durationMap.get(id) !== rounded) {
      durationMap.set(id, rounded);
      changed = true;
    }
  }
  if (changed) {
    schedulePersist();
    notify();
  }
}

function runWithLimit<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      activeProbes++;
      task()
        .then(resolve, reject)
        .finally(() => {
          activeProbes--;
          const next = queue.shift();
          if (next) next();
        });
    };
    if (activeProbes < MAX_CONCURRENT_PROBES) start();
    else queue.push(start);
  });
}

function readVideoDurationFromUrl(url: string, timeoutMs = 14000): Promise<number> {
  return new Promise<number>((resolve) => {
    if (typeof document === 'undefined') {
      resolve(0);
      return;
    }
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    let settled = false;

    const cleanup = (val: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      try {
        video.removeAttribute('src');
        video.load();
      } catch {
        // ignore
      }
      resolve(val);
    };

    const timer = window.setTimeout(() => cleanup(0), timeoutMs);
    video.onloadedmetadata = () => {
      const d = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : 0;
      cleanup(d);
    };
    video.onerror = () => cleanup(0);
    video.src = url;
  });
}

/**
 * 探测单个未知时长视频：
 * 1. 优先用 <video preload="metadata"> 仅拉取文件头读取精准到秒的时长；
 * 2. 若容器格式不被 WebView 原生解析（如部分 flv/avi/rmvb），按天翼云盘返回的 videoKbps 与文件大小推算兜底；
 * 3. 成功后永久写入 localStorage，后续重启直接秒出。
 */
export function probeEpisodeDuration(
  fileId: string,
  fileSize = 0,
  forceRetry = false
): Promise<number> {
  if (!fileId || !isNativeCloud()) return Promise.resolve(0);
  const hit = durationMap.get(fileId);
  if (hit && hit > 0) return Promise.resolve(hit);

  if (forceRetry) {
    failedAt.delete(fileId);
  } else {
    const lastFail = failedAt.get(fileId) || 0;
    if (Date.now() - lastFail < 5 * 60 * 1000) return Promise.resolve(0);
  }

  const pending = inFlight.get(fileId);
  if (pending) return pending;

  const p = runWithLimit(async () => {
    try {
      const { url, kbps } = await resolvePlayMetaLight(fileId);
      let dur = 0;
      if (url) {
        dur = await readVideoDurationFromUrl(url);
      }
      if (dur <= 0 && kbps && kbps > 50 && fileSize > 100_000) {
        const est = Math.round((fileSize * 8) / (kbps * 1000));
        if (est >= 30 && est <= 43200) dur = est;
      }
      if (dur > 0) {
        saveEpisodeDuration(fileId, dur);
        return dur;
      }
      failedAt.set(fileId, Date.now());
      return 0;
    } catch {
      failedAt.set(fileId, Date.now());
      return 0;
    }
  }).finally(() => {
    inFlight.delete(fileId);
  });

  inFlight.set(fileId, p);
  return p;
}

/**
 * 批量补全一批未知时长视频（无数量上限，3 路并发，实时回调进度），返回新补全的 { fileId -> duration }。
 */
export async function probeMissingDurationsBatch(
  targets: Array<{ fileId: string; size?: number }>,
  options?: {
    forceRetry?: boolean;
    onProgress?: (done: number, total: number, found: number) => void;
  }
): Promise<Record<string, number>> {
  const unique = new Map<string, number>();
  for (const t of targets) {
    if (!t.fileId) continue;
    if (getCachedEpisodeDuration(t.fileId) > 0) continue;
    if (!unique.has(t.fileId)) unique.set(t.fileId, t.size || 0);
  }
  const list = Array.from(unique.entries());
  const total = list.length;
  if (!total) return {};

  const forceRetry = Boolean(options?.forceRetry);
  const foundMap: Record<string, number> = {};
  let done = 0;
  let found = 0;
  options?.onProgress?.(0, total, 0);

  await Promise.all(
    list.map(async ([fileId, size]) => {
      const dur = await probeEpisodeDuration(fileId, size, forceRetry);
      done++;
      if (dur > 0) {
        found++;
        foundMap[fileId] = dur;
      }
      options?.onProgress?.(done, total, found);
    })
  );

  return foundMap;
}
