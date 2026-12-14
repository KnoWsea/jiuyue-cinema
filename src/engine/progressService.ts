import type { PlaybackProgress } from '../types';

const PROGRESS_KEY = 'jyc_progress_v1';
const SYNC_CFG_KEY = 'jyc_sync_cfg_v1';
const SYNC_FILE_PATH = 'cinema-progress.json';

function progressKeyForUser(usernameKey?: string | null): string {
  return usernameKey ? `jyc_progress_u_${usernameKey}` : PROGRESS_KEY;
}

export interface ProgressSyncConfig {
  repo: string; // e.g. KnoWsea/wenzhi-memo-sync
  token: string;
}

export function loadLocalProgress(usernameKey?: string | null): Record<string, PlaybackProgress> {
  try {
    const raw = localStorage.getItem(progressKeyForUser(usernameKey));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveLocalProgress(map: Record<string, PlaybackProgress>, usernameKey?: string | null): void {
  try {
    localStorage.setItem(progressKeyForUser(usernameKey), JSON.stringify(map));
  } catch {
    // ignore quota error
  }
}

export function loadSyncConfig(): ProgressSyncConfig | null {
  try {
    const raw = localStorage.getItem(SYNC_CFG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ProgressSyncConfig;
    return parsed?.repo && parsed?.token ? parsed : null;
  } catch {
    return null;
  }
}

export function saveSyncConfigLocal(cfg: ProgressSyncConfig | null): void {
  try {
    if (!cfg) localStorage.removeItem(SYNC_CFG_KEY);
    else localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(cfg));
  } catch {
    // ignore
  }
}

export function mergeProgressMaps(
  local: Record<string, PlaybackProgress>,
  remote: Record<string, PlaybackProgress>
): Record<string, PlaybackProgress> {
  const merged: Record<string, PlaybackProgress> = { ...local };
  for (const [k, rv] of Object.entries(remote)) {
    const lv = merged[k];
    if (!lv || (rv.updatedAt || 0) > (lv.updatedAt || 0)) {
      merged[k] = rv;
    }
  }
  return merged;
}

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin);
}

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

let cachedSha: string | null = null;

export async function pullRemoteProgress(cfg: ProgressSyncConfig): Promise<Record<string, PlaybackProgress> | null> {
  const url = `https://api.github.com/repos/${cfg.repo}/contents/${SYNC_FILE_PATH}?t=${Date.now()}`;
  const resp = await fetch(url, {
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: 'application/vnd.github+json',
    },
    cache: 'no-store',
  });
  if (resp.status === 404) {
    cachedSha = null;
    return {};
  }
  if (resp.status === 401) throw new Error('同步 Token 无效或已过期');
  if (!resp.ok) throw new Error(`拉取进度失败（HTTP ${resp.status}）`);
  const data = (await resp.json()) as { sha?: string; content?: string };
  cachedSha = data.sha || null;
  if (!data.content) return {};
  try {
    const parsed = JSON.parse(decodeBase64Utf8(data.content));
    return parsed?.progress && typeof parsed.progress === 'object' ? parsed.progress : {};
  } catch {
    return {};
  }
}

export async function pushRemoteProgress(
  cfg: ProgressSyncConfig,
  map: Record<string, PlaybackProgress>
): Promise<void> {
  const url = `https://api.github.com/repos/${cfg.repo}/contents/${SYNC_FILE_PATH}`;
  const attempt = async (sha: string | null) => {
    const body: Record<string, unknown> = {
      message: `sync cinema progress ${new Date().toISOString()}`,
      content: encodeBase64Utf8(JSON.stringify({ updatedAt: Date.now(), progress: map }, null, 2)),
    };
    if (sha) body.sha = sha;
    return fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  };

  let resp = await attempt(cachedSha);
  if (resp.status === 409 || resp.status === 422) {
    await pullRemoteProgress(cfg).catch(() => {});
    resp = await attempt(cachedSha);
  }
  if (!resp.ok) throw new Error(`保存云端进度失败（HTTP ${resp.status}）`);
  const res = (await resp.json()) as { content?: { sha?: string } };
  if (res?.content?.sha) cachedSha = res.content.sha;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

/** 固定 3 段时分秒格式（如 00:00:00 / 2:25:00），用于视频封面下方「已播/总时长」展示 */
export function formatHms(seconds: number, padHour = true): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00:00';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${padHour ? pad(h) : h}:${pad(m)}:${pad(sec)}`;
}

export function formatProgressDurationPair(playedSeconds: number, totalSeconds: number): string {
  const playedStr = formatHms(playedSeconds, true);
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return `${playedStr}/--:--:--`;
  }
  const totalStr = formatHms(totalSeconds, totalSeconds < 3600);
  return `${playedStr}/${totalStr}`;
}
