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

export interface SubtitleIndexStore {
  version: 1;
  updatedAt: number;
  episodes: Record<string, IndexedSubtitleEpisode>; // key = fileId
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
  currentTitle: string;
}

let memoryIndex: SubtitleIndexStore | null = null;
let loadingPromise: Promise<SubtitleIndexStore> | null = null;

function createEmptyStore(): SubtitleIndexStore {
  return { version: 1, updatedAt: 0, episodes: {} };
}

export async function loadSubtitleIndex(): Promise<SubtitleIndexStore> {
  if (memoryIndex) return memoryIndex;
  if (loadingPromise) return loadingPromise;
  loadingPromise = (async () => {
    try {
      const saved = await idbGet<SubtitleIndexStore>(SUB_INDEX_IDB_KEY);
      if (saved && saved.episodes && typeof saved.episodes === 'object') {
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

async function persistSubtitleIndex(store: SubtitleIndexStore): Promise<void> {
  store.updatedAt = Date.now();
  memoryIndex = store;
  await idbSet(SUB_INDEX_IDB_KEY, store);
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
  await persistSubtitleIndex(store);
}

export function collectSubtitleCandidates(shows: Record<string, ShowData>): Array<{
  fileId: string;
  rootId: string;
  seasonKey: string;
  subtitleFileId: string;
  showTitle: string;
  seasonLabel: string;
  episodeTitle: string;
  date?: string;
}> {
  const list: Array<{
    fileId: string;
    rootId: string;
    seasonKey: string;
    subtitleFileId: string;
    showTitle: string;
    seasonLabel: string;
    episodeTitle: string;
    date?: string;
  }> = [];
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

export async function getSubtitleIndexStats(shows: Record<string, ShowData>): Promise<{
  indexedEpisodes: number;
  totalSubtitleEpisodes: number;
  totalLines: number;
}> {
  const store = await loadSubtitleIndex();
  const cands = collectSubtitleCandidates(shows);
  let totalLines = 0;
  let indexedInLib = 0;
  const candIds = new Set(cands.map((c) => c.fileId));
  for (const ep of Object.values(store.episodes)) {
    totalLines += ep.lines?.length || 0;
    if (candIds.has(ep.fileId)) indexedInLib++;
  }
  return {
    indexedEpisodes: Math.max(indexedInLib, Object.keys(store.episodes).length),
    totalSubtitleEpisodes: cands.length,
    totalLines,
  };
}

/**
 * 增量构建全库台词索引（3 路并发拉取 .zh.srt，每 10 集自动断点落盘，支持随时取消）
 */
export async function buildSubtitleIndex(
  shows: Record<string, ShowData>,
  onProgress: (p: SubtitleBuildProgress) => void,
  signal?: AbortSignal
): Promise<SubtitleBuildProgress> {
  const store = await loadSubtitleIndex();
  const cands = collectSubtitleCandidates(shows);
  const missing = cands.filter((c) => {
    const ex = store.episodes[c.fileId];
    return !ex || ex.subtitleFileId !== c.subtitleFileId || !ex.lines?.length;
  });

  const countLines = () =>
    Object.values(store.episodes).reduce((sum, e) => sum + (e.lines?.length || 0), 0);

  let done = cands.length - missing.length;
  let failed = 0;
  let dirtySinceSave = 0;

  const emit = (running: boolean, currentTitle: string) => {
    const prog: SubtitleBuildProgress = {
      running,
      done,
      total: cands.length,
      indexedEpisodes: Object.keys(store.episodes).length,
      totalLines: countLines(),
      failed,
      currentTitle,
    };
    onProgress(prog);
    return prog;
  };

  if (missing.length === 0) {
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
          dirtySinceSave++;
        }
      } catch {
        failed++;
      } finally {
        done++;
        if (dirtySinceSave >= 10) {
          dirtySinceSave = 0;
          await persistSubtitleIndex(store);
        }
        emit(true, item.episodeTitle);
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
  const totalSubtitleEpisodes = collectSubtitleCandidates(shows).length;
  const indexedEpisodes = Object.keys(store.episodes).length;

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

  // 2. 全文检索所有已缓存的 .zh.srt 字幕行（每集最多返回前 4 条匹配防刷屏）
  const allIndexed = Object.values(store.episodes).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  for (const ep of allIndexed) {
    if (!shows[ep.rootId]) continue;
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
