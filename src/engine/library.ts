import type {
  Actor,
  CloudFile,
  CloudFolder,
  Episode,
  LibraryRoot,
  PlaybackProgress,
  Season,
  ShowCategory,
  ShowCategoryOverride,
  ShowData,
  ShowMeta,
} from '../types';

export const VIDEO_EXT = /\.(mp4|m4v|mkv|mov|ts|m2ts|mts|webm|avi|flv|f4v|rmvb|rm|wmv|mpg|mpeg|vob|3gp|ogv)$/i;
const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;
const IGNORED_SUBFOLDER_RE = /^(\.|\.?actors$|演员$|字幕$|subtitles?$)/i;

// ---------------- 季文件夹识别 ----------------

const CN_NUM: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

export function chineseToNumber(s: string): number | null {
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (!/^[零〇一二两三四五六七八九十百]+$/.test(s)) return null;
  let total = 0;
  let current = 0;
  for (const ch of s) {
    if (ch === '百') {
      total += (current || 1) * 100;
      current = 0;
    } else if (ch === '十') {
      total += (current || 1) * 10;
      current = 0;
    } else {
      current = CN_NUM[ch] ?? 0;
    }
  }
  return total + current;
}

/** 识别“第X季 / S1 / S01 / Season 1 / 2022 年份 / 特别篇 / 正片 / 花絮等”，返回 { label, sortKey }；不是季文件夹返回 null */
export function detectSeason(folderName: string): { label: string; sortKey: number } | null {
  const name = folderName.trim();
  let m = name.match(/第\s*([0-9零〇一二两三四五六七八九十百]+)\s*季/);
  if (m) {
    const n = chineseToNumber(m[1]);
    if (n !== null) return { label: `第 ${n} 季`, sortKey: n };
  }
  m = name.match(/第\s*([0-9零〇一二两三四五六七八九十百]+)\s*部/);
  if (m) {
    const n = chineseToNumber(m[1]);
    if (n !== null) return { label: `第 ${n} 部`, sortKey: n };
  }
  m = name.match(/(?:^|[^a-z])s(?:eason)?\s*[._-]?\s*(\d{1,3})(?!\d)/i);
  if (m) {
    const n = parseInt(m[1], 10);
    return { label: `第 ${n} 季`, sortKey: n };
  }
  m = name.match(/^(19|20)\d{2}(?:\s*年)?$/);
  if (m) {
    const y = parseInt(name, 10);
    return { label: `${y}`, sortKey: y };
  }
  if (/^(specials?|特别篇|番外|SP)$/i.test(name)) return { label: '特别篇', sortKey: 0 };
  if (/^(正片|全集|合集|未删减|剧场版|OVA|OAD|特典|花絮|预告|国语|日语|粤语|原声|CD\s*\d+|Disc\s*\d+)$/i.test(name)) {
    return { label: name, sortKey: name === '正片' ? 1 : 9000 };
  }
  return null;
}

// ---------------- 日期与标题 ----------------

export function parseDate(name: string): string | undefined {
  let m = name.match(/(?:^|\D)((?:19|20)\d{2})[-._年]?(0[1-9]|1[0-2])[-._月]?(0[1-9]|[12]\d|3[01])(?:\D|$)/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = name.match(/(?:^|\D)(\d{2})[._-](0[1-9]|1[0-2])[._-](0[1-9]|[12]\d|3[01])(?:\D|$)/);
  if (m) return `20${m[1]}-${m[2]}-${m[3]}`;
  return undefined;
}

const DATE_TOKEN = /(?:^|[^\d])(?:(?:19|20)\d{2}[-._年]?(?:0[1-9]|1[0-2])[-._月]?(?:0[1-9]|[12]\d|3[01])日?|\d{2}[._-](?:0[1-9]|1[0-2])[._-](?:0[1-9]|[12]\d|3[01]))(?=$|[^\d])/g;
const NOISE = /(中文字幕|中字|简体中字|繁中|字幕版|硬字幕|无水印|1080[pP]|720[pP]|2160[pP]|4[kK]|HDTV|WEB-?DL|x26[45]|HEVC|AAC)/g;

/** 求同一季内文件名的公共前缀（如“人类观察_”），用于去掉重复的节目名 */
export function commonPrefix(names: string[]): string {
  if (names.length < 2) {
    const one = names[0] || '';
    const m = one.match(/^([^_\s]+)[_\s]/);
    return m ? m[0] : '';
  }
  let p = names[0];
  for (const n of names.slice(1)) {
    let i = 0;
    while (i < p.length && i < n.length && p[i] === n[i]) i++;
    p = p.slice(0, i);
    if (!p) break;
  }
  // 只在分隔符处截断，避免截掉半个词
  const cut = Math.max(p.lastIndexOf('_'), p.lastIndexOf(' '), p.lastIndexOf('.'), p.lastIndexOf('-'));
  return cut > 0 ? p.slice(0, cut + 1) : '';
}

export function cleanTitle(fileName: string, prefix: string): string {
  let t = fileName.replace(/\.[^.]+$/, '');
  if (prefix && t.startsWith(prefix)) t = t.slice(prefix.length);
  t = t.replace(DATE_TOKEN, ' ').replace(NOISE, ' ');
  t = t.replace(/[_.]+/g, ' ').replace(/\s*[-–—]\s*$/g, '').replace(/^\s*[-–—]\s*/g, '');
  t = t.replace(/\s{2,}/g, ' ').trim();
  return t;
}

function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, '');
}

const CJK_RE = /[\u4e00-\u9fff]/;
const LATIN_RE = /[a-zA-Z]/;

/**
 * 统一计算片库/详情页的主副标题：
 * - primary（上面加粗）：优先显示中文名（tvshow.nfo title -> 目录名）
 * - secondary（下面）：优先显示英文/目录原名（如 monitoring / damasareta / originalTitle），无则回退年份
 */
export function getShowDisplayTitles(
  rootName: string,
  meta?: ShowMeta
): { primary: string; secondary?: string } {
  const folder = (rootName || '').trim();
  const metaTitle = (meta?.title || '').trim();
  const origTitle = (meta?.originalTitle || '').trim();

  let primary = folder;
  if (metaTitle && CJK_RE.test(metaTitle)) {
    primary = metaTitle;
  } else if (folder && CJK_RE.test(folder)) {
    primary = folder;
  } else if (metaTitle) {
    primary = metaTitle;
  }

  const sameAsPrimary = (v: string) => !v || v.toLowerCase() === primary.toLowerCase();
  const candidates = [folder, origTitle, metaTitle].filter((v) => !sameAsPrimary(v));
  const secondary =
    candidates.find((v) => LATIN_RE.test(v)) ||
    candidates[0] ||
    (meta?.year ? meta.year.trim() : undefined) ||
    undefined;

  return { primary: primary || folder, secondary };
}

// ---------------- NFO 解析（Kodi / Emby 标准） ----------------

function textOf(el: Element | null | undefined): string | undefined {
  const v = el?.textContent?.trim();
  return v ? v : undefined;
}

export function parseShowNfo(xml: string): ShowMeta {
  const meta: ShowMeta = { genres: [], actors: [] };
  try {
    const clean = (xml || '').replace(/^\uFEFF/, '').trim();
    if (!clean) return meta;
    const doc = new DOMParser().parseFromString(clean, 'application/xml');
    const root = doc.documentElement;
    if (!root || root.nodeName === 'parsererror') return meta;

    // 使用直接子节点遍历，彻底规避老旧 Android WebView 在 XMLDocument 上对 :scope 选择器兼容差异
    const children = Array.from(root.children);
    const firstChild = (tag: string) =>
      children.find((el) => el.tagName.toLowerCase() === tag.toLowerCase());
    const childText = (parent: Element, tag: string) => {
      const el = Array.from(parent.children).find((c) => c.tagName.toLowerCase() === tag.toLowerCase());
      return textOf(el);
    };

    meta.mediaType = root.tagName.toLowerCase() === 'movie' ? 'movie' : 'tvshow';
    meta.title = textOf(firstChild('title'));
    meta.originalTitle = textOf(firstChild('originaltitle'));
    meta.plot = textOf(firstChild('plot')) || textOf(firstChild('outline'));
    meta.premiered = textOf(firstChild('premiered')) || textOf(firstChild('aired'));
    meta.year = textOf(firstChild('year'));
    meta.studio = textOf(firstChild('studio'));

    for (const el of children) {
      if (el.tagName.toLowerCase() === 'genre') {
        const v = textOf(el);
        if (v) meta.genres.push(v);
      }
    }

    const ratingsNode = firstChild('ratings');
    const ratings = ratingsNode
      ? Array.from(ratingsNode.children).filter((c) => c.tagName.toLowerCase() === 'rating')
      : [];
    const preferred =
      ratings.find((r) => /douban/i.test(r.getAttribute('name') || '')) ||
      ratings.find((r) => r.getAttribute('default') === 'true') ||
      ratings[0];
    if (preferred) {
      meta.rating = parseFloat(childText(preferred, 'value') || '') || undefined;
      meta.ratingSource = preferred.getAttribute('name') || undefined;
    } else {
      const r = parseFloat(textOf(firstChild('rating')) || '');
      if (r) meta.rating = r;
    }

    for (const a of children) {
      if (a.tagName.toLowerCase() !== 'actor') continue;
      const name = childText(a, 'name');
      if (!name) continue;
      const worksRaw = childText(a, 'works');
      const works = worksRaw
        ? worksRaw
            .split(/[/／、,，|]/)
            .map((w) => w.trim())
            .filter(Boolean)
        : undefined;
      meta.actors.push({
        name,
        originalName: childText(a, 'originalname') || childText(a, 'altname'),
        role: childText(a, 'role'),
        birthday: childText(a, 'birthday') || childText(a, 'born'),
        bio: childText(a, 'bio') || childText(a, 'biography') || childText(a, 'profile'),
        works,
        thumb: childText(a, 'thumb'),
      });
    }
  } catch {
    // ignore malformed nfo
  }
  return meta;
}

export function parseEpisodeNfo(xml: string): { title?: string; plot?: string; aired?: string } {
  try {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const root = doc.documentElement;
    return {
      title: textOf(root.querySelector(':scope > title')),
      plot: textOf(root.querySelector(':scope > plot')),
      aired: textOf(root.querySelector(':scope > aired')),
    };
  } catch {
    return {};
  }
}

// ---------------- 扫描节目目录 ----------------

export interface ListFn {
  (folderId: string): Promise<{ folders: CloudFolder[]; files: CloudFile[] }>;
}
export interface TextFn {
  (fileId: string): Promise<string>;
}

const HARDSUB_TAG_RE = /(中文字幕|双语字幕|简体中字|繁体中字|繁中|简中|中字|硬字幕|硬字|字幕版|熟肉|内嵌字幕|压制)/i;
const RAWSUB_TAG_RE = /(生肉|无字幕|软字幕|外挂字幕|(?:^|[^a-z])raw(?:[^a-z]|$))/i;
const SUBTITLE_EXT = /\.(srt|ass|vtt)$/i;
const SUB_LANG_SUFFIX_RE = /\.(zh-cn|zh-hans|zh-hant|zh|chs|cht|sc|tc|cn|ja|jp|en)$/i;

/**
 * 按文件名判断该视频是否已压制硬字幕：
 * - 文件名显式含「生肉 / 无字幕 / 软字幕 / 外挂字幕 / raw」→ 未压制（false）
 * - 文件名含「中文字幕 / 中字 / 硬字幕 / 熟肉 / 字幕版 / 压制」→ 已压制硬字幕（true）
 * - 其余无压制标记的视频（如有同名外挂字幕文件）→ 视为未压制原片（false）
 */
export function isLikelyHardsubVideo(fileName: string): boolean {
  if (RAWSUB_TAG_RE.test(fileName)) return false;
  return HARDSUB_TAG_RE.test(fileName);
}

/**
 * 决定打开播放页时是否自动加载并开启外挂字幕：
 * 仅当存在外挂字幕文件，且视频不是已压制硬字幕版本（即生肉/原片）时自动开启，避免双层重影。
 */
export function shouldAutoEnableSubtitle(fileName: string, subtitleFileId?: string): boolean {
  if (!subtitleFileId) return false;
  return !isLikelyHardsubVideo(fileName);
}

function normalizeMatchStem(name: string): string {
  return baseName(name)
    .replace(SUB_LANG_SUFFIX_RE, '')
    .replace(/[_\-\s]?(中文字幕|双语字幕|硬字幕|字幕版|熟肉|生肉|无字幕|软字幕|外挂字幕|raw)$/i, '')
    .trim()
    .toLowerCase();
}

function scoreSubtitleMatch(subName: string, videoBaseLower: string, videoNormStem: string): number {
  const subNoLang = baseName(subName).replace(SUB_LANG_SUFFIX_RE, '').trim().toLowerCase();
  const subNorm = normalizeMatchStem(subName);
  let score = 0;
  if (subNoLang === videoBaseLower) score = 100;
  else if (subNorm && subNorm === videoNormStem) score = 85;
  else if (videoNormStem && subNoLang.startsWith(videoNormStem)) score = 60;
  else return 0;

  // 同分优先中文外挂字幕（.zh/.chs/.sc/.srt）
  if (/\.(zh|zh-cn|zh-hans|chs|sc)\./i.test(subName)) score += 10;
  else if (/\.(cht|tc|zh-hant)\./i.test(subName)) score += 6;
  else if (/\.(ja|jp|en)\./i.test(subName)) score -= 8;
  return score;
}

function parseCloudDateMs(raw?: string): number | undefined {
  const s = (raw || '').trim();
  if (!s) return undefined;
  // 天翼云盘常见格式："2026-12-28 20:15:30" 或 ISO 字符串
  const normalized = s.indexOf('T') === -1 ? s.replace(' ', 'T') : s;
  const parsed = Date.parse(normalized);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  const m = s.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (m) {
    return new Date(
      parseInt(m[1], 10),
      parseInt(m[2], 10) - 1,
      parseInt(m[3], 10),
      parseInt(m[4] || '0', 10),
      parseInt(m[5] || '0', 10),
      parseInt(m[6] || '0', 10)
    ).getTime();
  }
  return undefined;
}

function buildEpisodes(files: CloudFile[]): Episode[] {
  const videos = files.filter((f) => VIDEO_EXT.test(f.name));
  const subFiles = files.filter((f) => SUBTITLE_EXT.test(f.name));
  const byBase = new Map<string, CloudFile[]>();
  for (const f of files) {
    if (VIDEO_EXT.test(f.name)) continue;
    const b = baseName(f.name).replace(/-(poster|thumb|fanart|landscape)$/i, '');
    const arr = byBase.get(b) || [];
    arr.push(f);
    byBase.set(b, arr);
  }
  const prefix = commonPrefix(videos.map((v) => v.name));
  return videos.map((v) => {
    const b = baseName(v.name);
    const bLower = b.toLowerCase();
    const vNorm = normalizeMatchStem(v.name);
    const side = byBase.get(b) || [];
    const imgs = side.filter((s) => IMAGE_EXT.test(s.name));
    // 优先横版同名图（xxx.jpg / xxx-thumb.jpg），其次 -poster
    const cover =
      imgs.find((s) => baseName(s.name) === b) ||
      imgs.find((s) => /-(thumb|landscape)$/i.test(baseName(s.name))) ||
      imgs.find((s) => /-poster$/i.test(baseName(s.name)));
    const nfo = side.find((s) => /\.nfo$/i.test(s.name));
    let sub: CloudFile | undefined;
    let bestSubScore = 0;
    for (const sf of subFiles) {
      const sc = scoreSubtitleMatch(sf.name, bLower, vNorm);
      if (sc > bestSubScore) {
        bestSubScore = sc;
        sub = sf;
      }
    }
    const date = parseDate(v.name);
    const addedAt = parseCloudDateMs(v.createDate) || parseCloudDateMs(v.lastOpTime);
    return {
      fileId: v.id,
      fileName: v.name,
      title: cleanTitle(v.name, prefix) || (date ?? baseName(v.name)),
      date,
      addedAt,
      size: v.size,
      thumbUrl: v.thumbUrl,
      coverFileId: cover?.id,
      nfoFileId: nfo?.id,
      subtitleFileId: sub?.id,
    };
  });
}

export function sortEpisodes(eps: Episode[]): Episode[] {
  return [...eps].sort((a, b) => {
    if (a.date && b.date && a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.date && !b.date) return -1;
    if (!a.date && b.date) return 1;
    return a.fileName.localeCompare(b.fileName, 'zh-CN', { numeric: true });
  });
}

const META_NAMES = {
  nfo: /^(tvshow|movie)\.nfo$/i,
  durations: /^durations\.json$/i,
  poster: /^(poster|folder|cover)\.(jpe?g|png|webp)$/i,
  fanart: /^(fanart|backdrop|background|banner)\.(jpe?g|png|webp)$/i,
  logo: /^(logo|clearlogo)\.(png|webp)$/i,
};

function parseDurationsJson(raw: string): { byId: Record<string, number>; byName: Record<string, number> } {
  const byId: Record<string, number> = {};
  const byName: Record<string, number> = {};
  try {
    const clean = (raw || '').replace(/^\uFEFF/, '').trim();
    if (!clean) return { byId, byName };
    const parsed = JSON.parse(clean);
    if (parsed && typeof parsed === 'object') {
      if (parsed.byId && typeof parsed.byId === 'object') {
        for (const [k, v] of Object.entries(parsed.byId)) {
          const n = Number(v);
          if (Number.isFinite(n) && n > 0) byId[String(k)] = Math.round(n);
        }
      }
      if (parsed.byName && typeof parsed.byName === 'object') {
        for (const [k, v] of Object.entries(parsed.byName)) {
          const n = Number(v);
          if (Number.isFinite(n) && n > 0) byName[String(k)] = Math.round(n);
        }
      }
      // 兼容扁平映射 { "xxx.mp4": 5400 } 或 { "fileId": 5400 }
      for (const [k, v] of Object.entries(parsed)) {
        if (k === 'byId' || k === 'byName') continue;
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) {
          if (/^\d{10,}$/.test(k)) byId[k] = Math.round(n);
          else byName[k] = Math.round(n);
        }
      }
    }
  } catch {
    // ignore malformed durations.json
  }
  return { byId, byName };
}

export const LOOSE_ROOT_SUFFIX = '::loose';

export type ListResult = { folders: CloudFolder[]; files: CloudFile[] };

/**
 * 为一次片库刷新周期创建「全局限流 + 内存去重缓存」的列目录包装函数：
 * - discoverBackupVideoRoots 与各剧集 scanShow 共享同一缓存，彻底消除对同一目录的重复请求；
 * - 全局并发上限（默认 6 路，匹配 Android 原生线程池与 Windows HTTP/2 连接池）防止触发云盘风控。
 */
export function createCachedListFn(
  rawList: ListFn,
  maxConcurrency = 6,
  seedCache?: Map<string, ListResult>
): { list: ListFn; cache: Map<string, ListResult> } {
  const cache = seedCache || new Map<string, ListResult>();
  const inFlight = new Map<string, Promise<ListResult>>();
  const limit = Math.max(1, maxConcurrency);
  let active = 0;
  const waitQueue: Array<() => void> = [];

  const runLimited = <T,>(fn: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const start = () => {
        active++;
        fn()
          .then(resolve, reject)
          .finally(() => {
            active--;
            const next = waitQueue.shift();
            if (next) next();
          });
      };
      if (active < limit) start();
      else waitQueue.push(start);
    });

  const list: ListFn = (folderId: string) => {
    const hit = cache.get(folderId);
    if (hit) return Promise.resolve(hit);
    const pending = inFlight.get(folderId);
    if (pending) return pending;
    const p = runLimited(() => rawList(folderId))
      .then((res) => {
        cache.set(folderId, res);
        return res;
      })
      .finally(() => {
        if (inFlight.get(folderId) === p) inFlight.delete(folderId);
      });
    inFlight.set(folderId, p);
    return p;
  };

  return { list, cache };
}

function makeFileSig(f?: CloudFile): string | undefined {
  if (!f) return undefined;
  if (!f.md5 && !f.lastOpTime && !f.size) return undefined;
  return `${f.id}|${f.md5 || ''}|${f.size || 0}|${f.lastOpTime || ''}`;
}

function makeFolderSig(f?: CloudFolder): string | undefined {
  if (!f || !f.lastOpTime) return undefined;
  return `${f.id}|${f.lastOpTime}|${f.fileCount ?? ''}`;
}

/** 收集一个季/分组目录下的视频文件（若该目录内直接无视频但包含下一层子目录如 1080P/正片，自动再下探 1 层） */
async function collectSeasonEpisodes(
  folderId: string,
  list: ListFn,
  isAuthErr: (e: unknown) => boolean
): Promise<{ episodes: Episode[]; hasNestedSubfolders: boolean }> {
  const r = await list(folderId);
  const direct = buildEpisodes(r.files);
  const subFolders = r.folders.filter((f) => !IGNORED_SUBFOLDER_RE.test(f.name));
  if (direct.length > 0) {
    return { episodes: sortEpisodes(direct), hasNestedSubfolders: subFolders.length > 0 };
  }
  if (subFolders.length === 0) return { episodes: [], hasNestedSubfolders: false };

  const collected: Episode[] = [];
  await Promise.all(
    subFolders.map(async (sf) => {
      try {
        const sr = await list(sf.id);
        collected.push(...buildEpisodes(sr.files));
      } catch (e) {
        if (isAuthErr(e)) throw e;
      }
    })
  );
  return { episodes: sortEpisodes(collected), hasNestedSubfolders: true };
}

export interface ScanShowOptions {
  /** 上一次扫描的缓存结果：传入后对未变动的历史年份目录、tvshow.nfo、durations.json、.actors 自动增量跳过 */
  previous?: ShowData;
  /** 手动强制全量重扫（忽略增量签名，全部重新拉取） */
  forceFull?: boolean;
  /** 单部片库内分季扫描并发度（配合共享限流器默认 6） */
  maxConcurrency?: number;
}

export async function scanShow(
  root: LibraryRoot,
  list: ListFn,
  readText: TextFn,
  options: ScanShowOptions = {}
): Promise<ShowData> {
  const { previous, forceFull = false, maxConcurrency = 6 } = options;
  const isLooseRoot = root.id.endsWith(LOOSE_ROOT_SUFFIX);
  const actualFolderId = isLooseRoot ? root.id.slice(0, -LOOSE_ROOT_SUFFIX.length) : root.id;
  const top = await list(actualFolderId);
  const meta: ShowMeta = { genres: [], actors: [] };

  if (isLooseRoot) {
    const looseEps = sortEpisodes(buildEpisodes(top.files));
    const seasons: Season[] = looseEps.length
      ? [{ key: 'loose', folderId: actualFolderId, label: '全部', sortKey: 1, episodes: looseEps }]
      : [];
    return {
      root,
      meta,
      fallbackImage: looseEps.find((e) => e.thumbUrl)?.thumbUrl,
      seasons,
      episodeCount: looseEps.length,
      scannedAt: Date.now(),
    };
  }

  const directVideos = top.files.filter((f) => VIDEO_EXT.test(f.name));
  let nfoFile = top.files.find((f) => META_NAMES.nfo.test(f.name));
  if (!nfoFile && directVideos.length === 1) {
    const vidBase = baseName(directVideos[0].name).toLowerCase();
    nfoFile = top.files.find((f) => /\.nfo$/i.test(f.name) && baseName(f.name).toLowerCase() === vidBase);
  }
  const durationsFile = top.files.find((f) => META_NAMES.durations.test(f.name));
  const posterFile = top.files.find((f) => META_NAMES.poster.test(f.name));
  const fanartFile = top.files.find((f) => META_NAMES.fanart.test(f.name));
  const logoFile = top.files.find((f) => META_NAMES.logo.test(f.name));
  const actorFolder = top.folders.find((f) => /^\.?actors$/i.test(f.name) || f.name === '演员');

  const nfoSig = makeFileSig(nfoFile);
  const durationsSig = makeFileSig(durationsFile);
  const actorsSig = makeFolderSig(actorFolder);

  const canReuseNfo =
    !forceFull &&
    Boolean(previous) &&
    (nfoFile
      ? Boolean(nfoSig) &&
        previous!.scanSig?.nfoSig === nfoSig &&
        Boolean(previous!.meta.title || previous!.meta.plot || previous!.meta.actors.length > 0)
      : !previous!.scanSig?.nfoSig);

  const canReuseDurations =
    !forceFull &&
    Boolean(previous) &&
    (durationsFile
      ? Boolean(durationsSig) && previous!.scanSig?.durationsSig === durationsSig
      : !previous!.scanSig?.durationsSig);

  const canReuseActors =
    !forceFull &&
    Boolean(previous) &&
    canReuseNfo &&
    (actorFolder
      ? Boolean(actorsSig) &&
        previous!.scanSig?.actorsSig === actorsSig &&
        (previous!.meta.actors.length === 0 || previous!.meta.actors.some((a) => Boolean(a.thumbFileId)))
      : !previous!.scanSig?.actorsSig);

  const isAuthErr = (e: unknown) => e instanceof Error && e.name === 'SessionExpiredError';

  const nfoPromise =
    !canReuseNfo && nfoFile
      ? readText(nfoFile.id)
          .then(parseShowNfo)
          .catch((e) => {
            if (isAuthErr(e)) throw e;
            return null;
          })
      : Promise.resolve(null);

  const durationsPromise =
    !canReuseDurations && durationsFile
      ? readText(durationsFile.id)
          .then(parseDurationsJson)
          .catch((e) => {
            if (isAuthErr(e)) throw e;
            return { byId: {} as Record<string, number>, byName: {} as Record<string, number> };
          })
      : Promise.resolve(null);

  const actorFilesPromise =
    !canReuseActors && actorFolder
      ? list(actorFolder.id)
          .then((r) => r.files)
          .catch((e) => {
            if (isAuthErr(e)) throw e;
            return [] as CloudFile[];
          })
      : Promise.resolve(null);

  // 扫描全部非隐藏子目录：优先识别标准季名，其余含视频的普通子目录也自动保留为分组（不再静音丢弃）
  const childFolders = top.folders.filter((f) => !IGNORED_SUBFOLDER_RE.test(f.name));
  const seasonTargets = childFolders.map((f, idx) => {
    const det = detectSeason(f.name);
    return {
      f,
      isDetectedSeason: Boolean(det),
      label: det ? det.label : f.name,
      sortKey: det ? det.sortKey : 5000 + idx,
      folderSig: makeFolderSig(f),
    };
  });

  const prevSeasonByFolderId = new Map<string, Season>();
  if (previous) {
    for (const s of previous.seasons) {
      if (s.folderId) prevSeasonByFolderId.set(s.folderId, s);
    }
  }

  let newestSortKey = -1;
  for (const t of seasonTargets) {
    if (t.isDetectedSeason && t.sortKey > newestSortKey) newestSortKey = t.sortKey;
  }
  const currentYear = new Date().getFullYear();

  const seasons: Season[] = [];
  const toFetch: typeof seasonTargets = [];

  for (const item of seasonTargets) {
    const isActiveSeason =
      item.isDetectedSeason && (item.sortKey === newestSortKey || item.sortKey >= currentYear);
    const prevSeason = prevSeasonByFolderId.get(item.f.id);
    const canReuseSeason =
      !forceFull &&
      !isActiveSeason &&
      Boolean(item.folderSig) &&
      Boolean(prevSeason) &&
      prevSeason!.folderSig === item.folderSig &&
      !prevSeason!.hasNestedSubfolders &&
      prevSeason!.episodes.length > 0;

    if (canReuseSeason && prevSeason) {
      seasons.push({
        ...prevSeason,
        label: item.label,
        sortKey: item.sortKey,
        folderSig: item.folderSig,
      });
    } else {
      toFetch.push(item);
    }
  }

  let firstFatalErr: unknown = null;
  let seasonFailCount = 0;
  // 仅对有变动或最新活跃年份的季目录发起网络请求（共享限流器统一控制并发）
  const queue = [...toFetch];
  const workers = Array.from({ length: Math.min(maxConcurrency, queue.length) }, async () => {
    while (queue.length) {
      if (firstFatalErr) return;
      const item = queue.shift()!;
      try {
        const { episodes: eps, hasNestedSubfolders } = await collectSeasonEpisodes(item.f.id, list, isAuthErr);
        // 标准季目录即使暂空也保留；普通子目录仅在确实包含视频时加入，避免杂项资料目录混入
        if (eps.length > 0 || item.isDetectedSeason) {
          seasons.push({
            key: item.f.id,
            folderId: item.f.id,
            folderSig: item.folderSig,
            hasNestedSubfolders,
            label: item.label,
            sortKey: item.sortKey,
            episodes: eps,
          });
        }
      } catch (e) {
        if (isAuthErr(e)) {
          firstFatalErr = e;
          return;
        }
        seasonFailCount++;
        const fallbackPrev = prevSeasonByFolderId.get(item.f.id);
        if (fallbackPrev && fallbackPrev.episodes.length > 0) {
          seasons.push(fallbackPrev);
        } else if (item.isDetectedSeason) {
          seasons.push({
            key: item.f.id,
            folderId: item.f.id,
            label: item.label,
            sortKey: item.sortKey,
            episodes: [],
          });
        }
      }
    }
  });
  await Promise.all(workers);
  if (firstFatalErr) throw firstFatalErr;
  if (toFetch.length > 0 && seasons.every((s) => s.episodes.length === 0) && seasonFailCount === toFetch.length) {
    throw new Error('分季目录拉取失败，请检查网络或重新登录天翼云盘');
  }

  const rootEpisodes = sortEpisodes(buildEpisodes(top.files));
  if (rootEpisodes.length) {
    seasons.push({
      key: 'root',
      folderId: root.id,
      label: seasons.length ? '未分季' : '全部',
      sortKey: seasons.length ? 9999 : 1,
      episodes: rootEpisodes,
    });
  }
  seasons.sort((a, b) => a.sortKey - b.sortKey);

  if (canReuseNfo && previous) {
    Object.assign(meta, {
      ...previous.meta,
      genres: [...(previous.meta.genres || [])],
      actors: (previous.meta.actors || []).map((a) => ({ ...a })),
    });
  } else {
    const parsed = await nfoPromise;
    if (parsed) Object.assign(meta, parsed);
  }

  const durMap = await durationsPromise;
  if (durMap && (Object.keys(durMap.byId).length > 0 || Object.keys(durMap.byName).length > 0)) {
    for (const s of seasons) {
      for (const ep of s.episodes) {
        const d = durMap.byId[ep.fileId] || durMap.byName[ep.fileName];
        if (d && d > 0) ep.duration = d;
      }
    }
  }

  const actorFiles = await actorFilesPromise;
  if (actorFiles && actorFiles.length) {
    const imgFiles = actorFiles.filter((f) => IMAGE_EXT.test(f.name));
    const byName = new Map(imgFiles.map((f) => [baseName(f.name).replace(/_/g, ' '), f]));
    const byFileNameLower = new Map(imgFiles.map((f) => [f.name.toLowerCase(), f]));
    const byBaseLower = new Map(imgFiles.map((f) => [baseName(f.name).toLowerCase(), f]));
    meta.actors = meta.actors.map((a: Actor) => {
      let f = byName.get(a.name) || byName.get(a.name.replace(/\s+/g, ' '));
      let thumb = a.thumb;
      if (thumb && !/^https?:\/\//i.test(thumb)) {
        // 支持 NFO <thumb> 填写 .actors 目录内的英文/别名文件名（规避网盘中文文件名误判敏感词）
        if (!f) {
          const leaf = thumb.replace(/\\/g, '/').split('/').pop()?.trim().toLowerCase() || '';
          if (leaf) {
            f = byFileNameLower.get(leaf) || byBaseLower.get(baseName(leaf));
          }
        }
        thumb = undefined;
      }
      return f ? { ...a, thumb, thumbFileId: f.id } : { ...a, thumb };
    });
    // NFO 没写演员时，直接用 .actors 目录里的照片
    if (!meta.actors.length) {
      meta.actors = Array.from(byName.entries()).map(([name, f]) => ({ name, thumbFileId: f.id }));
    }
  }

  const all = seasons.flatMap((s) => s.episodes);
  return {
    root,
    meta,
    posterFileId: posterFile?.id,
    fanartFileId: fanartFile?.id,
    logoFileId: logoFile?.id,
    fallbackImage: all.find((e) => e.thumbUrl)?.thumbUrl || previous?.fallbackImage,
    seasons,
    episodeCount: all.length,
    scannedAt: Date.now(),
    scanSig: {
      nfoSig,
      durationsSig,
      actorsSig,
    },
  };
}

export function findEpisode(show: ShowData, seasonKey: string, fileId: string): { season: Season; index: number } | null {
  const season = show.seasons.find((s) => s.key === seasonKey) || show.seasons.find((s) => s.episodes.some((e) => e.fileId === fileId));
  if (!season) return null;
  const index = season.episodes.findIndex((e) => e.fileId === fileId);
  return index >= 0 ? { season, index } : null;
}

/** 播放进度 >= 95% 即视为已看完 */
export function isEpisodeWatched(prog?: { finished?: boolean; position: number; duration: number } | null): boolean {
  if (!prog) return false;
  if (prog.finished) return true;
  return prog.duration > 60 && prog.position / prog.duration >= 0.95;
}

// ---------------- 影片品类自动归类（目录结构 + NFO + 结构兜底 + 人工覆盖） ----------------

export interface ShowCategoryOption {
  id: ShowCategory;
  label: string;
}

export const SHOW_CATEGORIES: ShowCategoryOption[] = [
  { id: 'variety', label: '综艺' },
  { id: 'movie', label: '电影' },
  { id: 'drama', label: '剧集' },
  { id: 'anime', label: '动漫' },
  { id: 'documentary', label: '纪录片' },
  { id: 'other', label: '其他' },
];

const CATEGORY_LABEL_MAP: Record<ShowCategory, string> = {
  variety: '综艺',
  movie: '电影',
  drama: '剧集',
  anime: '动漫',
  documentary: '纪录片',
  other: '其他',
};

export function getShowCategoryLabel(cat: ShowCategory): string {
  return CATEGORY_LABEL_MAP[cat] || '其他';
}

const PATH_MOVIE_RE = /(电影|影片|影院|剧场版|movies?|films?|cinema)/i;
const PATH_VARIETY_RE = /(综艺|真人秀|脱口秀|日综|韩综|美综|variety|reality)/i;
const PATH_DRAMA_RE = /(剧集|电视剧|连续剧|日剧|美剧|韩剧|英剧|国产剧|陆剧|港剧|台剧|网剧|drama|series|tv\s*shows?)/i;
const PATH_ANIME_RE = /(动漫|动画|番剧|国漫|日漫|anime|animation|cartoon)/i;
const PATH_DOC_RE = /(纪录片|记录片|纪录|documentar)/i;

const KNOWN_VARIETY_NAME_RE =
  /^(monitoring|suiyoubi|dokkiri_?gp|itteq|getsuyou|kakuzuke|tosochu|damasareta)$/i;
const KNOWN_VARIETY_TITLE_RE =
  /(人类观察|星期三的\s*downtown|水曜日のダウンタウン|整人\s*gp|世界尽头\s*q|月曜夜未央|艺人等级鉴定|全员逃走中|整人大赏|绝对不准笑|男女纠察队)/i;

function matchCategoryByText(text: string): ShowCategory | null {
  if (!text) return null;
  if (PATH_VARIETY_RE.test(text)) return 'variety';
  if (PATH_DOC_RE.test(text)) return 'documentary';
  if (PATH_ANIME_RE.test(text)) return 'anime';
  if (PATH_MOVIE_RE.test(text)) return 'movie';
  if (PATH_DRAMA_RE.test(text)) return 'drama';
  return null;
}

/**
 * 自动推断单部影视所属品类（不含手动覆盖）：
 * 1. 云盘父目录名（如 /我的备份/电影/星际穿越、/我的备份/日剧/重启人生）
 * 2. 内置常见综艺目录/标题快速识别（兼容平铺在 /我的备份/ 下的历史综艺）
 * 3. NFO 根节点 <movie> 标记与 <genre> 标签
 * 4. 文件数与季目录结构兜底（单视频长片自动归入电影）
 */
export function inferShowCategoryAuto(root: LibraryRoot, show?: ShowData): ShowCategory {
  // 1. 检查云盘父目录段（忽略 /我的备份 与最末级影片自身目录）
  const segs = (root.path || '')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  const parentSegs = segs.slice(0, Math.max(0, segs.length - 1)).filter((s) => s !== DEFAULT_BACKUP_FOLDER_NAME);
  for (let i = parentSegs.length - 1; i >= 0; i--) {
    const matched = matchCategoryByText(parentSegs[i]);
    if (matched) return matched;
  }

  // 2. 兼容现有平铺目录的经典日综
  const nameRaw = (root.name || '').trim();
  const titleRaw = (show?.meta?.title || '').trim();
  if (KNOWN_VARIETY_NAME_RE.test(nameRaw) || KNOWN_VARIETY_TITLE_RE.test(nameRaw) || KNOWN_VARIETY_TITLE_RE.test(titleRaw)) {
    return 'variety';
  }

  // 3. NFO 元数据判断
  if (show?.meta?.mediaType === 'movie') return 'movie';
  const genresJoined = (show?.meta?.genres || []).join(' ');
  const byGenre = matchCategoryByText(genresJoined);
  if (byGenre) return byGenre;

  // 4. 目录自身名称提示
  if (/(电影|剧场版|movie|film)/i.test(nameRaw) || /(电影|剧场版)/i.test(titleRaw)) {
    return 'movie';
  }
  if (/(纪录片|记录片)/i.test(nameRaw) || /(纪录片|记录片)/i.test(titleRaw)) {
    return 'documentary';
  }

  // 5. 结构兜底：单集独立长片（>= 45 分钟或 >= 500 MB 且无剧集编号特征）视为电影
  if (show && show.episodeCount === 1 && show.seasons.length <= 1) {
    const ep = show.seasons[0]?.episodes[0];
    const looksLikeEpisode = ep ? /(?:s\d{1,2}e\d{1,3}|第\s*\d+\s*[集话期]|ep?\s*\d{2,}|\d{8})/i.test(ep.fileName) : false;
    const isLongOrLarge = Boolean(ep && ((ep.duration || 0) >= 2700 || (ep.size || 0) >= 500 * 1024 * 1024));
    if (isLongOrLarge && !looksLikeEpisode) return 'movie';
  }

  // 多季或年份季（2020..2027）且含喜剧/搞笑等倾向综艺或剧集
  if (show && show.episodeCount > 1) {
    const allYearSeasons =
      show.seasons.length >= 2 && show.seasons.every((s) => /^(19|20)\d{2}$/.test(s.label.trim()));
    if (allYearSeasons && /(喜剧|搞笑|脱口|娱乐|comedy)/i.test(genresJoined)) {
      return 'variety';
    }
    return 'drama';
  }

  return 'other';
}

export function resolveShowCategory(
  root: LibraryRoot,
  show?: ShowData,
  overrides?: Record<string, ShowCategoryOverride>
): ShowCategory {
  const ov = overrides?.[root.id]?.category;
  if (ov && ov in CATEGORY_LABEL_MAP) return ov;
  return inferShowCategoryAuto(root, show);
}

/** 计算某部片源的“最近活跃/更新时间戳”，供分类页「最近更新」排序 */
export function getShowLatestActivityTs(show?: ShowData): number {
  if (!show) return 0;
  let best = 0;
  for (const s of show.seasons) {
    for (const ep of s.episodes) {
      if (ep.addedAt && ep.addedAt > best) best = ep.addedAt;
      if (ep.date) {
        const ts = Date.parse(`${ep.date}T00:00:00Z`);
        if (Number.isFinite(ts) && ts > best) best = ts;
      }
    }
  }
  return best || show.scannedAt || 0;
}

/** 判断某部片源是否还有未看完的剧集（用于分类页「仅看未看」筛选） */
export function isShowUnwatched(
  show: ShowData | undefined,
  progressMap: Record<string, PlaybackProgress>
): boolean {
  if (!show || show.episodeCount <= 0) return true;
  for (const s of show.seasons) {
    for (const ep of s.episodes) {
      if (!isEpisodeWatched(progressMap[ep.fileId])) return true;
    }
  }
  return false;
}

export const DEFAULT_BACKUP_FOLDER_NAME = '我的备份';

export interface DiscoverRootsOptions {
  /** 已缓存的「/我的备份」文件夹 ID：直接列目录，省去一次顶层 -11 往返 */
  knownBackupFolderId?: string;
  /** 回调保存发现到的「/我的备份」文件夹 ID */
  onBackupFolderId?: (id: string) => void;
  /** 已有片库缓存：已确认有视频的影视目录免再探子目录 */
  previousShows?: Record<string, ShowData>;
}

/**
 * 自动发现天翼云盘「/我的备份」下所有影视资源（并发探测 + 缓存复用，最多向下递归 4 层）：
 * 1. 直接放视频的文件夹（/我的备份/片名/xxx.mp4）→ 独立影视
 * 2. 含季目录或刮削元数据（tvshow.nfo / poster.jpg）的文件夹 → 独立多季影视
 * 3. 多层分类目录（如 /我的备份/电影/片名/xxx.mp4 或 /我的备份/日剧/剧名/第1季/xxx.mp4）→ 自动穿透拆出里面的每部影视
 * 4. 直接散放在 /我的备份/ 根目录下的视频文件 → 自动归入「我的备份 · 单集影片」展示
 */
export async function discoverBackupVideoRoots(
  list: ListFn,
  rootFolderId = '-11',
  backupFolderName = DEFAULT_BACKUP_FOLDER_NAME,
  options: DiscoverRootsOptions = {}
): Promise<LibraryRoot[]> {
  let backupId = options.knownBackupFolderId?.trim() || '';
  let children: ListResult | null = null;

  if (backupId) {
    try {
      const direct = await list(backupId);
      if (direct.folders.length > 0 || direct.files.length > 0) {
        children = direct;
      }
    } catch (e) {
      if (e instanceof Error && e.name === 'SessionExpiredError') throw e;
      backupId = '';
    }
  }

  if (!children) {
    const top = await list(rootFolderId);
    const backup = top.folders.find((f) => f.name.trim() === backupFolderName);
    if (!backup) return [];
    backupId = backup.id;
    children = await list(backup.id);
  }
  if (backupId) options.onBackupFolderId?.(backupId);

  const prevShows = options.previousShows || {};

  // 递归判断目录树内（最多再探 maxDepth 层）是否包含至少一个视频文件；优先探测最新年份以最大化缓存复用
  const subtreeHasVideo = async (folderId: string, maxDepth: number): Promise<boolean> => {
    try {
      const c = await list(folderId);
      if (c.files.some((f) => VIDEO_EXT.test(f.name))) return true;
      if (maxDepth <= 0) return false;
      const validSubs = c.folders.filter((sf) => !IGNORED_SUBFOLDER_RE.test(sf.name));
      for (let i = validSubs.length - 1; i >= 0; i--) {
        if (await subtreeHasVideo(validSubs[i].id, maxDepth - 1)) return true;
      }
    } catch (e) {
      if (e instanceof Error && e.name === 'SessionExpiredError') throw e;
    }
    return false;
  };

  const inspectFolder = async (folder: CloudFolder, parentPath: string, depth: number): Promise<LibraryRoot[]> => {
    try {
      const content = await list(folder.id);
      const curPath = `${parentPath}/${folder.name}`;
      const hasDirectVideo = content.files.some((f) => VIDEO_EXT.test(f.name));
      const hasShowMeta = content.files.some(
        (f) => META_NAMES.nfo.test(f.name) || META_NAMES.poster.test(f.name) || META_NAMES.fanart.test(f.name)
      );
      const subFolders = content.folders.filter((f) => !IGNORED_SUBFOLDER_RE.test(f.name));
      const hasSeasonSub = subFolders.some((f) => detectSeason(f.name) !== null);

      // 当前目录本身就是一部影视（直接有视频 / 有剧集元数据 / 下层是季目录）
      if (hasDirectVideo || hasShowMeta || hasSeasonSub) {
        const knownHasVideo = (prevShows[folder.id]?.episodeCount || 0) > 0;
        if (hasDirectVideo || knownHasVideo || (await subtreeHasVideo(folder.id, 3))) {
          return [{ id: folder.id, name: folder.name, path: curPath }];
        }
        return [];
      }

      // 否则视为分类父目录（例如「电影」「日剧」「综艺」等），并发向下穿透发现内部各部影视
      if (subFolders.length > 0 && depth < 3) {
        const nested = await Promise.all(subFolders.map((sub) => inspectFolder(sub, curPath, depth + 1)));
        return nested.flat();
      } else if (subFolders.length > 0 && (await subtreeHasVideo(folder.id, 2))) {
        return [{ id: folder.id, name: folder.name, path: curPath }];
      }
    } catch (e) {
      if (e instanceof Error && e.name === 'SessionExpiredError') throw e;
    }
    return [];
  };

  const candidates = children.folders.filter((f) => !IGNORED_SUBFOLDER_RE.test(f.name));
  const perCandidate = await Promise.all(
    candidates.map((folder) => inspectFolder(folder, `/${backupFolderName}`, 0))
  );

  const found: LibraryRoot[] = [];
  const seenIds = new Set<string>();
  for (const listRes of perCandidate) {
    for (const item of listRes) {
      if (!seenIds.has(item.id)) {
        seenIds.add(item.id);
        found.push(item);
      }
    }
  }

  // 若 /我的备份 根目录直接散放了视频文件（未建子文件夹），单独归集展示，避免遗漏
  if (children.files.some((f) => VIDEO_EXT.test(f.name))) {
    const looseId = `${backupId}${LOOSE_ROOT_SUFFIX}`;
    if (!seenIds.has(looseId)) {
      seenIds.add(looseId);
      found.push({
        id: looseId,
        name: `${backupFolderName} · 单集影片`,
        path: `/${backupFolderName}`,
      });
    }
  }

  return found;
}
