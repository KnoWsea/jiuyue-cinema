import type { EpisodeMoment, FamilySocialData, ShowData } from '../types';
import { getFileText } from './cloud189';
import { idbGet, idbSet } from './durableStore';
import { getShowDisplayTitles } from './library';
import { parseSubtitleCues, type SubtitleCue } from './subtitleParser';

const SUB_INDEX_IDB_KEY = 'jyc_subtitle_index_v1';

export interface IndexedSubtitleEpisode {
  fileId: string;
  rootId: string;
  seasonKey: string;
  subtitleFileId: string;
  showTitle: string;
  episodeTitle: string;
  seasonLabel: string;
  date?: string;
  /** 紧凑元组：[开始秒数(取整), 清洗后的单行字幕文本] */
  lines: Array<[number, string]>;
  indexedAt: number;
}

export type SubtitleFailureKind = 'server_503' | 'not_found' | 'rate_limit' | 'empty' | 'network';

export interface SubtitleIndexFailure {
  fileId: string;
  rootId: string;
  seasonKey: string;
  subtitleFileId: string;
  showTitle: string;
  seasonLabel: string;
  episodeTitle: string;
  date?: string;
  kind: SubtitleFailureKind;
  reason: string;
  failedAt: number;
}

export interface SubtitleIndexStore {
  version: 1;
  updatedAt: number;
  episodes: Record<string, IndexedSubtitleEpisode>; // key = fileId
  failures?: Record<string, SubtitleIndexFailure>; // key = fileId
}

export interface SubtitleSearchHit {
  source: 'subtitle' | 'moment';
  fileId: string;
  rootId: string;
  seasonKey: string;
  showTitle: string;
  seasonLabel: string;
  episodeTitle: string;
  date?: string;
  timeSec: number;
  text: string;
  author?: string;
}

export interface SubtitleBuildProgress {
  running: boolean;
  done: number;
  total: number;
  indexedEpisodes: number;
  totalLines: number;
  failed: number;
  failedItems: SubtitleIndexFailure[];
  currentTitle: string;
}

let memoryIndex: SubtitleIndexStore | null = null;
let loadingPromise: Promise<SubtitleIndexStore> | null = null;
let persistChain: Promise<void> = Promise.resolve();

function createEmptyStore(): SubtitleIndexStore {
  return { version: 1, updatedAt: 0, episodes: {}, failures: {} };
}

export async function loadSubtitleIndex(): Promise<SubtitleIndexStore> {
  if (memoryIndex) return memoryIndex;
  if (loadingPromise) return loadingPromise;
  loadingPromise = (async () => {
    try {
      const saved = await idbGet<SubtitleIndexStore>(SUB_INDEX_IDB_KEY);
      if (saved && saved.episodes && typeof saved.episodes === 'object') {
        if (!saved.failures || typeof saved.failures !== 'object') {
          saved.failures = {};
        }
        memoryIndex = saved;
        return saved;
      }
    } catch {
      // ignore
    }
    memoryIndex = createEmptyStore();
    return memoryIndex;
  })();
  try {
    return await loadingPromise;
  } finally {
    loadingPromise = null;
  }
}

/**
 * 串行落盘 IndexedDB，防止多路并发 worker 重叠触发 50 MB 对象克隆写盘
 */
async function persistSubtitleIndex(store: SubtitleIndexStore): Promise<void> {
  store.updatedAt = Date.now();
  memoryIndex = store;
  persistChain = persistChain
    .catch(() => {})
    .then(() => idbSet(SUB_INDEX_IDB_KEY, store));
  await persistChain;
}

function compactCues(cues: SubtitleCue[]): Array<[number, string]> {
  const out: Array<[number, string]> = [];
  let prevText = '';
  for (const c of cues) {
    const clean = (c.text || '').replace(/\s+/g, ' ').trim();
    if (!clean || clean === prevText) continue;
    prevText = clean;
    out.push([Math.max(0, Math.floor(c.start)), clean]);
  }
  return out;
}

function classifySubtitleError(err: unknown): { kind: SubtitleFailureKind; reason: string } {
  const msg = err instanceof Error ? err.message : String(err || '');
  if (/503|ServiceUnavailable/i.test(msg)) {
    return { kind: 'server_503', reason: '云盘存储节点暂时维护 (503)' };
  }
  if (/404|410|FileNotFound|FileNotExist|不存在|已移除|已删除/i.test(msg)) {
    return { kind: 'not_found', reason: '云端文件已变动，请点首页「刷新」' };
  }
  if (/429|限流|TooMany/i.test(msg)) {
    return { kind: 'rate_limit', reason: '云盘请求限流，稍后可重试' };
  }
  if (/登录已失效|SessionExpired/i.test(msg)) {
    return { kind: 'network', reason: '天翼云盘登录态已过期，请重新登录' };
  }
  if (msg.trim()) {
    return { kind: 'network', reason: msg.trim().slice(0, 48) };
  }
  return { kind: 'network', reason: '网络超时或读取失败' };
}

/**
 * 播放页加载外挂字幕时顺手免费收录进本地台词索引（0 额外流量）
 */
export async function recordEpisodeSubtitlesToIndex(params: {
  fileId: string;
  rootId: string;
  seasonKey: string;
  subtitleFileId: string;
  showTitle: string;
  seasonLabel: string;
  episodeTitle: string;
  date?: string;
  cues: SubtitleCue[];
}): Promise<void> {
  if (!params.fileId || !params.cues.length) return;
  const store = await loadSubtitleIndex();
  const lines = compactCues(params.cues);
  if (lines.length === 0) return;
  store.episodes[params.fileId] = {
    fileId: params.fileId,
    rootId: params.rootId,
    seasonKey: params.seasonKey,
    subtitleFileId: params.subtitleFileId,
    showTitle: params.showTitle,
    seasonLabel: params.seasonLabel,
    episodeTitle: params.episodeTitle,
    date: params.date,
    lines,
    indexedAt: Date.now(),
  };
  if (store.failures?.[params.fileId]) {
    delete store.failures[params.fileId];
  }
  await persistSubtitleIndex(store);
}

export interface SubtitleCandidate {
  fileId: string;
  rootId: string;
  seasonKey: string;
  subtitleFileId: string;
  showTitle: string;
  seasonLabel: string;
  episodeTitle: string;
  date?: string;
}

export function collectSubtitleCandidates(shows: Record<string, ShowData>): SubtitleCandidate[] {
  const list: SubtitleCandidate[] = [];
  for (const show of Object.values(shows)) {
    const showTitle = getShowDisplayTitles(show.root.name, show.meta).primary;
    for (const season of show.seasons) {
      for (const ep of season.episodes) {
        if (!ep.subtitleFileId) continue;
        list.push({
          fileId: ep.fileId,
          rootId: show.root.id,
          seasonKey: season.key,
          subtitleFileId: ep.subtitleFileId,
          showTitle,
          seasonLabel: season.label,
          episodeTitle: ep.title,
          date: ep.date,
        });
      }
    }
  }
  return list;
}

function isCandidateIndexed(store: SubtitleIndexStore, c: SubtitleCandidate): boolean {
  const ex = store.episodes[c.fileId];
  return Boolean(ex && ex.subtitleFileId === c.subtitleFileId && ex.lines?.length > 0);
}

function getActiveFailures(
  store: SubtitleIndexStore,
  cands: SubtitleCandidate[]
): SubtitleIndexFailure[] {
  const failures = store.failures || {};
  const list: SubtitleIndexFailure[] = [];
  for (const c of cands) {
    if (isCandidateIndexed(store, c)) continue;
    const f = failures[c.fileId];
    if (f && f.subtitleFileId === c.subtitleFileId) {
      list.push(f);
    }
  }
  return list.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.showTitle.localeCompare(b.showTitle, 'zh-CN'));
}

function pruneStaleEntries(store: SubtitleIndexStore, shows: Record<string, ShowData>, cands: SubtitleCandidate[]): boolean {
  const loadedRoots = new Set<string>();
  for (const show of Object.values(shows)) {
    if (show.seasons && show.seasons.length > 0) {
      loadedRoots.add(show.root.id);
    }
  }
  if (loadedRoots.size === 0) return false;
  const candByFileId = new Map(cands.map((c) => [c.fileId, c]));
  let changed = false;

  for (const [fid, ep] of Object.entries(store.episodes)) {
    if (!loadedRoots.has(ep.rootId)) continue;
    const cur = candByFileId.get(fid);
    if (!cur || cur.subtitleFileId !== ep.subtitleFileId) {
      delete store.episodes[fid];
      changed = true;
    }
  }
  if (store.failures) {
    for (const [fid, fail] of Object.entries(store.failures)) {
      if (!loadedRoots.has(fail.rootId)) continue;
      const cur = candByFileId.get(fid);
      if (!cur || cur.subtitleFileId !== fail.subtitleFileId || isCandidateIndexed(store, cur)) {
        delete store.failures[fid];
        changed = true;
      }
    }
  }
  return changed;
}

export async function getSubtitleIndexStats(shows: Record<string, ShowData>): Promise<{
  indexedEpisodes: number;
  totalSubtitleEpisodes: number;
  totalLines: number;
  failedItems: SubtitleIndexFailure[];
}> {
  const store = await loadSubtitleIndex();
  const cands = collectSubtitleCandidates(shows);
  let totalLines = 0;
  let indexedInLib = 0;
  for (const c of cands) {
    const ex = store.episodes[c.fileId];
    if (ex && ex.subtitleFileId === c.subtitleFileId && ex.lines?.length > 0) {
      indexedInLib++;
      totalLines += ex.lines.length;
    }
  }
  return {
    indexedEpisodes: indexedInLib,
    totalSubtitleEpisodes: cands.length,
    totalLines,
    failedItems: getActiveFailures(store, cands),
  };
}

/**
 * 增量构建全库台词索引（3 路并发拉取 .zh.srt，每 25 集串行断点落盘，支持随时暂停与失败明细追踪）
 */
export async function buildSubtitleIndex(
  shows: Record<string, ShowData>,
  onProgress: (p: SubtitleBuildProgress) => void,
  signal?: AbortSignal
): Promise<SubtitleBuildProgress> {
  const store = await loadSubtitleIndex();
  if (!store.failures) store.failures = {};
  const cands = collectSubtitleCandidates(shows);
  const pruned = pruneStaleEntries(store, shows, cands);

  const missing = cands.filter((c) => !isCandidateIndexed(store, c));

  const computeStats = () => {
    let indexedEpisodes = 0;
    let totalLines = 0;
    for (const c of cands) {
      const ex = store.episodes[c.fileId];
      if (ex && ex.subtitleFileId === c.subtitleFileId && ex.lines?.length > 0) {
        indexedEpisodes++;
        totalLines += ex.lines.length;
      }
    }
    const failedItems = getActiveFailures(store, cands);
    return { indexedEpisodes, totalLines, failedItems };
  };

  let done = cands.length - missing.length;
  let dirtySinceSave = pruned ? 1 : 0;
  let lastSavedAt = Date.now();

  const emit = (running: boolean, currentTitle: string) => {
    const { indexedEpisodes, totalLines, failedItems } = computeStats();
    const prog: SubtitleBuildProgress = {
      running,
      done,
      total: cands.length,
      indexedEpisodes,
      totalLines,
      failed: failedItems.length,
      failedItems,
      currentTitle,
    };
    onProgress(prog);
    return prog;
  };

  if (missing.length === 0) {
    if (dirtySinceSave > 0) {
      await persistSubtitleIndex(store);
    }
    return emit(false, '');
  }

  emit(true, missing[0].episodeTitle);

  let cursor = 0;
  const workers = Array.from({ length: 3 }, async () => {
    while (cursor < missing.length) {
      if (signal?.aborted) return;
      const item = missing[cursor++];
      try {
        const raw = await getFileText(item.subtitleFileId);
        if (signal?.aborted) return;
        const cues = parseSubtitleCues(raw);
        const lines = compactCues(cues);
        if (lines.length > 0) {
          store.episodes[item.fileId] = {
            ...item,
            lines,
            indexedAt: Date.now(),
          };
          if (store.failures?.[item.fileId]) {
            delete store.failures[item.fileId];
          }
          dirtySinceSave++;
        } else {
          store.failures![item.fileId] = {
            ...item,
            kind: 'empty',
            reason: '字幕内容为空或格式暂不支持',
            failedAt: Date.now(),
          };
          dirtySinceSave++;
        }
      } catch (err) {
        if (signal?.aborted) return;
        const info = classifySubtitleError(err);
        store.failures![item.fileId] = {
          ...item,
          kind: info.kind,
          reason: info.reason,
          failedAt: Date.now(),
        };
        dirtySinceSave++;
      } finally {
        if (!signal?.aborted) {
          done++;
          const now = Date.now();
          if (dirtySinceSave >= 25 || (dirtySinceSave >= 5 && now - lastSavedAt >= 8000)) {
            dirtySinceSave = 0;
            lastSavedAt = now;
            await persistSubtitleIndex(store);
          }
          emit(true, item.episodeTitle);
        }
      }
    }
  });

  await Promise.all(workers);
  if (dirtySinceSave > 0) {
    await persistSubtitleIndex(store);
  }
  return emit(false, '');
}

/**
 * 搜台词空降名场面：同时检索「已索引全部 .zh.srt 台词」+「家庭高能名场面弹幕」
 */
export async function searchSubtitleAndMoments(params: {
  query: string;
  shows: Record<string, ShowData>;
  social: FamilySocialData;
  limit?: number;
}): Promise<{
  hits: SubtitleSearchHit[];
  totalMatched: number;
  indexedEpisodes: number;
  totalSubtitleEpisodes: number;
}> {
  const { query, shows, social, limit = 80 } = params;
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const store = await loadSubtitleIndex();
  const cands = collectSubtitleCandidates(shows);
  const totalSubtitleEpisodes = cands.length;

  let indexedEpisodes = 0;
  for (const c of cands) {
    if (isCandidateIndexed(store, c)) indexedEpisodes++;
  }

  if (tokens.length === 0) {
    return { hits: [], totalMatched: 0, indexedEpisodes, totalSubtitleEpisodes };
  }

  const hits: SubtitleSearchHit[] = [];
  let totalMatched = 0;

  // 1. 先检索家庭高能名场面弹幕（哪怕老片没外挂字幕也能瞬间搜到）
  const epLookup = new Map<string, { showTitle: string; seasonLabel: string; episodeTitle: string; date?: string }>();
  for (const show of Object.values(shows)) {
    const showTitle = getShowDisplayTitles(show.root.name, show.meta).primary;
    for (const season of show.seasons) {
      for (const ep of season.episodes) {
        epLookup.set(ep.fileId, {
          showTitle,
          seasonLabel: season.label,
          episodeTitle: ep.title,
          date: ep.date,
        });
      }
    }
  }

  for (const m of (social.moments || []) as EpisodeMoment[]) {
    if (m.deleted || !m.text) continue;
    const hay = `${m.text} ${m.tag || ''} ${m.author || ''}`.toLowerCase();
    if (!tokens.every((t) => hay.includes(t))) continue;
    const meta = epLookup.get(m.fileId);
    if (!meta) continue;
    totalMatched++;
    if (hits.length < limit) {
      hits.push({
        source: 'moment',
        fileId: m.fileId,
        rootId: m.rootId,
        seasonKey: m.seasonKey,
        showTitle: meta.showTitle,
        seasonLabel: meta.seasonLabel,
        episodeTitle: meta.episodeTitle,
        date: meta.date,
        timeSec: Math.max(0, Math.floor(m.timeSec) - 1),
        text: m.text,
        author: m.author,
      });
    }
  }

  // 2. 全文检索所有已缓存且仍在当前片库中的 .zh.srt 字幕行（每集最多返回前 4 条匹配防刷屏）
  const allIndexed = Object.values(store.episodes)
    .filter((ep) => epLookup.has(ep.fileId))
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  for (const ep of allIndexed) {
    let perEp = 0;
    for (const [sec, text] of ep.lines) {
      const low = text.toLowerCase();
      if (!tokens.every((t) => low.includes(t))) continue;
      totalMatched++;
      if (perEp < 4 && hits.length < limit) {
        perEp++;
        hits.push({
          source: 'subtitle',
          fileId: ep.fileId,
          rootId: ep.rootId,
          seasonKey: ep.seasonKey,
          showTitle: ep.showTitle,
          seasonLabel: ep.seasonLabel,
          episodeTitle: ep.episodeTitle,
          date: ep.date,
          timeSec: Math.max(0, sec - 1),
          text,
        });
      }
    }
  }

  return { hits, totalMatched, indexedEpisodes, totalSubtitleEpisodes };
}
