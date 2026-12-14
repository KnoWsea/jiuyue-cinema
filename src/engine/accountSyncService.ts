import type { CinemaAuthSession, CinemaSyncConfig, LibraryRoot, PlaybackProgress, PortableCookie } from '../types';
import { CINEMA_APP_VERSION, IS_TV_EDITION } from './otaService';
import { Capacitor } from '@capacitor/core';
import { isDesktopCloud } from './cloud189';

/**
 * 与「老丢丢背诵」共用同一个 GitHub 私有同步仓库（默认 KnoWsea/wenzhi-memo-sync）：
 * - 密码哈希算法完全一致（ldd-v1 SHA-256 × 1500），支持直接用背诵已注册账号登录，免重复注册
 * - 影院数据独立存放在仓库的 cinema/<usernameKey>.json，绝不触碰/覆盖背诵的 users/<usernameKey>.json
 * - 同时兼容背诵的 LDD1:... 邀请链接、影院的 JYC1:... 分享链接与原始 GitHub Token
 */
export const DEFAULT_SYNC_REPO = 'KnoWsea/wenzhi-memo-sync';
const SYNC_BRANCH = 'main';
const LDD_INVITE_PREFIX = 'LDD1:';
const JYC_INVITE_PREFIX = 'JYC1:';

const SYNC_CFG_KEY = 'jyc_account_sync_cfg_v1';
const LEGACY_SYNC_CFG_KEY = 'jyc_sync_cfg_v1';
const AUTH_SESSION_KEY = 'jyc_account_session_v1';

export interface CloudCinemaUserFile {
  schemaVersion: 1;
  username: string;
  usernameKey: string;
  passwordSalt: string;
  passwordHash: string;
  createdAt: number;
  updatedAt: number;
  lastDevice: string;
  roots?: LibraryRoot[];
  progress: Record<string, PlaybackProgress>;
}

interface MemoCloudUserAuth {
  username?: string;
  usernameKey?: string;
  passwordSalt?: string;
  passwordHash?: string;
}

// ============================================================
// 纯 TypeScript 标准 SHA-256（与老丢丢背诵 100% 一致）
// ============================================================

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Raw(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[data.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function hmacSha256(key: Uint8Array, msg: Uint8Array): Uint8Array {
  const blockSize = 64;
  const k = key.length > blockSize ? sha256Raw(key) : key;
  const padded = new Uint8Array(blockSize);
  padded.set(k);
  const ipad = new Uint8Array(blockSize);
  const opad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    ipad[i] = padded[i] ^ 0x36;
    opad[i] = padded[i] ^ 0x5c;
  }
  const inner = sha256Raw(concatBytes(ipad, msg));
  return sha256Raw(concatBytes(opad, inner));
}

function sha256Hex(input: string): string {
  return bytesToHex(sha256Raw(new TextEncoder().encode(input)));
}

export function generateSalt(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function hashPassword(password: string, salt: string): string {
  let acc = sha256Hex(`ldd-v1:${salt}:${password}`);
  for (let i = 0; i < 1500; i++) {
    acc = sha256Hex(`${acc}:${salt}:${i}`);
  }
  return `v1:${acc}`;
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUtf8(b64: string): string {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function fromBase64Url(b64url: string): string {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return base64ToUtf8(padded + '='.repeat(padLen));
}

export function normalizeRepoName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  return cleaned || DEFAULT_SYNC_REPO;
}

/**
 * 兼容 5 种家庭同步激活输入：
 * 1) 老丢丢背诵下载/邀请链接：...#sync=LDD1:... 或 LDD1:...
 * 2) 九月影院分享链接：...#setup=JYC1:... 或 JYC1:...
 * 3) 原始 GitHub Token：github_pat_... / ghp_...（自动绑定 KnoWsea/wenzhi-memo-sync）
 * 4) owner/repo|token
 */
export function parseAccountSyncInput(raw: string, fallbackRepo = DEFAULT_SYNC_REPO): CinemaSyncConfig | null {
  let text = raw.trim();
  if (!text) return null;

  const hashMatch = text.match(/[?#&](?:sync|setup)=([A-Za-z0-9:%._-]+)/);
  if (hashMatch) {
    try {
      text = decodeURIComponent(hashMatch[1]);
    } catch {
      text = hashMatch[1];
    }
  } else {
    const lddMatch = text.match(/LDD1:[A-Za-z0-9_-]+/);
    const jycMatch = text.match(/JYC1:[A-Za-z0-9_-]+/);
    if (lddMatch) {
      text = lddMatch[0];
    } else if (jycMatch) {
      text = jycMatch[0];
    } else {
      const patMatch = text.match(/(?:github_pat_[A-Za-z0-9_]+|gh[pous]_[A-Za-z0-9_]+)/);
      if (patMatch && !text.includes('|')) {
        text = patMatch[0];
      }
    }
  }

  if (text.startsWith(LDD_INVITE_PREFIX)) {
    try {
      const parsed = JSON.parse(fromBase64Url(text.slice(LDD_INVITE_PREFIX.length))) as { r?: string; t?: string };
      if (parsed?.t && parsed.t.trim().length >= 10) {
        return {
          repo: normalizeRepoName(parsed.r || fallbackRepo),
          token: parsed.t.trim(),
          updatedAt: Date.now(),
        };
      }
    } catch {
      return null;
    }
    return null;
  }

  if (text.startsWith(JYC_INVITE_PREFIX)) {
    try {
      const parsed = JSON.parse(fromBase64Url(text.slice(JYC_INVITE_PREFIX.length))) as {
        syncRepo?: string;
        syncToken?: string;
      };
      if (parsed?.syncToken && parsed.syncToken.trim().length >= 10) {
        return {
          repo: normalizeRepoName(parsed.syncRepo || fallbackRepo),
          token: parsed.syncToken.trim(),
          updatedAt: Date.now(),
        };
      }
    } catch {
      return null;
    }
    return null;
  }

  if (text.includes('|')) {
    const [r, t] = text.split('|', 2);
    if (t && t.trim().length >= 10) {
      return {
        repo: normalizeRepoName(r || fallbackRepo),
        token: t.trim(),
        updatedAt: Date.now(),
      };
    }
    return null;
  }

  if (text.length >= 16 && !/\s/.test(text)) {
    return {
      repo: normalizeRepoName(fallbackRepo),
      token: text,
      updatedAt: Date.now(),
    };
  }

  return null;
}

export function validateUsername(
  raw: string
): { ok: true; username: string; usernameKey: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed.length < 2 || trimmed.length > 20) {
    return { ok: false, error: '用户名长度需为 2~20 个字符' };
  }
  if (!/^[\u4e00-\u9fa5A-Za-z0-9_-]+$/.test(trimmed)) {
    return { ok: false, error: '用户名仅支持中文、字母、数字、下划线或短横线' };
  }
  return { ok: true, username: trimmed, usernameKey: trimmed.toLowerCase() };
}

function getDeviceLabel(): string {
  if (isDesktopCloud()) return `Windows Desktop v${CINEMA_APP_VERSION}`;
  const p = Capacitor.getPlatform();
  if (p === 'android') return IS_TV_EDITION ? `Android TV v${CINEMA_APP_VERSION}` : `Android Phone v${CINEMA_APP_VERSION}`;
  if (p === 'ios') return `iOS v${CINEMA_APP_VERSION}`;
  return `Web v${CINEMA_APP_VERSION}`;
}

// ============================================================
// 本地持久化读写
// ============================================================

export function loadAccountSyncConfig(): CinemaSyncConfig | null {
  try {
    const raw = localStorage.getItem(SYNC_CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as CinemaSyncConfig;
      if (parsed?.repo && parsed?.token) return parsed;
    }
    // 兼容旧版 jyc_sync_cfg_v1
    const legacy = localStorage.getItem(LEGACY_SYNC_CFG_KEY);
    if (legacy) {
      const parsed = JSON.parse(legacy) as { repo?: string; token?: string };
      if (parsed?.repo && parsed?.token) {
        const migrated: CinemaSyncConfig = {
          repo: normalizeRepoName(parsed.repo),
          token: parsed.token,
          updatedAt: Date.now(),
        };
        saveAccountSyncConfig(migrated);
        return migrated;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export function saveAccountSyncConfig(cfg: CinemaSyncConfig | null): void {
  try {
    if (!cfg) {
      localStorage.removeItem(SYNC_CFG_KEY);
      localStorage.removeItem(LEGACY_SYNC_CFG_KEY);
    } else {
      localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(cfg));
    }
  } catch {
    // ignore
  }
}

export function loadAccountSession(): CinemaAuthSession | null {
  try {
    const raw = localStorage.getItem(AUTH_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CinemaAuthSession;
    return parsed?.usernameKey && parsed?.passwordHash ? parsed : null;
  } catch {
    return null;
  }
}

export function saveAccountSession(session: CinemaAuthSession | null): void {
  try {
    if (!session) localStorage.removeItem(AUTH_SESSION_KEY);
    else localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
  } catch {
    // ignore
  }
}

// ============================================================
// GitHub Contents API 通信层
// ============================================================

function splitOwnerRepo(repo: string): { owner: string; name: string } {
  const cleaned = normalizeRepoName(repo);
  const m = cleaned.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!m) throw new Error('同步仓库格式无效，应为 用户名/仓库名');
  return { owner: m[1], name: m[2] };
}

async function githubFetch(url: string, token: string, init: RequestInit = {}, timeoutMs = 12000): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token.trim()}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (init.body) headers['Content-Type'] = 'application/json';
    return await fetch(url, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('连接 GitHub 超时，请检查网络后重试');
    }
    throw new Error('网络暂不可达，请检查网络连接');
  } finally {
    window.clearTimeout(timer);
  }
}

export async function verifyAccountSyncConfig(config: CinemaSyncConfig): Promise<{ repoFullName: string }> {
  const { owner, name } = splitOwnerRepo(config.repo);
  const res = await githubFetch(`https://api.github.com/repos/${owner}/${name}`, config.token);
  if (res.status === 401) throw new Error('同步口令无效或已过期，请检查后重新粘贴');
  if (res.status === 403) throw new Error('同步口令缺少该仓库的读写权限');
  if (res.status === 404) throw new Error(`找不到仓库 ${owner}/${name}，或口令未授权访问该私有仓库`);
  if (!res.ok) throw new Error(`验证同步仓库失败（HTTP ${res.status}）`);
  const data = (await res.json()) as { full_name?: string };
  return { repoFullName: data.full_name || `${owner}/${name}` };
}

async function fetchRepoJson<T>(
  config: CinemaSyncConfig,
  path: string
): Promise<{ exists: boolean; data?: T; sha?: string }> {
  const { owner, name } = splitOwnerRepo(config.repo);
  const url = `https://api.github.com/repos/${owner}/${name}/contents/${path}?ref=${SYNC_BRANCH}&t=${Date.now()}`;
  const res = await githubFetch(url, config.token);
  if (res.status === 404) return { exists: false };
  if (res.status === 401) throw new Error('同步口令无效或已失效，请重新粘贴激活链接');
  if (res.status === 403) throw new Error('同步口令权限不足或请求受限，请稍后再试');
  if (!res.ok) throw new Error(`读取云端档案失败（HTTP ${res.status}）`);

  const body = (await res.json()) as { content?: string; sha?: string; download_url?: string };
  let jsonText = '';
  if (body.content) {
    jsonText = base64ToUtf8(body.content);
  } else if (body.download_url) {
    const rawRes = await githubFetch(body.download_url, config.token);
    if (!rawRes.ok) throw new Error('读取云端文件失败');
    jsonText = await rawRes.text();
  } else {
    throw new Error('云端档案内容为空');
  }
  return { exists: true, data: JSON.parse(jsonText) as T, sha: body.sha };
}

async function putCinemaUserFile(
  config: CinemaSyncConfig,
  file: CloudCinemaUserFile,
  sha: string | undefined,
  message: string
): Promise<{ ok: true; sha: string } | { ok: false; conflict: boolean; error: string }> {
  const { owner, name } = splitOwnerRepo(config.repo);
  const encodedFile = encodeURIComponent(`${file.usernameKey}.json`);
  const url = `https://api.github.com/repos/${owner}/${name}/contents/cinema/${encodedFile}`;

  const payload: Record<string, unknown> = {
    message,
    content: utf8ToBase64(JSON.stringify(file, null, 2)),
    branch: SYNC_BRANCH,
  };
  if (sha) payload.sha = sha;

  const res = await githubFetch(url, config.token, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });

  if (res.status === 409 || res.status === 422) {
    return { ok: false, conflict: true, error: '云端进度已更新，正在重新合并…' };
  }
  if (res.status === 401) return { ok: false, conflict: false, error: '同步口令无效或已过期' };
  if (res.status === 403) return { ok: false, conflict: false, error: '同步口令缺少 Contents 写入权限' };
  if (!res.ok) return { ok: false, conflict: false, error: `上传观影进度失败（HTTP ${res.status}）` };

  const data = (await res.json()) as { content?: { sha?: string } };
  return { ok: true, sha: data.content?.sha || sha || '' };
}

function mergeProgress(
  local: Record<string, PlaybackProgress>,
  remote: Record<string, PlaybackProgress>
): { merged: Record<string, PlaybackProgress>; changedFromLocal: boolean; changedFromRemote: boolean } {
  const merged: Record<string, PlaybackProgress> = {};
  const keys = new Set([...Object.keys(local || {}), ...Object.keys(remote || {})]);
  let changedFromLocal = false;
  let changedFromRemote = false;

  for (const k of keys) {
    const a = local[k];
    const b = remote[k];
    if (a && !b) {
      merged[k] = a;
      changedFromRemote = true;
    } else if (!a && b) {
      merged[k] = b;
      changedFromLocal = true;
    } else if (a && b) {
      if ((b.updatedAt || 0) > (a.updatedAt || 0)) {
        merged[k] = b;
        changedFromLocal = true;
      } else {
        merged[k] = a;
        if ((a.updatedAt || 0) > (b.updatedAt || 0) || a.position !== b.position || Boolean(a.finished) !== Boolean(b.finished)) {
          changedFromRemote = true;
        }
      }
    }
  }
  return { merged, changedFromLocal, changedFromRemote };
}

function mergeRoots(local: LibraryRoot[], remote?: LibraryRoot[]): { merged: LibraryRoot[]; changedFromRemote: boolean } {
  const map = new Map<string, LibraryRoot>();
  for (const r of remote || []) {
    if (r?.id && r?.name) map.set(r.id, r);
  }
  let changedFromRemote = false;
  for (const r of local || []) {
    if (r?.id && r?.name && !map.has(r.id)) {
      map.set(r.id, r);
      changedFromRemote = true;
    }
  }
  return { merged: Array.from(map.values()), changedFromRemote };
}

// ============================================================
// 注册 / 登录 / 双向同步 主入口（复用背诵账号体系）
// ============================================================

export async function registerCinemaAccount(
  config: CinemaSyncConfig,
  rawUsername: string,
  password: string,
  initialProgress: Record<string, PlaybackProgress>,
  initialRoots: LibraryRoot[]
): Promise<{ session: CinemaAuthSession; file: CloudCinemaUserFile; linkedMemoAccount: boolean }> {
  const checked = validateUsername(rawUsername);
  if (!checked.ok) throw new Error(checked.error);
  if (password.length < 4) throw new Error('密码至少需要 4 位字符');

  const encoded = encodeURIComponent(`${checked.usernameKey}.json`);
  const existingCinema = await fetchRepoJson<CloudCinemaUserFile>(config, `cinema/${encoded}`);
  if (existingCinema.exists) {
    throw new Error('该用户名已在四宝影院注册，请直接登录或换个用户名');
  }

  // 检查是否已在老丢丢背诵注册过同名账号：密码一致则自动复用凭证，不一致则避免账号撞名
  let salt = generateSalt();
  let pwdHash = hashPassword(password, salt);
  let linkedMemoAccount = false;
  const memoUser = await fetchRepoJson<MemoCloudUserAuth>(config, `users/${encoded}`).catch(() => ({ exists: false } as const));
  if (memoUser.exists && memoUser.data?.passwordSalt && memoUser.data?.passwordHash) {
    const checkHash = hashPassword(password, memoUser.data.passwordSalt);
    if (checkHash !== memoUser.data.passwordHash) {
      throw new Error('该用户名已在「老丢丢背诵」注册，请直接切换到登录并输入背诵密码，或换一个新用户名');
    }
    salt = memoUser.data.passwordSalt;
    pwdHash = memoUser.data.passwordHash;
    linkedMemoAccount = true;
  }

  const now = Date.now();
  const file: CloudCinemaUserFile = {
    schemaVersion: 1,
    username: checked.username,
    usernameKey: checked.usernameKey,
    passwordSalt: salt,
    passwordHash: pwdHash,
    createdAt: now,
    updatedAt: now,
    lastDevice: getDeviceLabel(),
    roots: initialRoots,
    progress: initialProgress,
  };

  const put = await putCinemaUserFile(config, file, undefined, `feat(cinema): register ${checked.username}`);
  if (!put.ok) {
    if (put.conflict) throw new Error('该用户名刚刚已被注册，请直接登录');
    throw new Error(put.error);
  }

  return {
    session: {
      username: file.username,
      usernameKey: file.usernameKey,
      passwordSalt: salt,
      passwordHash: pwdHash,
      loggedInAt: now,
      lastSyncedAt: now,
      remoteSha: put.sha,
    },
    file,
    linkedMemoAccount,
  };
}

export async function loginCinemaAccount(
  config: CinemaSyncConfig,
  rawUsername: string,
  password: string,
  fallbackProgress: Record<string, PlaybackProgress>,
  fallbackRoots: LibraryRoot[]
): Promise<{ session: CinemaAuthSession; file: CloudCinemaUserFile; migratedFromMemo: boolean }> {
  const checked = validateUsername(rawUsername);
  if (!checked.ok) throw new Error(checked.error);
  if (!password) throw new Error('请输入密码');

  const encoded = encodeURIComponent(`${checked.usernameKey}.json`);
  const cinemaLookup = await fetchRepoJson<CloudCinemaUserFile>(config, `cinema/${encoded}`);
  const now = Date.now();

  if (cinemaLookup.exists && cinemaLookup.data) {
    const f = cinemaLookup.data;
    const candidateHash = hashPassword(password, f.passwordSalt);
    if (candidateHash !== f.passwordHash) {
      throw new Error('密码不正确，请重新输入');
    }
    return {
      session: {
        username: f.username,
        usernameKey: f.usernameKey,
        passwordSalt: f.passwordSalt,
        passwordHash: f.passwordHash,
        loggedInAt: now,
        lastSyncedAt: now,
        remoteSha: cinemaLookup.sha || null,
      },
      file: f,
      migratedFromMemo: false,
    };
  }

  // 影院目录暂无该账号时，自动尝试用「老丢丢背诵」users/<name>.json 认证并自动创建影院档案
  const memoLookup = await fetchRepoJson<MemoCloudUserAuth>(config, `users/${encoded}`);
  if (!memoLookup.exists || !memoLookup.data?.passwordSalt || !memoLookup.data?.passwordHash) {
    throw new Error('账号不存在，请先切换到“注册账号”');
  }

  const candidateHash = hashPassword(password, memoLookup.data.passwordSalt);
  if (candidateHash !== memoLookup.data.passwordHash) {
    throw new Error('密码不正确，请重新输入');
  }

  const newFile: CloudCinemaUserFile = {
    schemaVersion: 1,
    username: memoLookup.data.username || checked.username,
    usernameKey: checked.usernameKey,
    passwordSalt: memoLookup.data.passwordSalt,
    passwordHash: memoLookup.data.passwordHash,
    createdAt: now,
    updatedAt: now,
    lastDevice: getDeviceLabel(),
    roots: fallbackRoots,
    progress: fallbackProgress,
  };

  const put = await putCinemaUserFile(
    config,
    newFile,
    undefined,
    `feat(cinema): init ${newFile.username} from memo account`
  );
  if (!put.ok) throw new Error(put.error);

  return {
    session: {
      username: newFile.username,
      usernameKey: newFile.usernameKey,
      passwordSalt: newFile.passwordSalt,
      passwordHash: newFile.passwordHash,
      loggedInAt: now,
      lastSyncedAt: now,
      remoteSha: put.sha,
    },
    file: newFile,
    migratedFromMemo: true,
  };
}

export interface CinemaCloudSyncOutcome {
  status: 'ok' | 'auth_invalid';
  mergedProgress: Record<string, PlaybackProgress>;
  mergedRoots: LibraryRoot[];
  remoteSha: string | null;
  syncedAt: number;
  pulled: boolean;
  pushed: boolean;
}

export async function syncCinemaUserWithCloud(
  config: CinemaSyncConfig,
  session: CinemaAuthSession,
  localProgress: Record<string, PlaybackProgress>,
  localRoots: LibraryRoot[]
): Promise<CinemaCloudSyncOutcome> {
  const encoded = encodeURIComponent(`${session.usernameKey}.json`);
  let curProgress = localProgress;
  let curRoots = localRoots;

  for (let attempt = 0; attempt < 3; attempt++) {
    const lookup = await fetchRepoJson<CloudCinemaUserFile>(config, `cinema/${encoded}`);
    const now = Date.now();

    if (!lookup.exists || !lookup.data) {
      const recreated: CloudCinemaUserFile = {
        schemaVersion: 1,
        username: session.username,
        usernameKey: session.usernameKey,
        passwordSalt: session.passwordSalt,
        passwordHash: session.passwordHash,
        createdAt: session.loggedInAt || now,
        updatedAt: now,
        lastDevice: getDeviceLabel(),
        roots: curRoots,
        progress: curProgress,
      };
      const put = await putCinemaUserFile(config, recreated, undefined, `sync(cinema:${session.username}): restore`);
      if (put.ok) {
        return {
          status: 'ok',
          mergedProgress: curProgress,
          mergedRoots: curRoots,
          remoteSha: put.sha,
          syncedAt: now,
          pulled: false,
          pushed: true,
        };
      }
      if (put.conflict && attempt < 2) continue;
      throw new Error(put.error);
    }

    if (lookup.data.passwordHash !== session.passwordHash) {
      return {
        status: 'auth_invalid',
        mergedProgress: curProgress,
        mergedRoots: curRoots,
        remoteSha: lookup.sha || null,
        syncedAt: now,
        pulled: false,
        pushed: false,
      };
    }

    const pMerge = mergeProgress(curProgress, lookup.data.progress || {});
    const rMerge = mergeRoots(curRoots, lookup.data.roots);

    if (!pMerge.changedFromRemote && !rMerge.changedFromRemote) {
      return {
        status: 'ok',
        mergedProgress: pMerge.merged,
        mergedRoots: rMerge.merged,
        remoteSha: lookup.sha || session.remoteSha,
        syncedAt: now,
        pulled: pMerge.changedFromLocal || rMerge.merged.length !== curRoots.length,
        pushed: false,
      };
    }

    const updatedFile: CloudCinemaUserFile = {
      ...lookup.data,
      updatedAt: now,
      lastDevice: getDeviceLabel(),
      roots: rMerge.merged,
      progress: pMerge.merged,
    };

    const put = await putCinemaUserFile(
      config,
      updatedFile,
      lookup.sha,
      `sync(cinema:${session.username}): ${Object.keys(pMerge.merged).length} episodes`
    );

    if (put.ok) {
      return {
        status: 'ok',
        mergedProgress: pMerge.merged,
        mergedRoots: rMerge.merged,
        remoteSha: put.sha,
        syncedAt: now,
        pulled: pMerge.changedFromLocal || rMerge.merged.length !== curRoots.length,
        pushed: true,
      };
    }
    if (put.conflict && attempt < 2) {
      curProgress = pMerge.merged;
      curRoots = rMerge.merged;
      continue;
    }
    throw new Error(put.error);
  }

  throw new Error('同步冲突重试次数过多，请稍后重试');
}

// ============================================================
// 家庭共享天翼云盘登录态（私有仓加密同步：任意一端登录，全端自动免登）
// ============================================================

const SHARED_CLOUD_SESSION_PATH = 'cinema-shared/cloud_session.json';
const SHARED_CLOUD_CIPHER = 'sha256-ctr-hmac-v1';

interface EncryptedSharedCloudEnvelope {
  schemaVersion: 1;
  cipher: typeof SHARED_CLOUD_CIPHER;
  updatedAt: number;
  loggedInAt: number;
  expiresAt: number;
  sourceDevice: string;
  accountHint?: string;
  hasSson: boolean;
  salt: string;
  iv: string;
  mac: string;
  ciphertext: string;
}

export interface SharedCloudSessionRemote {
  updatedAt: number;
  loggedInAt: number;
  expiresAt: number;
  sourceDevice: string;
  accountHint?: string;
  hasSson: boolean;
  cookies: PortableCookie[];
  sha?: string;
}

export function maskAccountHint(raw?: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  if (/^\d{11}$/.test(s)) return `${s.slice(0, 3)}****${s.slice(7)}`;
  if (s.includes('@')) {
    const [u, d] = s.split('@');
    return `${u.slice(0, 2)}***@${d}`;
  }
  return s.length > 16 ? `${s.slice(0, 14)}…` : s;
}

function xorCtrKeystream(encKey: Uint8Array, iv: Uint8Array, input: Uint8Array): Uint8Array {
  const out = new Uint8Array(input.length);
  const ctr = new Uint8Array(4);
  const ctrView = new DataView(ctr.buffer);
  let blockIndex = 0;
  for (let offset = 0; offset < input.length; offset += 32) {
    ctrView.setUint32(0, blockIndex++, false);
    const keystream = sha256Raw(concatBytes(encKey, iv, ctr));
    const end = Math.min(32, input.length - offset);
    for (let i = 0; i < end; i++) {
      out[offset + i] = input[offset + i] ^ keystream[i];
    }
  }
  return out;
}

function deriveSharedSessionKeys(token: string, saltHex: string): { encKey: Uint8Array; macKey: Uint8Array } {
  const enc = new TextEncoder();
  const cleanToken = token.trim();
  const encKey = sha256Raw(enc.encode(`enc:${saltHex}:${cleanToken}:sibao-cloud-session-v1`));
  const macKey = sha256Raw(enc.encode(`mac:${saltHex}:${cleanToken}:sibao-cloud-session-v1`));
  return { encKey, macKey };
}

function encryptSharedCookies(
  token: string,
  cookies: PortableCookie[]
): { salt: string; iv: string; mac: string; ciphertext: string } {
  const salt = generateSalt();
  const iv = generateSalt();
  const saltBytes = hexToBytes(salt);
  const ivBytes = hexToBytes(iv);
  const { encKey, macKey } = deriveSharedSessionKeys(token, salt);
  const plainBytes = new TextEncoder().encode(JSON.stringify({ cookies }));
  const cipherBytes = xorCtrKeystream(encKey, ivBytes, plainBytes);
  const mac = bytesToHex(hmacSha256(macKey, concatBytes(saltBytes, ivBytes, cipherBytes)));
  return {
    salt,
    iv,
    mac,
    ciphertext: bytesToBase64(cipherBytes),
  };
}

function decryptSharedCookies(token: string, env: EncryptedSharedCloudEnvelope): PortableCookie[] | null {
  try {
    if (env.cipher !== SHARED_CLOUD_CIPHER || !env.salt || !env.iv || !env.mac || !env.ciphertext) {
      return null;
    }
    const saltBytes = hexToBytes(env.salt);
    const ivBytes = hexToBytes(env.iv);
    const cipherBytes = base64ToBytes(env.ciphertext);
    const { encKey, macKey } = deriveSharedSessionKeys(token, env.salt);
    const expectedMac = bytesToHex(hmacSha256(macKey, concatBytes(saltBytes, ivBytes, cipherBytes)));
    if (expectedMac !== env.mac.toLowerCase()) {
      return null;
    }
    const plainBytes = xorCtrKeystream(encKey, ivBytes, cipherBytes);
    const parsed = JSON.parse(new TextDecoder().decode(plainBytes)) as { cookies?: PortableCookie[] };
    if (!Array.isArray(parsed?.cookies)) return null;
    return parsed.cookies.filter(
      (c) => c && typeof c.name === 'string' && c.name.trim() && typeof c.domain === 'string' && /189\.cn/i.test(c.domain)
    );
  } catch {
    return null;
  }
}

async function putRepoJsonFile(
  config: CinemaSyncConfig,
  path: string,
  contentObj: unknown,
  sha: string | undefined,
  message: string
): Promise<{ ok: true; sha: string } | { ok: false; conflict: boolean; error: string }> {
  const { owner, name } = splitOwnerRepo(config.repo);
  const url = `https://api.github.com/repos/${owner}/${name}/contents/${path}`;
  const payload: Record<string, unknown> = {
    message,
    content: utf8ToBase64(JSON.stringify(contentObj, null, 2)),
    branch: SYNC_BRANCH,
  };
  if (sha) payload.sha = sha;

  const res = await githubFetch(url, config.token, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });

  if (res.status === 409 || res.status === 422) {
    return { ok: false, conflict: true, error: '云端凭证已更新，正在重试…' };
  }
  if (res.status === 401) return { ok: false, conflict: false, error: '同步口令无效或已过期' };
  if (res.status === 403) return { ok: false, conflict: false, error: '同步口令缺少 Contents 写入权限' };
  if (!res.ok) return { ok: false, conflict: false, error: `上传共享云盘登录态失败（HTTP ${res.status}）` };

  const data = (await res.json()) as { content?: { sha?: string } };
  return { ok: true, sha: data.content?.sha || sha || '' };
}

export async function fetchSharedCloudSession(config: CinemaSyncConfig): Promise<SharedCloudSessionRemote | null> {
  const lookup = await fetchRepoJson<EncryptedSharedCloudEnvelope>(config, SHARED_CLOUD_SESSION_PATH);
  if (!lookup.exists || !lookup.data) return null;
  const cookies = decryptSharedCookies(config.token, lookup.data);
  if (!cookies || cookies.length === 0) return null;
  return {
    updatedAt: Number(lookup.data.updatedAt) || 0,
    loggedInAt: Number(lookup.data.loggedInAt) || 0,
    expiresAt: Number(lookup.data.expiresAt) || 0,
    sourceDevice: lookup.data.sourceDevice || '未知设备',
    accountHint: lookup.data.accountHint,
    hasSson: Boolean(lookup.data.hasSson),
    cookies,
    sha: lookup.sha,
  };
}

export async function pushSharedCloudSession(
  config: CinemaSyncConfig,
  params: {
    cookies: PortableCookie[];
    loggedInAt: number;
    expiresAt: number;
    accountHint?: string;
    forceOverwrite?: boolean;
  }
): Promise<{ ok: boolean; updatedAt: number; skippedReason?: string }> {
  const validCookies = params.cookies.filter(
    (c) => c && typeof c.name === 'string' && c.name.trim() && typeof c.domain === 'string' && /189\.cn/i.test(c.domain)
  );
  if (validCookies.length === 0) {
    return { ok: false, updatedAt: 0, skippedReason: 'no_cookies' };
  }

  const hasSson = validCookies.some((c) => c.name.toUpperCase() === 'SSON' && Boolean(c.value));

  for (let attempt = 0; attempt < 3; attempt++) {
    const existing = await fetchRepoJson<EncryptedSharedCloudEnvelope>(config, SHARED_CLOUD_SESSION_PATH).catch(
      () => ({ exists: false } as const)
    );
    const now = Date.now();

    if (!params.forceOverwrite && existing.exists && existing.data) {
      const remoteHasSson = Boolean(existing.data.hasSson);
      const remoteValid = (Number(existing.data.expiresAt) || 0) > now;
      if (remoteHasSson && remoteValid) {
        if (!hasSson) {
          return { ok: false, updatedAt: Number(existing.data.updatedAt) || 0, skippedReason: 'remote_has_sson' };
        }
        if ((Number(existing.data.loggedInAt) || 0) >= params.loggedInAt - 5000) {
          return { ok: false, updatedAt: Number(existing.data.updatedAt) || 0, skippedReason: 'remote_newer' };
        }
      }
    }

    const encrypted = encryptSharedCookies(config.token, validCookies);
    const envelope: EncryptedSharedCloudEnvelope = {
      schemaVersion: 1,
      cipher: SHARED_CLOUD_CIPHER,
      updatedAt: now,
      loggedInAt: params.loggedInAt,
      expiresAt: params.expiresAt,
      sourceDevice: getDeviceLabel(),
      accountHint: maskAccountHint(params.accountHint),
      hasSson,
      ...encrypted,
    };

    const put = await putRepoJsonFile(
      config,
      SHARED_CLOUD_SESSION_PATH,
      envelope,
      existing.exists ? existing.sha : undefined,
      `sync(cinema): update shared cloud session (${envelope.sourceDevice})`
    );
    if (put.ok) {
      return { ok: true, updatedAt: now };
    }
    if (!put.conflict || attempt >= 2) {
      throw new Error(put.error);
    }
  }

  return { ok: false, updatedAt: 0, skippedReason: 'conflict' };
}
