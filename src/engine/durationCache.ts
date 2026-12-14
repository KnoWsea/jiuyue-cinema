import { getPlayableUrl, isNativeCloud } from './cloud189';

const DURATION_CACHE_KEY = 'jyc_ep_durations_v1';

const durationMap = new Map<string, number>();
const inFlight = new Map<string, Promise<number>>();
const failedAt = new Map<string, number>();
const listeners = new Set<() => void>();

let activeProbes = 0;
const MAX_CONCURRENT_PROBES = 2;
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
  }, 500);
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

function readVideoDurationFromUrl(url: string, timeoutMs = 12000): Promise<number> {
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
 * 后台轻量探测单个未知时长视频（仅拉取 MP4 头部元数据，不下载正片），
 * 探测成功后自动写入 localStorage 永久缓存，供未来新上传视频自动展示精准时长。
 */
export function probeEpisodeDuration(fileId: string): Promise<number> {
  if (!fileId || !isNativeCloud()) return Promise.resolve(0);
  const hit = durationMap.get(fileId);
  if (hit && hit > 0) return Promise.resolve(hit);

  const lastFail = failedAt.get(fileId) || 0;
  if (Date.now() - lastFail < 5 * 60 * 1000) return Promise.resolve(0);

  const pending = inFlight.get(fileId);
  if (pending) return pending;

  const p = runWithLimit(async () => {
    try {
      const { url } = await getPlayableUrl(fileId);
      if (!url) return 0;
      const dur = await readVideoDurationFromUrl(url);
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
