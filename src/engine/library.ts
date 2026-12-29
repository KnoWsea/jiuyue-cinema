import type { Actor, CloudFile, CloudFolder, Episode, LibraryRoot, Season, ShowData, ShowMeta } from '../types';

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
  nfo: /^tvshow\.nfo$/i,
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

/** 收集一个季/分组目录下的视频文件（若该目录内直接无视频但包含下一层子目录如 1080P/正片，自动再下探 1 层） */
async function collectSeasonEpisodes(
  folderId: string,
  list: ListFn,
  isAuthErr: (e: unknown) => boolean
): Promise<Episode[]> {
  const r = await list(folderId);
  const direct = buildEpisodes(r.files);
  if (direct.length > 0) return sortEpisodes(direct);

  const subFolders = r.folders.filter((f) => !IGNORED_SUBFOLDER_RE.test(f.name));
  if (subFolders.length === 0) return [];
  const collected: Episode[] = [];
  for (const sf of subFolders) {
    try {
      const sr = await list(sf.id);
      collected.push(...buildEpisodes(sr.files));
    } catch (e) {
      if (isAuthErr(e)) throw e;
    }
  }
  return sortEpisodes(collected);
}

export async function scanShow(root: LibraryRoot, list: ListFn, readText: TextFn): Promise<ShowData> {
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

  const nfoFile = top.files.find((f) => META_NAMES.nfo.test(f.name));
  const durationsFile = top.files.find((f) => META_NAMES.durations.test(f.name));
  const posterFile = top.files.find((f) => META_NAMES.poster.test(f.name));
  const fanartFile = top.files.find((f) => META_NAMES.fanart.test(f.name));
  const logoFile = top.files.find((f) => META_NAMES.logo.test(f.name));

  const isAuthErr = (e: unknown) => e instanceof Error && e.name === 'SessionExpiredError';

  const nfoPromise = nfoFile
    ? readText(nfoFile.id)
        .then(parseShowNfo)
        .catch((e) => {
          if (isAuthErr(e)) throw e;
          return null;
        })
    : Promise.resolve(null);

  const durationsPromise = durationsFile
    ? readText(durationsFile.id)
        .then(parseDurationsJson)
        .catch((e) => {
          if (isAuthErr(e)) throw e;
          return { byId: {} as Record<string, number>, byName: {} as Record<string, number> };
        })
    : Promise.resolve({ byId: {} as Record<string, number>, byName: {} as Record<string, number> });

  const actorFolder = top.folders.find((f) => /^\.?actors$/i.test(f.name) || f.name === '演员');
  const actorFilesPromise = actorFolder
    ? list(actorFolder.id)
        .then((r) => r.files)
        .catch((e) => {
          if (isAuthErr(e)) throw e;
          return [] as CloudFile[];
        })
    : Promise.resolve([] as CloudFile[]);

  // 扫描全部非隐藏子目录：优先识别标准季名，其余含视频的普通子目录也自动保留为分组（不再静音丢弃）
  const childFolders = top.folders.filter((f) => !IGNORED_SUBFOLDER_RE.test(f.name));
  const seasonTargets = childFolders.map((f, idx) => {
    const det = detectSeason(f.name);
    return {
      f,
      isDetectedSeason: Boolean(det),
      label: det ? det.label : f.name,
      sortKey: det ? det.sortKey : 5000 + idx,
    };
  });

  const seasons: Season[] = [];
  let firstFatalErr: unknown = null;
  let seasonFailCount = 0;
  // 季文件夹并发扫描（限 3 个并发，避免触发风控）
  const queue = [...seasonTargets];
  const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
    while (queue.length) {
      if (firstFatalErr) return;
      const item = queue.shift()!;
      try {
        const eps = await collectSeasonEpisodes(item.f.id, list, isAuthErr);
        // 标准季目录即使暂空也保留；普通子目录仅在确实包含视频时加入，避免杂项资料目录混入
        if (eps.length > 0 || item.isDetectedSeason) {
          seasons.push({
            key: item.f.id,
            folderId: item.f.id,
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
        if (item.isDetectedSeason) {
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
  if (seasonTargets.length > 0 && seasonFailCount === seasonTargets.length) {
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

  const parsed = await nfoPromise;
  if (parsed) Object.assign(meta, parsed);

  const durMap = await durationsPromise;
  if (Object.keys(durMap.byId).length > 0 || Object.keys(durMap.byName).length > 0) {
    for (const s of seasons) {
      for (const ep of s.episodes) {
        const d = durMap.byId[ep.fileId] || durMap.byName[ep.fileName];
        if (d && d > 0) ep.duration = d;
      }
    }
  }

  const actorFiles = await actorFilesPromise;
  if (actorFiles.length) {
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
    fallbackImage: all.find((e) => e.thumbUrl)?.thumbUrl,
    seasons,
    episodeCount: all.length,
    scannedAt: Date.now(),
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

export const DEFAULT_BACKUP_FOLDER_NAME = '我的备份';

/**
 * 自动发现天翼云盘「/我的备份」下所有影视资源（免手选，最多向下递归 4 层）：
 * 1. 直接放视频的文件夹（/我的备份/片名/xxx.mp4）→ 独立影视
 * 2. 含季目录或刮削元数据（tvshow.nfo / poster.jpg）的文件夹 → 独立多季影视
 * 3. 多层分类目录（如 /我的备份/电影/片名/xxx.mp4 或 /我的备份/日剧/剧名/第1季/xxx.mp4）→ 自动穿透拆出里面的每部影视
 * 4. 直接散放在 /我的备份/ 根目录下的视频文件 → 自动归入「我的备份 · 单集影片」展示
 */
export async function discoverBackupVideoRoots(
  list: ListFn,
  rootFolderId = '-11',
  backupFolderName = DEFAULT_BACKUP_FOLDER_NAME
): Promise<LibraryRoot[]> {
  const top = await list(rootFolderId);
  const backup = top.folders.find((f) => f.name.trim() === backupFolderName);
  if (!backup) return [];

  const children = await list(backup.id);
  const found: LibraryRoot[] = [];
  const seenIds = new Set<string>();

  const listCache = new Map<string, { folders: CloudFolder[]; files: CloudFile[] }>();
  const cachedList = async (id: string) => {
    const hit = listCache.get(id);
    if (hit) return hit;
    const res = await list(id);
    listCache.set(id, res);
    return res;
  };

  // 递归判断目录树内（最多再探 maxDepth 层）是否包含至少一个视频文件
  const subtreeHasVideo = async (folderId: string, maxDepth: number): Promise<boolean> => {
    try {
      const c = await cachedList(folderId);
      if (c.files.some((f) => VIDEO_EXT.test(f.name))) return true;
      if (maxDepth <= 0) return false;
      for (const sf of c.folders) {
        if (IGNORED_SUBFOLDER_RE.test(sf.name)) continue;
        if (await subtreeHasVideo(sf.id, maxDepth - 1)) return true;
      }
    } catch {
      // ignore unreadable folder
    }
    return false;
  };

  const inspectFolder = async (folder: CloudFolder, parentPath: string, depth: number): Promise<void> => {
    if (seenIds.has(folder.id)) return;
    try {
      const content = await cachedList(folder.id);
      const curPath = `${parentPath}/${folder.name}`;
      const hasDirectVideo = content.files.some((f) => VIDEO_EXT.test(f.name));
      const hasShowMeta = content.files.some(
        (f) => META_NAMES.nfo.test(f.name) || META_NAMES.poster.test(f.name) || META_NAMES.fanart.test(f.name)
      );
      const subFolders = content.folders.filter((f) => !IGNORED_SUBFOLDER_RE.test(f.name));
      const hasSeasonSub = subFolders.some((f) => detectSeason(f.name) !== null);

      // 当前目录本身就是一部影视（直接有视频 / 有剧集元数据 / 下层是季目录）
      if (hasDirectVideo || hasShowMeta || hasSeasonSub) {
        if (hasDirectVideo || (await subtreeHasVideo(folder.id, 3))) {
          seenIds.add(folder.id);
          found.push({ id: folder.id, name: folder.name, path: curPath });
        }
        return;
      }

      // 否则视为分类父目录（例如「电影」「日剧」「综艺」等），向下穿透发现内部各部影视
      if (subFolders.length > 0 && depth < 3) {
        for (const sub of subFolders) {
          await inspectFolder(sub, curPath, depth + 1);
        }
      } else if (subFolders.length > 0 && (await subtreeHasVideo(folder.id, 2))) {
        seenIds.add(folder.id);
        found.push({ id: folder.id, name: folder.name, path: curPath });
      }
    } catch {
      // ignore unreadable folder
    }
  };

  const candidates = children.folders.filter((f) => !IGNORED_SUBFOLDER_RE.test(f.name));
  for (const folder of candidates) {
    await inspectFolder(folder, `/${backupFolderName}`, 0);
  }

  // 若 /我的备份 根目录直接散放了视频文件（未建子文件夹），单独归集展示，避免遗漏
  if (children.files.some((f) => VIDEO_EXT.test(f.name))) {
    const looseId = `${backup.id}${LOOSE_ROOT_SUFFIX}`;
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
