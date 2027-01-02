import type {
  CinemaSyncConfig,
  Episode,
  EpisodeMoment,
  EpisodeReview,
  FamilyMemberProgress,
  FamilyPlaylist,
  FamilySocialData,
  MemberMascotProfile,
  PlaybackProgress,
  Season,
  ShowCategoryOverride,
  ShowData,
} from '../types';
import { normalizeRepoName } from './accountSyncService';
import { getCachedEpisodeDuration } from './durationCache';
import { getShowDisplayTitles, isEpisodeWatched } from './library';

const SYNC_BRANCH = 'main';
const FAMILY_SOCIAL_PATH = 'cinema-shared/family_social.json';
const LOCAL_SOCIAL_KEY = 'jyc_family_social_v1';
const LOCAL_FAMILY_PROGRESS_KEY = 'jyc_family_progress_v1';

export const PRESET_REVIEW_TAGS = [
  '封神必二刷',
  '下饭神回',
  '笑到拍大腿',
  '高能反转',
  '催泪治愈',
] as const;

export const PRESET_MOMENT_STAMPS: Array<{ label: string; text: string; tag: string }> = [
  { label: '😂 笑到拍大腿', text: '这里笑到拍大腿 😂', tag: '爆笑' },
  { label: '🔥 最高能名场面', text: '全场最高能名场面！', tag: '名场面' },
  { label: '🤯 神反转', text: '这个反转我真没料到 🤯', tag: '神反转' },
  { label: '🍚 下饭神片段', text: '这段太下饭了 🍚', tag: '下饭' },
  { label: '👑 封神必二刷', text: '封神瞬间，必须二刷 👑', tag: '封神' },
  { label: '👀 太离谱了', text: '哈哈哈哈这也太离谱了吧', tag: '爆笑' },
  { label: '👏 节目组会整活', text: '节目组太会整活了 👏', tag: '高能' },
  { label: '😭 有点好哭', text: '这里居然有点感动 😭', tag: '催泪' },
];

export function createEmptySocialData(): FamilySocialData {
  return {
    schemaVersion: 1,
    updatedAt: 0,
    moments: [],
    reviews: {},
    playlists: [],
    profiles: {},
    categoryOverrides: {},
  };
}

export function reviewMapKey(authorKey: string, fileId: string): string {
  return `${authorKey.trim().toLowerCase()}:${fileId}`;
}

export function generateMomentId(): string {
  const rnd = Math.floor(Math.random() * 0x1000000).toString(36);
  return `m_${Date.now().toString(36)}_${rnd}`;
}

// ============================================================
// 本地持久化读写
// ============================================================

export function loadLocalFamilySocial(): FamilySocialData {
  try {
    const raw = localStorage.getItem(LOCAL_SOCIAL_KEY);
    if (!raw) return createEmptySocialData();
    const parsed = JSON.parse(raw) as Partial<FamilySocialData>;
    return {
      schemaVersion: 1,
      updatedAt: Number(parsed.updatedAt) || 0,
      moments: Array.isArray(parsed.moments) ? parsed.moments : [],
      reviews: parsed.reviews && typeof parsed.reviews === 'object' ? parsed.reviews : {},
      playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
      profiles: parsed.profiles && typeof parsed.profiles === 'object' ? parsed.profiles : {},
      categoryOverrides:
        parsed.categoryOverrides && typeof parsed.categoryOverrides === 'object' ? parsed.categoryOverrides : {},
    };
  } catch {
    return createEmptySocialData();
  }
}

export function saveLocalFamilySocial(data: FamilySocialData): void {
  try {
    localStorage.setItem(LOCAL_SOCIAL_KEY, JSON.stringify(data));
  } catch {
    // ignore quota
  }
}

export function loadLocalFamilyProgress(): FamilyMemberProgress[] {
  try {
    const raw = localStorage.getItem(LOCAL_FAMILY_PROGRESS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as FamilyMemberProgress[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalFamilyProgress(list: FamilyMemberProgress[]): void {
  try {
    localStorage.setItem(LOCAL_FAMILY_PROGRESS_KEY, JSON.stringify(list));
  } catch {
    // ignore quota
  }
}

// ============================================================
// CRDT 冲突安全合并（多端并发打吐槽 / 打分互不覆盖）
// ============================================================

export function mergeFamilySocialData(
  local: FamilySocialData,
  remote: FamilySocialData
): { merged: FamilySocialData; changedFromRemote: boolean } {
  const momentMap = new Map<string, EpisodeMoment>();
  for (const m of remote.moments || []) {
    if (m?.id && m.fileId) momentMap.set(m.id, m);
  }
  let changedFromRemote = false;

  for (const m of local.moments || []) {
    if (!m?.id || !m.fileId) continue;
    const r = momentMap.get(m.id);
    if (!r) {
      momentMap.set(m.id, m);
      changedFromRemote = true;
    } else {
      // 删除标记（tombstone）优先，避免删掉的弹幕被旧端复活
      if (m.deleted && !r.deleted) {
        momentMap.set(m.id, m);
        changedFromRemote = true;
      } else if (!m.deleted && r.deleted) {
        momentMap.set(m.id, r);
      } else if ((m.createdAt || 0) > (r.createdAt || 0)) {
        momentMap.set(m.id, m);
        changedFromRemote = true;
      }
    }
  }

  const mergedReviews: Record<string, EpisodeReview> = { ...(remote.reviews || {}) };
  for (const [k, lr] of Object.entries(local.reviews || {})) {
    if (!lr || !lr.fileId) continue;
    const rr = mergedReviews[k];
    if (!rr || (lr.updatedAt || 0) > (rr.updatedAt || 0)) {
      mergedReviews[k] = lr;
      if (
        !rr ||
        lr.updatedAt !== rr.updatedAt ||
        lr.rating !== rr.rating ||
        lr.note !== rr.note ||
        (lr.tags || []).join('|') !== (rr.tags || []).join('|')
      ) {
        changedFromRemote = true;
      }
    }
  }

  const mergedMoments = Array.from(momentMap.values()).sort((a, b) => {
    if (a.fileId !== b.fileId) return a.fileId < b.fileId ? -1 : 1;
    if (a.timeSec !== b.timeSec) return a.timeSec - b.timeSec;
    return (a.createdAt || 0) - (b.createdAt || 0);
  });

  // 合并家庭共享片单（按 updatedAt + deleted tombstone 冲突安全合并）
  const playlistMap = new Map<string, FamilyPlaylist>();
  for (const pl of remote.playlists || []) {
    if (pl?.id) playlistMap.set(pl.id, pl);
  }
  for (const pl of local.playlists || []) {
    if (!pl?.id) continue;
    const r = playlistMap.get(pl.id);
    if (!r) {
      playlistMap.set(pl.id, pl);
      changedFromRemote = true;
    } else if (pl.deleted && !r.deleted && (pl.updatedAt || 0) >= (r.updatedAt || 0)) {
      playlistMap.set(pl.id, pl);
      changedFromRemote = true;
    } else if ((pl.updatedAt || 0) > (r.updatedAt || 0)) {
      playlistMap.set(pl.id, pl);
      changedFromRemote = true;
    }
  }
  const mergedPlaylists = Array.from(playlistMap.values()).sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
  );

  // 合并各成员四宝称号/装扮偏好
  const mergedProfiles: Record<string, MemberMascotProfile> = { ...(remote.profiles || {}) };
  for (const [k, lp] of Object.entries(local.profiles || {})) {
    if (!lp?.usernameKey) continue;
    const rp = mergedProfiles[k];
    if (!rp || (lp.updatedAt || 0) > (rp.updatedAt || 0)) {
      mergedProfiles[k] = lp;
      if (!rp || lp.equippedOutfitId !== rp.equippedOutfitId) {
        changedFromRemote = true;
      }
    }
  }

  // 合并用户手动修改的片源分类（按 updatedAt 取最新）
  const mergedCategoryOverrides: Record<string, ShowCategoryOverride> = {
    ...(remote.categoryOverrides || {}),
  };
  for (const [k, lo] of Object.entries(local.categoryOverrides || {})) {
    if (!lo?.category) continue;
    const ro = mergedCategoryOverrides[k];
    if (!ro || (lo.updatedAt || 0) > (ro.updatedAt || 0)) {
      mergedCategoryOverrides[k] = lo;
      if (!ro || lo.category !== ro.category) {
        changedFromRemote = true;
      }
    }
  }

  return {
    merged: {
      schemaVersion: 1,
      updatedAt: Math.max(local.updatedAt || 0, remote.updatedAt || 0, Date.now()),
      moments: mergedMoments,
      reviews: mergedReviews,
      playlists: mergedPlaylists,
      profiles: mergedProfiles,
      categoryOverrides: mergedCategoryOverrides,
    },
    changedFromRemote,
  };
}

// ============================================================
// GitHub Contents API 辅助（复用私有同步库，零服务器成本）
// ============================================================

function splitOwnerRepo(repo: string): { owner: string; name: string } {
  const cleaned = normalizeRepoName(repo);
  const m = cleaned.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!m) throw new Error('同步仓库格式无效');
  return { owner: m[1], name: m[2] };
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

async function ghFetch(url: string, token: string, init: RequestInit = {}, timeoutMs = 12000): Promise<Response> {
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
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchJsonFile<T>(
  config: CinemaSyncConfig,
  path: string
): Promise<{ exists: boolean; data?: T; sha?: string }> {
  const { owner, name } = splitOwnerRepo(config.repo);
  const url = `https://api.github.com/repos/${owner}/${name}/contents/${path}?ref=${SYNC_BRANCH}&t=${Date.now()}`;
  const res = await ghFetch(url, config.token);
  if (res.status === 404) return { exists: false };
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { content?: string; sha?: string; download_url?: string };
  let txt = '';
  if (body.content) {
    txt = base64ToUtf8(body.content);
  } else if (body.download_url) {
    const raw = await ghFetch(body.download_url, config.token);
    if (!raw.ok) throw new Error(`HTTP ${raw.status}`);
    txt = await raw.text();
  } else {
    return { exists: false };
  }
  return { exists: true, data: JSON.parse(txt) as T, sha: body.sha };
}

export async function syncFamilySocialWithCloud(
  config: CinemaSyncConfig,
  localData: FamilySocialData
): Promise<FamilySocialData> {
  const { owner, name } = splitOwnerRepo(config.repo);
  let curLocal = localData;

  for (let attempt = 0; attempt < 3; attempt++) {
    const remoteLookup = await fetchJsonFile<FamilySocialData>(config, FAMILY_SOCIAL_PATH);
    const remoteData: FamilySocialData =
      remoteLookup.exists && remoteLookup.data
        ? {
            schemaVersion: 1,
            updatedAt: Number(remoteLookup.data.updatedAt) || 0,
            moments: Array.isArray(remoteLookup.data.moments) ? remoteLookup.data.moments : [],
            reviews:
              remoteLookup.data.reviews && typeof remoteLookup.data.reviews === 'object'
                ? remoteLookup.data.reviews
                : {},
          }
        : createEmptySocialData();

    const { merged, changedFromRemote } = mergeFamilySocialData(curLocal, remoteData);

    // 若本地没有需要推送的新增量，且云端已存在（或两边都空），直接返回合并结果
    const hasAnyContent = merged.moments.length > 0 || Object.keys(merged.reviews).length > 0;
    if (!changedFromRemote && (remoteLookup.exists || !hasAnyContent)) {
      return merged;
    }

    const url = `https://api.github.com/repos/${owner}/${name}/contents/${FAMILY_SOCIAL_PATH}`;
    const payload: Record<string, unknown> = {
      message: `sync(cinema): family moments & reviews (${merged.moments.filter((m) => !m.deleted).length} moments)`,
      content: utf8ToBase64(JSON.stringify(merged, null, 2)),
      branch: SYNC_BRANCH,
    };
    if (remoteLookup.sha) payload.sha = remoteLookup.sha;

    const putRes = await ghFetch(url, config.token, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });

    if (putRes.ok) {
      return merged;
    }
    if ((putRes.status === 409 || putRes.status === 422) && attempt < 2) {
      curLocal = merged;
      continue;
    }
    return merged;
  }

  return curLocal;
}

/**
 * 拉取私有同步仓库 cinema/ 目录下其余家人的观影进度（仅提取公开展示字段，不触碰密码哈希）
 */
export async function fetchFamilyMembersProgress(
  config: CinemaSyncConfig,
  selfUsernameKey?: string | null
): Promise<FamilyMemberProgress[]> {
  const { owner, name } = splitOwnerRepo(config.repo);
  const dirUrl = `https://api.github.com/repos/${owner}/${name}/contents/cinema?ref=${SYNC_BRANCH}&t=${Date.now()}`;
  const dirRes = await ghFetch(dirUrl, config.token);
  if (dirRes.status === 404 || !dirRes.ok) return [];

  const entries = (await dirRes.json()) as Array<{ name?: string; path?: string; type?: string }>;
  if (!Array.isArray(entries)) return [];

  const selfKey = (selfUsernameKey || '').trim().toLowerCase();
  const targets = entries
    .filter((e) => e.type === 'file' && e.name && e.name.toLowerCase().endsWith('.json'))
    .filter((e) => {
      const key = e.name!.slice(0, -5).trim().toLowerCase();
      return key && key !== selfKey;
    })
    .slice(0, 8); // 家庭账号保护上限

  if (targets.length === 0) return [];

  const settled = await Promise.all(
    targets.map(async (item) => {
      try {
        const lookup = await fetchJsonFile<{
          username?: string;
          usernameKey?: string;
          updatedAt?: number;
          progress?: Record<string, PlaybackProgress>;
        }>(config, `cinema/${encodeURIComponent(item.name!)}`);
        if (!lookup.exists || !lookup.data) return null;
        const usernameKey = (lookup.data.usernameKey || item.name!.slice(0, -5)).trim().toLowerCase();
        return {
          username: lookup.data.username || usernameKey,
          usernameKey,
          updatedAt: Number(lookup.data.updatedAt) || 0,
          progress: lookup.data.progress && typeof lookup.data.progress === 'object' ? lookup.data.progress : {},
        } as FamilyMemberProgress;
      } catch {
        return null;
      }
    })
  );

  return settled.filter((x): x is FamilyMemberProgress => Boolean(x));
}

// ============================================================
// 剧集聚合查询：神回 / 最近上新 / 家人看过状态 / 观影统计
// ============================================================

export interface EnrichedEpisodeRef {
  show: ShowData;
  season: Season;
  episode: Episode;
  index: number;
}

export function isActiveReview(r?: EpisodeReview | null): boolean {
  if (!r) return false;
  return (r.rating && r.rating > 0) || (Array.isArray(r.tags) && r.tags.length > 0) || Boolean(r.note?.trim());
}

export function isGodEpisodeReview(r?: EpisodeReview | null): boolean {
  if (!r) return false;
  return (r.rating >= 4) || (Array.isArray(r.tags) && r.tags.length > 0);
}

export function getEpisodeReviews(social: FamilySocialData, fileId: string): EpisodeReview[] {
  return Object.values(social.reviews || {})
    .filter((r) => r && r.fileId === fileId && isActiveReview(r))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function getEpisodeMoments(social: FamilySocialData, fileId: string): EpisodeMoment[] {
  return (social.moments || [])
    .filter((m) => m && !m.deleted && m.fileId === fileId)
    .sort((a, b) => a.timeSec - b.timeSec || a.createdAt - b.createdAt);
}

export interface FamilyEpisodeStatus {
  watchedBy: string[];
  watchingBy: Array<{ username: string; position: number }>;
  nobodyWatched: boolean; // 需要结合自己是否已看判断
}

export function getOtherFamilyStatusForEpisode(
  familyMembers: FamilyMemberProgress[],
  fileId: string
): { watchedBy: string[]; watchingBy: Array<{ username: string; position: number }> } {
  const watchedBy: string[] = [];
  const watchingBy: Array<{ username: string; position: number }> = [];
  for (const member of familyMembers) {
    const prog = member.progress?.[fileId];
    if (!prog) continue;
    if (isEpisodeWatched(prog)) {
      watchedBy.push(member.username);
    } else if (prog.position >= 5) {
      watchingBy.push({ username: member.username, position: prog.position });
    }
  }
  return { watchedBy, watchingBy };
}

export function parseEpisodeAirDateMs(dateStr?: string): number {
  if (!dateStr) return 0;
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return 0;
  return Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
}

export interface RecentEpisodeItem extends EnrichedEpisodeRef {
  sortTs: number;
  isNewTag: boolean;
  displayDateLabel: string;
}

/**
 * 构建首页「最近上新」列表（最多 limit 集）：
 * - sortMode='upload' 时优先按云盘创建时间/上传时间倒序（若片库暂未含 addedAt 则自动回退播出日期）
 * - sortMode='aired' 时按剧集播出日期倒序
 */
export function collectRecentEpisodes(
  shows: Record<string, ShowData>,
  sortMode: 'upload' | 'aired',
  limit = 10
): { items: RecentEpisodeItem[]; hasUploadTimes: boolean } {
  const all: EnrichedEpisodeRef[] = [];
  let addedAtSet = new Set<number>();

  for (const show of Object.values(shows)) {
    for (const season of show.seasons) {
      season.episodes.forEach((episode, index) => {
        all.push({ show, season, episode, index });
        if (episode.addedAt && episode.addedAt > 0) {
          // 以小时取整检测是否具备可区分的上传时间
          addedAtSet.add(Math.floor(episode.addedAt / (3600 * 1000)));
        }
      });
    }
  }

  const hasUploadTimes = addedAtSet.size >= 2;
  const useUpload = sortMode === 'upload' && hasUploadTimes;
  const now = Date.now();
  const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;

  const scored: RecentEpisodeItem[] = all
    .map((ref) => {
      const airMs = parseEpisodeAirDateMs(ref.episode.date);
      const upMs = ref.episode.addedAt || 0;
      const sortTs = useUpload ? (upMs > 0 ? upMs : airMs) : (airMs > 0 ? airMs : upMs);
      const isNewTag =
        (upMs > 0 && now - upMs <= fourteenDaysMs) ||
        (airMs > 0 && now - airMs <= 21 * 24 * 60 * 60 * 1000);

      let displayDateLabel = ref.episode.date || '';
      if (useUpload && upMs > 0) {
        const diffDays = Math.floor((now - upMs) / (24 * 3600 * 1000));
        if (diffDays <= 0) displayDateLabel = '今日上新';
        else if (diffDays === 1) displayDateLabel = '昨天上新';
        else if (diffDays <= 7) displayDateLabel = `${diffDays}天前上新`;
        else {
          const d = new Date(upMs);
          displayDateLabel = `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} 入库`;
        }
      }
      return { ...ref, sortTs, isNewTag, displayDateLabel };
    })
    .filter((item) => item.sortTs > 0);

  scored.sort((a, b) => {
    if (b.sortTs !== a.sortTs) return b.sortTs - a.sortTs;
    return parseEpisodeAirDateMs(b.episode.date) - parseEpisodeAirDateMs(a.episode.date);
  });

  return { items: scored.slice(0, limit), hasUploadTimes };
}

export interface GodEpisodeItem extends EnrichedEpisodeRef {
  reviews: EpisodeReview[];
  avgRating: number;
  allTags: string[];
  latestUpdatedAt: number;
}

export function collectGodEpisodes(
  shows: Record<string, ShowData>,
  social: FamilySocialData
): GodEpisodeItem[] {
  const byFileId = new Map<string, EpisodeReview[]>();
  for (const r of Object.values(social.reviews || {})) {
    if (!isGodEpisodeReview(r)) continue;
    const arr = byFileId.get(r.fileId) || [];
    arr.push(r);
    byFileId.set(r.fileId, arr);
  }
  if (byFileId.size === 0) return [];

  const result: GodEpisodeItem[] = [];
  for (const show of Object.values(shows)) {
    for (const season of show.seasons) {
      season.episodes.forEach((episode, index) => {
        const revs = byFileId.get(episode.fileId);
        if (!revs || revs.length === 0) return;
        const rated = revs.filter((r) => r.rating > 0);
        const avgRating =
          rated.length > 0 ? rated.reduce((sum, r) => sum + r.rating, 0) / rated.length : 0;
        const tagSet = new Set<string>();
        let latestUpdatedAt = 0;
        for (const r of revs) {
          for (const t of r.tags || []) tagSet.add(t);
          if ((r.updatedAt || 0) > latestUpdatedAt) latestUpdatedAt = r.updatedAt || 0;
        }
        result.push({
          show,
          season,
          episode,
          index,
          reviews: revs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
          avgRating,
          allTags: Array.from(tagSet),
          latestUpdatedAt,
        });
      });
    }
  }

  result.sort((a, b) => {
    if (b.avgRating !== a.avgRating) return b.avgRating - a.avgRating;
    return b.latestUpdatedAt - a.latestUpdatedAt;
  });
  return result;
}

// ============================================================
// 观影统计 / 年度追综报告计算引擎
// ============================================================

export interface TimeBucketStat {
  key: string;
  label: string;
  range: string;
  count: number;
  pct: number;
}

export interface TopShowStat {
  rootId: string;
  title: string;
  posterFileId?: string;
  fanartFileId?: string;
  fallbackImage?: string;
  watchedSeconds: number;
  finishedCount: number;
  touchedCount: number;
  totalEpisodes: number;
}

export interface WatchBadge {
  id: string;
  emoji: string;
  title: string;
  desc: string;
  unlocked: boolean;
  progressText: string;
}

export interface CinemaStatsSummary {
  totalSeconds: number;
  finishedEpisodes: number;
  inProgressEpisodes: number;
  touchedShows: number;
  totalLibraryEpisodes: number;
  momentsCount: number;
  godEpisodesCount: number;
  topShows: TopShowStat[];
  timeBuckets: TimeBucketStat[];
  peakBucket: TimeBucketStat;
  personaTitle: string;
  personaSubtitle: string;
  badges: WatchBadge[];
  sharedWatchedCount: number;
}

export function computeCinemaStats(params: {
  shows: Record<string, ShowData>;
  progressMap: Record<string, PlaybackProgress>;
  social: FamilySocialData;
  familyMembers: FamilyMemberProgress[];
  scope: 'self' | 'family';
  selfUsernameKey?: string | null;
  sinceTimestamp?: number;
}): CinemaStatsSummary {
  const { shows, progressMap, social, familyMembers, scope, selfUsernameKey, sinceTimestamp = 0 } = params;

  // 合并进度列表（个人模式只看自己，家庭模式合并每人统计）
  const progressSources: Array<Record<string, PlaybackProgress>> =
    scope === 'family'
      ? [progressMap, ...familyMembers.map((m) => m.progress || {})]
      : [progressMap];

  // 建立 fileId -> episode 时长映射，便于补充未存 duration 的老记录
  const epLookup = new Map<string, { rootId: string; ep: Episode }>();
  let totalLibraryEpisodes = 0;
  for (const show of Object.values(shows)) {
    for (const season of show.seasons) {
      for (const ep of season.episodes) {
        totalLibraryEpisodes += 1;
        epLookup.set(ep.fileId, { rootId: show.root.id, ep });
      }
    }
  }

  let totalSeconds = 0;
  let finishedEpisodes = 0;
  let inProgressEpisodes = 0;
  const touchedShowIds = new Set<string>();
  const showAgg = new Map<
    string,
    { watchedSeconds: number; finishedSet: Set<string>; touchedSet: Set<string> }
  >();

  const buckets = [
    { key: 'dawn', label: '凌晨夜猫', range: '00-06点', count: 0 },
    { key: 'morning', label: '早安晨光', range: '06-12点', count: 0 },
    { key: 'afternoon', label: '午后摸鱼', range: '12-18点', count: 0 },
    { key: 'evening', label: '黄金下饭档', range: '18-22点', count: 0 },
    { key: 'night', label: '深夜追综党', range: '22-24点', count: 0 },
  ];
  let nightWatchCount = 0;

  for (const src of progressSources) {
    for (const p of Object.values(src || {})) {
      if (!p || !p.fileId) continue;
      if (sinceTimestamp > 0 && (p.updatedAt || 0) < sinceTimestamp) continue;
      const watched = isEpisodeWatched(p);
      if (!watched && (p.position || 0) < 10) continue;

      const meta = epLookup.get(p.fileId);
      const effectiveRootId = p.rootId || meta?.rootId || '';
      const estDur =
        p.duration || meta?.ep.duration || getCachedEpisodeDuration(p.fileId) || 0;
      const sec = watched ? (estDur > 0 ? estDur : Math.max(p.position || 0, 2700)) : Math.max(0, p.position || 0);

      totalSeconds += sec;
      if (watched) finishedEpisodes += 1;
      else inProgressEpisodes += 1;

      if (effectiveRootId) {
        touchedShowIds.add(effectiveRootId);
        let cur = showAgg.get(effectiveRootId);
        if (!cur) {
          cur = { watchedSeconds: 0, finishedSet: new Set(), touchedSet: new Set() };
          showAgg.set(effectiveRootId, cur);
        }
        cur.watchedSeconds += sec;
        cur.touchedSet.add(p.fileId);
        if (watched) cur.finishedSet.add(p.fileId);
      }

      if (p.updatedAt && p.updatedAt > 0) {
        const hour = new Date(p.updatedAt).getHours();
        if (hour < 6) {
          buckets[0].count += 1;
          nightWatchCount += 1;
        } else if (hour < 12) {
          buckets[1].count += 1;
        } else if (hour < 18) {
          buckets[2].count += 1;
        } else if (hour < 22) {
          buckets[3].count += 1;
        } else {
          buckets[4].count += 1;
          nightWatchCount += 1;
        }
      }
    }
  }

  const totalBucketCount = buckets.reduce((s, b) => s + b.count, 0);
  const timeBuckets: TimeBucketStat[] = buckets.map((b) => ({
    ...b,
    pct: totalBucketCount > 0 ? Math.round((b.count / totalBucketCount) * 100) : 0,
  }));
  const peakBucket = timeBuckets.reduce(
    (best, cur) => (cur.count > best.count ? cur : best),
    timeBuckets[3]
  );

  const topShows: TopShowStat[] = Array.from(showAgg.entries())
    .map(([rootId, agg]) => {
      const show = shows[rootId];
      const title = show ? getShowDisplayTitles(show.root.name, show.meta).primary : rootId;
      return {
        rootId,
        title,
        posterFileId: show?.posterFileId,
        fanartFileId: show?.fanartFileId,
        fallbackImage: show?.fallbackImage,
        watchedSeconds: agg.watchedSeconds,
        finishedCount: agg.finishedSet.size,
        touchedCount: agg.touchedSet.size,
        totalEpisodes: show?.episodeCount || agg.touchedSet.size,
      };
    })
    .sort((a, b) => b.watchedSeconds - a.watchedSeconds || b.finishedCount - a.finishedCount)
    .slice(0, 5);

  const selfKey = (selfUsernameKey || '').trim().toLowerCase();
  const activeMoments = (social.moments || []).filter((m) => !m.deleted);
  const momentsCount =
    scope === 'family'
      ? activeMoments.length
      : activeMoments.filter((m) => m.authorKey === selfKey).length;

  const activeReviews = Object.values(social.reviews || {}).filter((r) => isGodEpisodeReview(r));
  const godEpisodesCount =
    scope === 'family'
      ? new Set(activeReviews.map((r) => r.fileId)).size
      : activeReviews.filter((r) => r.authorKey === selfKey).length;

  // 统计与家人共同看过（双方均已看完）的集数
  let sharedWatchedCount = 0;
  if (familyMembers.length > 0) {
    for (const [fid, p] of Object.entries(progressMap)) {
      if (!isEpisodeWatched(p)) continue;
      if (familyMembers.some((m) => isEpisodeWatched(m.progress?.[fid]))) {
        sharedWatchedCount += 1;
      }
    }
  }

  // 根据真实行为颁发趣味称号
  const hours = totalSeconds / 3600;
  let personaTitle = '四宝影院新晋VIP';
  let personaSubtitle = '搞搞和九月已为你铺好红毯，今晚挑部下饭综艺开刷吧！';
  if (finishedEpisodes >= 50 || hours >= 80) {
    personaTitle = '殿堂级综艺宗师';
    personaSubtitle = '片库里的名场面你如数家珍，九月甘拜下风！';
  } else if (peakBucket.key === 'night' || peakBucket.key === 'dawn') {
    if (totalBucketCount >= 3) {
      personaTitle = '深夜追综守夜人';
      personaSubtitle = '关上灯打开投影仪，越夜越上头，搞搞陪你熬最快乐的夜！';
    }
  } else if (peakBucket.key === 'evening' && totalBucketCount >= 3) {
    personaTitle = '黄金档金牌下饭王';
    personaSubtitle = '饭菜上桌、综艺开播，全屋幸福感瞬间拉满！';
  } else if (finishedEpisodes >= 10 || hours >= 15) {
    personaTitle = '高能追综常驻嘉宾';
    personaSubtitle = '稳步通关片库中，每一集笑点都没落下！';
  } else if (momentsCount >= 3 || godEpisodesCount >= 3) {
    personaTitle = '名场面金牌鉴赏官';
    personaSubtitle = '慧眼识神回，弹幕一出手全家都笑翻！';
  }

  const badges: WatchBadge[] = [
    {
      id: 'first_ep',
      emoji: '🍚',
      title: '初尝下饭',
      desc: '完整看完第 1 集',
      unlocked: finishedEpisodes >= 1,
      progressText: `${Math.min(1, finishedEpisodes)}/1`,
    },
    {
      id: 'ten_eps',
      emoji: '📺',
      title: '追综达人',
      desc: '累计通关 10 集',
      unlocked: finishedEpisodes >= 10,
      progressText: `${Math.min(10, finishedEpisodes)}/10`,
    },
    {
      id: 'fifty_eps',
      emoji: '👑',
      title: '半百宗师',
      desc: '累计通关 50 集',
      unlocked: finishedEpisodes >= 50,
      progressText: `${Math.min(50, finishedEpisodes)}/50`,
    },
    {
      id: 'night_owl',
      emoji: '🌙',
      title: '深夜守夜人',
      desc: '22点后观看达 5 次',
      unlocked: nightWatchCount >= 5,
      progressText: `${Math.min(5, nightWatchCount)}/5`,
    },
    {
      id: 'danmaku_king',
      emoji: '💬',
      title: '吐槽发射机',
      desc: '留下 3 条高能名场面',
      unlocked: momentsCount >= 3,
      progressText: `${Math.min(3, momentsCount)}/3`,
    },
    {
      id: 'god_curator',
      emoji: '⭐',
      title: '神回鉴赏家',
      desc: '收藏 3 集神回精选',
      unlocked: godEpisodesCount >= 3,
      progressText: `${Math.min(3, godEpisodesCount)}/3`,
    },
    {
      id: 'multi_show',
      emoji: '🎞️',
      title: '全能片库通',
      desc: '涉猎 3 部以上不同片库',
      unlocked: touchedShowIds.size >= 3,
      progressText: `${Math.min(3, touchedShowIds.size)}/3`,
    },
    {
      id: 'family_sync',
      emoji: '💕',
      title: '默契追综搭子',
      desc: '与家人共同看完同一集',
      unlocked: sharedWatchedCount >= 1,
      progressText: sharedWatchedCount >= 1 ? `已同看 ${sharedWatchedCount} 集` : '待解锁',
    },
  ];

  return {
    totalSeconds,
    finishedEpisodes,
    inProgressEpisodes,
    touchedShows: touchedShowIds.size,
    totalLibraryEpisodes,
    momentsCount,
    godEpisodesCount,
    topShows,
    timeBuckets,
    peakBucket,
    personaTitle,
    personaSubtitle,
    badges,
    sharedWatchedCount,
  };
}
