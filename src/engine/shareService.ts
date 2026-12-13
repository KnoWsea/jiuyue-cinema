import type { LibraryRoot } from '../types';

const INVITE_PREFIX = 'JYC1:';
export const CINEMA_DOWNLOAD_URL = 'https://knowsea.github.io/jiuyue-cinema/';
export const CINEMA_APP_URL = 'https://knowsea.github.io/jiuyue-cinema/app/';

export interface CinemaInvitePayload {
  roots?: LibraryRoot[];
  syncRepo?: string;
  syncToken?: string;
}

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64: string): string {
  const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/**
 * 生成 App 分享/安装链接（手机 + 投影仪 APK 通用），
 * 附带已配置的片库根目录（不含任何云盘密码或 Cookie），家人/投影仪安装后免手选目录。
 */
export function buildCinemaShareLink(payload?: CinemaInvitePayload): string {
  const clean: CinemaInvitePayload = {};
  if (payload?.roots?.length) clean.roots = payload.roots;
  if (payload?.syncToken) {
    clean.syncToken = payload.syncToken;
    if (payload.syncRepo) clean.syncRepo = payload.syncRepo;
  }
  if (Object.keys(clean).length > 0) {
    const code = INVITE_PREFIX + toBase64Url(JSON.stringify(clean));
    return `${CINEMA_DOWNLOAD_URL}#setup=${encodeURIComponent(code)}`;
  }
  return CINEMA_DOWNLOAD_URL;
}

export function decodeCinemaInviteCode(raw: string): CinemaInvitePayload | null {
  let trimmed = raw.trim();
  const setupMatch = trimmed.match(/setup=([^&#\s]+)/);
  if (setupMatch) {
    try {
      trimmed = decodeURIComponent(setupMatch[1]);
    } catch {
      trimmed = setupMatch[1];
    }
  }
  const idx = trimmed.indexOf(INVITE_PREFIX);
  if (idx < 0) return null;
  const code = trimmed.slice(idx + INVITE_PREFIX.length).split(/[\s&#]/)[0];
  try {
    const parsed = JSON.parse(fromBase64Url(code)) as CinemaInvitePayload;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function extractCinemaInviteFromLocation(): CinemaInvitePayload | null {
  if (typeof window === 'undefined') return null;
  const combined = `${window.location.hash || ''}&${window.location.search || ''}`;
  if (!combined.includes('setup=') && !combined.includes(INVITE_PREFIX)) return null;
  return decodeCinemaInviteCode(combined);
}

export async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
