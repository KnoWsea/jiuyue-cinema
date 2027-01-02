import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { Cloud189, isDesktopCloud } from './cloud189';

export interface NativeAudioTrack {
  groupIndex: number;
  trackIndex: number;
  id?: string;
  language?: string;
  label?: string;
  codec?: string;
  channels?: number;
  sampleRate?: number;
  selected: boolean;
}

export interface NativeSubtitleTrack {
  groupIndex: number;
  trackIndex: number;
  id?: string;
  language?: string;
  label?: string;
  codec?: string;
  isText?: boolean;
  selected: boolean;
}

export interface NativePlayerEventPayload {
  type:
    | 'loadedmetadata'
    | 'timeupdate'
    | 'playing'
    | 'pause'
    | 'waiting'
    | 'canplay'
    | 'ended'
    | 'error'
    | 'tracks'
    | 'cue'
    | 'videosize'
    | 'renderedFirstFrame';
  currentTime?: number;
  duration?: number;
  bufferedEnd?: number;
  videoWidth?: number;
  videoHeight?: number;
  audioTracks?: NativeAudioTrack[];
  subtitleTracks?: NativeSubtitleTrack[];
  text?: string;
  message?: string;
  code?: string;
}

export interface NativePlayerState {
  currentTime: number;
  duration: number;
  paused: boolean;
  buffering: boolean;
  playbackRate: number;
  videoWidth: number;
  videoHeight: number;
}

export interface NativePlayerPluginInterface {
  isAvailable(): Promise<{
    available: boolean;
    engine: string;
    codecs?: string[];
  }>;
  load(options: {
    url: string;
    startPosition?: number;
    playbackRate?: number;
    volume?: number;
    muted?: boolean;
    preferEmbeddedSubtitles?: boolean;
  }): Promise<{ ok: boolean }>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(options: { position: number }): Promise<void>;
  setRate(options: { rate: number }): Promise<void>;
  setVolume(options: { volume: number }): Promise<void>;
  setMuted(options: { muted: boolean }): Promise<void>;
  selectAudioTrack(options: { groupIndex: number; trackIndex: number }): Promise<void>;
  selectSubtitleTrack(options: { groupIndex: number; trackIndex: number }): Promise<void>;
  stop(): Promise<void>;
  getState(): Promise<NativePlayerState>;
  addListener(
    eventName: 'nativePlayerEvent',
    listenerFunc: (data: NativePlayerEventPayload) => void
  ): Promise<PluginListenerHandle>;
}

export const NativePlayer = registerPlugin<NativePlayerPluginInterface>('NativePlayer');

export type EnhancedEngineKind = 'media3-ffmpeg' | 'win-ffmpeg-proxy' | 'none';

export interface NativePlaybackCaps {
  available: boolean;
  engine: EnhancedEngineKind;
  hasFfmpeg?: boolean;
  hasFfprobe?: boolean;
  hwEncoder?: string;
  proxyPort?: number;
  codecs: string[];
}

export interface WindowsProbedAudioTrack {
  index: number;
  streamIndex: number;
  codec: string;
  channels: number;
  lang: string;
  title: string;
}

export interface WindowsProbedSubtitleTrack {
  index: number;
  streamIndex: number;
  codec: string;
  lang: string;
  title: string;
  isText: boolean;
}

export interface WindowsProbeResult {
  duration: number;
  videoCodec: string;
  pixFmt: string;
  width: number;
  height: number;
  audioTracks: WindowsProbedAudioTrack[];
  subtitleTracks: WindowsProbedSubtitleTrack[];
}

export interface UnifiedAudioTrack {
  key: string;
  groupIndex: number;
  trackIndex: number;
  language: string;
  label: string;
  codec: string;
  channels: number;
  selected: boolean;
}

export interface UnifiedSubtitleTrack {
  key: string;
  groupIndex: number;
  trackIndex: number;
  language: string;
  label: string;
  codec: string;
  isText: boolean;
  selected: boolean;
}

let cachedCaps: NativePlaybackCaps | null = null;

export async function getNativePlaybackCaps(): Promise<NativePlaybackCaps> {
  if (cachedCaps) return cachedCaps;
  if (isDesktopCloud()) {
    try {
      const res = await Cloud189.getNativePlaybackCaps?.();
      if (res && res.available) {
        cachedCaps = {
          available: true,
          engine: 'win-ffmpeg-proxy',
          hasFfmpeg: Boolean(res.hasFfmpeg),
          hasFfprobe: Boolean(res.hasFfprobe),
          hwEncoder: res.hwEncoder,
          proxyPort: res.proxyPort,
          codecs: Array.isArray(res.codecs) ? res.codecs : ['ac3', 'eac3', 'dts', 'truehd', 'hevc', 'mkv'],
        };
        return cachedCaps;
      }
    } catch {
      // ignore
    }
    cachedCaps = { available: false, engine: 'none', hasFfmpeg: false, codecs: [] };
    return cachedCaps;
  }

  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('NativePlayer')) {
    try {
      const res = await NativePlayer.isAvailable();
      if (res && res.available) {
        cachedCaps = {
          available: true,
          engine: 'media3-ffmpeg',
          codecs: Array.isArray(res.codecs) ? res.codecs : ['ac3', 'eac3', 'dts', 'truehd', 'hevc', 'mkv'],
        };
        return cachedCaps;
      }
    } catch {
      // ignore
    }
  }

  cachedCaps = { available: false, engine: 'none', codecs: [] };
  return cachedCaps;
}

const ENHANCED_CONTAINER_EXT_RE = /\.(mkv|ts|m2ts|mts|avi|flv|f4v|rmvb|rm|wmv|mpg|mpeg|vob)$/i;
const ENHANCED_CODEC_HINT_RE =
  /(?:^|[^a-z0-9])(ac3|ac-3|eac3|e-ac-3|ddp|dd\+|dd5\.?1|dd2\.?0|dolby|atmos|dts|dts-?hd|truehd|hevc|h\.?265|x265|10bit|10-bit|hi10p)(?:[^a-z0-9]|$)/i;

/**
 * 自动判断是否应直接使用杜比/增强解码路径：
 * - 普通 H.264+AAC .mp4 返回 false，保持原生 HTML5 <video> 零回归；
 * - MKV/TS/AVI 等容器或文件名包含 Dolby/AC-3/E-AC-3/DTS/TrueHD/HEVC/10bit 线索时返回 true。
 */
export function shouldAutoUseEnhancedDecode(fileName: string): boolean {
  const name = (fileName || '').trim();
  if (!name) return false;
  if (ENHANCED_CONTAINER_EXT_RE.test(name)) return true;
  if (ENHANCED_CODEC_HINT_RE.test(name)) return true;
  return false;
}

let cachedHevcSupport: boolean | null = null;
export function canBrowserPlayHevc8Bit(): boolean {
  if (cachedHevcSupport !== null) return cachedHevcSupport;
  try {
    const v = document.createElement('video');
    const c1 = v.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"');
    const c2 = v.canPlayType('video/mp4; codecs="hev1.1.6.L93.B0"');
    cachedHevcSupport = Boolean(c1 === 'probably' || c2 === 'probably');
  } catch {
    cachedHevcSupport = false;
  }
  return cachedHevcSupport;
}

export function extractProxyBaseAndKey(proxyUrl: string): { baseUrl: string; key: string } | null {
  try {
    const u = new URL(proxyUrl);
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return null;
    const key = u.searchParams.get('key');
    if (!key) return null;
    return { baseUrl: `${u.protocol}//${u.host}`, key };
  } catch {
    return null;
  }
}

export function buildWindowsTranscodeUrl(
  baseUrl: string,
  key: string,
  opts: {
    start?: number;
    vmode?: 'auto' | 'copy' | 'h264';
    audioTrack?: number;
    session?: string;
    nonce?: number;
  } = {}
): string {
  const params = new URLSearchParams();
  params.set('key', key);
  if (typeof opts.start === 'number' && Number.isFinite(opts.start) && opts.start > 0.5) {
    params.set('start', opts.start.toFixed(2));
  }
  params.set('vmode', opts.vmode || 'auto');
  params.set('audioTrack', String(Math.max(0, Math.floor(opts.audioTrack || 0))));
  if (opts.session) params.set('session', opts.session);
  params.set('t', String(opts.nonce ?? Date.now()));
  return `${baseUrl}/transcode?${params.toString()}`;
}

export async function probeWindowsStream(baseUrl: string, key: string): Promise<WindowsProbeResult | null> {
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 14000);
    const resp = await fetch(`${baseUrl}/probe?key=${encodeURIComponent(key)}`, {
      cache: 'no-store',
      signal: ctrl.signal,
    });
    window.clearTimeout(timer);
    if (!resp.ok) return null;
    const data = (await resp.json()) as WindowsProbeResult;
    if (!data || typeof data !== 'object') return null;
    return {
      duration: Number(data.duration) || 0,
      videoCodec: String(data.videoCodec || ''),
      pixFmt: String(data.pixFmt || ''),
      width: Number(data.width) || 0,
      height: Number(data.height) || 0,
      audioTracks: Array.isArray(data.audioTracks) ? data.audioTracks : [],
      subtitleTracks: Array.isArray(data.subtitleTracks) ? data.subtitleTracks : [],
    };
  } catch {
    return null;
  }
}

export async function fetchWindowsEmbeddedSub(
  baseUrl: string,
  key: string,
  trackIndex = 0
): Promise<string> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 45000);
  try {
    const resp = await fetch(
      `${baseUrl}/embedded-sub?key=${encodeURIComponent(key)}&track=${Math.max(0, Math.floor(trackIndex))}`,
      { cache: 'no-store', signal: ctrl.signal }
    );
    if (!resp.ok) return '';
    return await resp.text();
  } catch {
    return '';
  } finally {
    window.clearTimeout(timer);
  }
}

const LANG_LABEL_MAP: Record<string, string> = {
  zh: '中文',
  zho: '中文',
  chi: '中文',
  chs: '简中',
  cht: '繁中',
  ja: '日语',
  jpn: '日语',
  en: '英语',
  eng: '英语',
  ko: '韩语',
  kor: '韩语',
  yue: '粤语',
  und: '',
};

export function formatLanguageLabel(lang?: string): string {
  const low = (lang || '').trim().toLowerCase();
  if (!low) return '';
  if (LANG_LABEL_MAP[low] !== undefined) return LANG_LABEL_MAP[low];
  const base = low.split(/[-_]/)[0];
  return LANG_LABEL_MAP[base] || low.toUpperCase();
}

export function formatCodecBadge(codec?: string, channels?: number): string {
  const c = (codec || '').toLowerCase();
  let name = '';
  if (c.includes('eac3') || c.includes('ec-3')) name = 'Dolby DD+';
  else if (c.includes('ac3') || c.includes('ac-3')) name = 'Dolby AC-3';
  else if (c.includes('truehd') || c.includes('mlp')) name = 'TrueHD';
  else if (c.includes('dts')) name = 'DTS';
  else if (c.includes('aac') || c.includes('mp4a')) name = 'AAC';
  else if (c.includes('flac')) name = 'FLAC';
  else if (c.includes('opus')) name = 'Opus';
  else if (c) name = c.replace(/^audio\//, '').toUpperCase();

  const chStr =
    channels && channels >= 8
      ? '7.1'
      : channels && channels >= 6
        ? '5.1'
        : channels === 2
          ? '2.0'
          : channels === 1
            ? '1.0'
            : '';
  return [name, chStr].filter(Boolean).join(' ');
}

export function formatTrackDisplayName(
  track: { label?: string; language?: string; codec?: string; channels?: number },
  idx: number,
  prefix = '音轨'
): string {
  const lang = formatLanguageLabel(track.language);
  const badge = formatCodecBadge(track.codec, track.channels);
  const rawLabel = (track.label || '').trim();
  const parts: string[] = [];
  if (rawLabel && rawLabel.toLowerCase() !== 'und') parts.push(rawLabel);
  else if (lang) parts.push(lang);
  else parts.push(`${prefix}${idx + 1}`);
  if (badge && !parts.join(' ').toLowerCase().includes(badge.toLowerCase())) {
    parts.push(badge);
  }
  return parts.join(' · ');
}
