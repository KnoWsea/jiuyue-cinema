import { Cloud189, isNativeCloud } from './cloud189';
import type { TvChannelId } from '../types';

export interface RemoteTargetConfig {
  host: string;
  port: number;
  pairCode: string;
  deviceName?: string;
}

export interface RemoteDiscoveredDevice {
  host: string;
  port: number;
  device: string;
  isTv: boolean;
}

export interface RemotePlayerState {
  route: string;
  playing: boolean;
  title?: string;
  showTitle?: string;
  seasonLabel?: string;
  position: number;
  duration: number;
  speed: number;
  rootId?: string;
  seasonKey?: string;
  fileId?: string;
  tvChannelId?: TvChannelId;
  tvChannelName?: string;
  updatedAt: number;
}

export type RemoteCommandPayload =
  | { action: 'toggle_play' }
  | { action: 'play' }
  | { action: 'pause' }
  | { action: 'seek'; position: number }
  | { action: 'seek_by'; delta: number }
  | { action: 'cycle_speed' }
  | { action: 'channel_step'; step: 1 | -1 }
  | { action: 'channel_next_ep' }
  | { action: 'open_tv'; channelId: TvChannelId }
  | { action: 'play_episode'; rootId: string; seasonKey: string; fileId: string; startAt?: number }
  | { action: 'send_danmaku'; text: string; author?: string }
  | { action: 'go_home' }
  | { action: 'go_back' };

const REMOTE_TARGET_LS_KEY = 'jyc_remote_target_v1';

export function loadSavedRemoteTarget(): RemoteTargetConfig | null {
  try {
    const raw = localStorage.getItem(REMOTE_TARGET_LS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<RemoteTargetConfig>;
    if (!p.host || !p.port || !p.pairCode) return null;
    return {
      host: String(p.host).trim(),
      port: Number(p.port) || 19847,
      pairCode: String(p.pairCode).trim(),
      deviceName: p.deviceName,
    };
  } catch {
    return null;
  }
}

export function saveRemoteTarget(cfg: RemoteTargetConfig | null): void {
  try {
    if (!cfg) localStorage.removeItem(REMOTE_TARGET_LS_KEY);
    else localStorage.setItem(REMOTE_TARGET_LS_KEY, JSON.stringify(cfg));
  } catch {
    // ignore
  }
}

/**
 * 解析配对口令：支持 `SIBAO-RC|192.168.1.10:19847|4829|投影仪` 或 `192.168.1.10:19847#4829`
 */
export function parseRemotePairText(raw: string): RemoteTargetConfig | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (s.startsWith('SIBAO-RC|')) {
    const parts = s.split('|');
    const hp = (parts[1] || '').split(':');
    const host = (hp[0] || '').trim();
    const port = Number(hp[1]) || 19847;
    const pairCode = (parts[2] || '').trim();
    const deviceName = (parts[3] || '').trim() || undefined;
    if (host && pairCode) return { host, port, pairCode, deviceName };
  }
  const m = s.match(/(\d+\.\d+\.\d+\.\d+)(?::(\d+))?\s*[#/\s]\s*(\d{4})/);
  if (m) {
    return { host: m[1], port: Number(m[2]) || 19847, pairCode: m[3] };
  }
  return null;
}

export function formatRemotePairText(info: {
  lanIp: string;
  port: number;
  pairCode: string;
  deviceName?: string;
}): string {
  return `SIBAO-RC|${info.lanIp}:${info.port}|${info.pairCode}|${info.deviceName || '四宝投影仪'}`;
}

async function lanRequest(
  url: string,
  method: 'GET' | 'POST' = 'GET',
  body?: string,
  timeout = 4500
): Promise<{ status: number; body: string }> {
  if (isNativeCloud()) {
    const r = await Cloud189.request({
      url,
      method,
      body,
      headers: body ? { 'Content-Type': 'application/json; charset=utf-8' } : undefined,
      followRedirects: false,
      timeout,
    });
    return { status: r.status, body: r.body || '' };
  }
  const ctrl = new AbortController();
  const t = window.setTimeout(() => ctrl.abort(), timeout);
  try {
    const resp = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body,
      signal: ctrl.signal,
    });
    const text = await resp.text();
    return { status: resp.status, body: text };
  } finally {
    window.clearTimeout(t);
  }
}

export async function fetchRemoteState(cfg: RemoteTargetConfig): Promise<RemotePlayerState> {
  const url = `http://${cfg.host}:${cfg.port}/remote/state?code=${encodeURIComponent(cfg.pairCode)}&t=${Date.now()}`;
  const res = await lanRequest(url, 'GET', undefined, 3500);
  if (res.status === 403) {
    throw new Error('配对码不正确，请核对投影仪屏幕上的 4 位数字');
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`连接失败（HTTP ${res.status}）`);
  }
  try {
    const parsed = JSON.parse(res.body || '{}') as Partial<RemotePlayerState>;
    return {
      route: parsed.route || 'home',
      playing: Boolean(parsed.playing),
      title: parsed.title,
      showTitle: parsed.showTitle,
      seasonLabel: parsed.seasonLabel,
      position: Number(parsed.position) || 0,
      duration: Number(parsed.duration) || 0,
      speed: Number(parsed.speed) || 1,
      rootId: parsed.rootId,
      seasonKey: parsed.seasonKey,
      fileId: parsed.fileId,
      tvChannelId: parsed.tvChannelId,
      tvChannelName: parsed.tvChannelName,
      updatedAt: Number(parsed.updatedAt) || Date.now(),
    };
  } catch {
    return { route: 'home', playing: false, position: 0, duration: 0, speed: 1, updatedAt: Date.now() };
  }
}

export async function sendRemoteCommand(
  cfg: RemoteTargetConfig,
  cmd: RemoteCommandPayload
): Promise<boolean> {
  const url = `http://${cfg.host}:${cfg.port}/remote/cmd?code=${encodeURIComponent(cfg.pairCode)}`;
  const res = await lanRequest(url, 'POST', JSON.stringify(cmd), 4500);
  if (res.status === 403) {
    throw new Error('配对码不正确，请重新核对');
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`指令发送失败（HTTP ${res.status}）`);
  }
  return true;
}

export async function discoverLanProjectors(): Promise<{
  lanIp: string;
  devices: RemoteDiscoveredDevice[];
}> {
  if (isNativeCloud() && typeof Cloud189.scanLanRemotes === 'function') {
    const r = await Cloud189.scanLanRemotes({ port: 19847 });
    return {
      lanIp: r?.lanIp || '',
      devices: Array.isArray(r?.devices) ? r.devices : [],
    };
  }
  return { lanIp: '', devices: [] };
}
