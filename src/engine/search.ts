import type { Episode, LibraryRoot, Season, ShowData } from '../types';
import { getShowDisplayTitles } from './library';

export type SearchMode = 'fuzzy' | 'exact';

export interface ShowSearchHit {
  root: LibraryRoot;
  show?: ShowData;
  score: number;
  matchHint?: string;
}

export interface EpisodeSearchHit {
  show: ShowData;
  season: Season;
  episode: Episode;
  index: number; // 0-based index within season
  score: number;
}

const PUNCT_SPACE_RE = /[\s·•\-_.,，。、：:！!？?()（）【】[\]「」『』#—–~～/\\|'"“”‘’]+/g;

function toHalfWidthLower(s: string): string {
  if (!s) return '';
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 0x3000) {
      out += ' ';
    } else if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
    } else {
      out += s[i];
    }
  }
  return out.toLowerCase();
}

function compactNormalize(s: string): string {
  return toHalfWidthLower(s).replace(PUNCT_SPACE_RE, '');
}

/**
 * 判断有序子序列模糊匹配（如「侦探凶案」命中「名侦探第5话连环凶案中篇SP」、「dt」命中「Downtown」），
 * 返回 0（不匹配）或 30~52 分（字符间距越紧凑分越高）。
 */
function fuzzySubsequenceScore(haystack: string, needle: string): number {
  if (!needle || !haystack || needle.length > haystack.length) return 0;
  let hi = 0;
  let firstMatch = -1;
  let lastMatch = -1;
  let consecutiveBonus = 0;
  let prevIdx = -2;

  for (let ni = 0; ni < needle.length; ni++) {
    const ch = needle[ni];
    const found = haystack.indexOf(ch, hi);
    if (found < 0) return 0;
    if (firstMatch < 0) firstMatch = found;
    if (found === prevIdx + 1) consecutiveBonus += 2;
    prevIdx = found;
    lastMatch = found;
    hi = found + 1;
  }

  const span = Math.max(1, lastMatch - firstMatch + 1);
  const density = needle.length / span; // 1.0 = 完全紧挨
  return Math.min(55, Math.round(28 + density * 20 + Math.min(7, consecutiveBonus)));
}

/**
 * 文本匹配打分（0 表示不命中，分数越高越靠前）：
 * - exact：严格连续子串匹配（忽略大小写与全半角，不做跳字模糊）
 * - fuzzy：支持空格多词 AND 匹配、忽略标点匹配、跳字子序列模糊匹配；若用双引号包裹也自动按精确词处理
 */
export function matchTextScore(text: string | undefined | null, rawQuery: string, mode: SearchMode): number {
  const q = toHalfWidthLower(rawQuery).trim();
  if (!q || !text) return 0;
  const hay = toHalfWidthLower(text);

  if (mode === 'exact') {
    if (hay === q) return 100;
    if (hay.startsWith(q)) return 90;
    if (hay.includes(q)) return 75;
    return 0;
  }

  // 支持 "精确词" 语法
  const quotedMatch = q.match(/^"(.+)"$/) || q.match(/^“(.+)”$/);
  if (quotedMatch) {
    const inner = quotedMatch[1].trim();
    if (!inner) return 0;
    return hay.includes(inner) ? 85 : 0;
  }

  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 0;

  const compactHay = compactNormalize(hay);
  let total = 0;

  for (const tok of tokens) {
    if (hay === tok) {
      total += 100;
      continue;
    }
    if (hay.startsWith(tok)) {
      total += 90;
      continue;
    }
    if (hay.includes(tok)) {
      total += 78;
      continue;
    }
    const cTok = compactNormalize(tok);
    if (!cTok) continue;
    if (compactHay.includes(cTok)) {
      total += 66;
      continue;
    }
    const sub = fuzzySubsequenceScore(compactHay, cTok);
    if (sub > 0) {
      total += sub;
      continue;
    }
    // 任意关键词未命中则整体不匹配（AND 语义）
    return 0;
  }

  return Math.round(total / tokens.length);
}

function buildEpisodeSearchFields(ep: Episode, season: Season, idx: number, showPrimary?: string, showFolder?: string) {
  const epNum = `${idx + 1}`;
  const compactDate = ep.date ? ep.date.replace(/-/g, '') : '';
  const combined = [
    showPrimary || '',
    showFolder || '',
    season.label,
    `第${epNum}集`,
    `#${epNum}`,
    ep.title,
    ep.date || '',
    compactDate,
    ep.fileName,
    ep.plot || '',
  ]
    .filter(Boolean)
    .join(' ');
  return { compactDate, epNum, combined };
}

/**
 * 单个片源内跨全部分季搜索剧集
 */
export function searchShowEpisodes(
  show: ShowData | undefined,
  query: string,
  mode: SearchMode
): EpisodeSearchHit[] {
  const q = query.trim();
  if (!show || !q) return [];
  const hits: EpisodeSearchHit[] = [];

  for (const season of show.seasons) {
    for (let i = 0; i < season.episodes.length; i++) {
      const ep = season.episodes[i];
      const { compactDate, epNum, combined } = buildEpisodeSearchFields(ep, season, i);

      let best = Math.max(
        matchTextScore(ep.title, q, mode) * 1.15,
        matchTextScore(ep.fileName, q, mode),
        matchTextScore(ep.date, q, mode),
        matchTextScore(compactDate, q, mode),
        matchTextScore(`第${epNum}集`, q, mode),
        matchTextScore(season.label, q, mode) * 0.85,
        matchTextScore(ep.plot, q, mode) * 0.75
      );

      // 模糊模式下支持跨字段组合关键词（如「2026 名侦探」或「2025 12」）
      if (best === 0 && mode === 'fuzzy') {
        best = matchTextScore(combined, q, 'fuzzy') * 0.9;
      }

      if (best > 0) {
        hits.push({ show, season, episode: ep, index: i, score: best });
      }
    }
  }

  hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.season.sortKey !== a.season.sortKey) return b.season.sortKey - a.season.sortKey;
    return b.index - a.index;
  });
  return hits;
}

/**
 * 全片库搜索：同时检索全部影片/综艺与全部剧集
 */
export function searchLibrary(
  roots: LibraryRoot[],
  shows: Record<string, ShowData>,
  query: string,
  mode: SearchMode,
  maxEpisodes = 80
): { shows: ShowSearchHit[]; episodes: EpisodeSearchHit[]; totalEpisodes: number } {
  const q = query.trim();
  if (!q) return { shows: [], episodes: [], totalEpisodes: 0 };

  const showHits: ShowSearchHit[] = [];
  const episodeHits: EpisodeSearchHit[] = [];

  for (const root of roots) {
    const show = shows[root.id];
    const { primary, secondary } = getShowDisplayTitles(root.name, show?.meta);

    // 1. 匹配影片本身
    const sPrimary = matchTextScore(primary, q, mode) * 1.25;
    const sSecondary = matchTextScore(secondary, q, mode) * 1.15;
    const sFolder = matchTextScore(root.name, q, mode) * 1.1;
    const sOrig = matchTextScore(show?.meta.originalTitle, q, mode) * 1.05;
    const sYear = matchTextScore(show?.meta.year, q, mode) * 0.8;
    const sPlot = matchTextScore(show?.meta.plot, q, mode) * 0.65;

    let bestGenre = 0;
    let matchedGenre = '';
    for (const g of show?.meta.genres || []) {
      const sc = matchTextScore(g, q, mode) * 0.9;
      if (sc > bestGenre) {
        bestGenre = sc;
        matchedGenre = g;
      }
    }

    let bestActor = 0;
    let matchedActor = '';
    for (const a of show?.meta.actors || []) {
      const sc = Math.max(matchTextScore(a.name, q, mode), matchTextScore(a.originalName, q, mode)) * 0.95;
      if (sc > bestActor) {
        bestActor = sc;
        matchedActor = a.name;
      }
    }

    let bestShowScore = Math.max(sPrimary, sSecondary, sFolder, sOrig, sYear, sPlot, bestGenre, bestActor);
    let matchHint: string | undefined;
    if (bestShowScore > 0) {
      if (bestActor >= bestShowScore && matchedActor) matchHint = `成员：${matchedActor}`;
      else if (bestGenre >= bestShowScore && matchedGenre) matchHint = `类型：${matchedGenre}`;
      else if (sPlot >= bestShowScore && sPrimary === 0 && sSecondary === 0) matchHint = '简介命中';
    } else if (mode === 'fuzzy') {
      const combinedShow = [
        primary,
        secondary || '',
        root.name,
        show?.meta.originalTitle || '',
        show?.meta.year || '',
        ...(show?.meta.genres || []),
        ...(show?.meta.actors || []).map((a) => a.name),
      ]
        .filter(Boolean)
        .join(' ');
      bestShowScore = matchTextScore(combinedShow, q, 'fuzzy') * 0.85;
    }

    if (bestShowScore > 0) {
      showHits.push({ root, show, score: bestShowScore, matchHint });
    }

    // 2. 匹配该影片下的所有剧集
    if (show) {
      for (const season of show.seasons) {
        for (let i = 0; i < season.episodes.length; i++) {
          const ep = season.episodes[i];
          const { compactDate, epNum, combined } = buildEpisodeSearchFields(ep, season, i, primary, root.name);

          let epScore = Math.max(
            matchTextScore(ep.title, q, mode) * 1.15,
            matchTextScore(ep.fileName, q, mode),
            matchTextScore(ep.date, q, mode),
            matchTextScore(compactDate, q, mode),
            matchTextScore(`第${epNum}集`, q, mode),
            matchTextScore(ep.plot, q, mode) * 0.75
          );

          // 模糊模式下支持「节目名 + 关键词/年份」（如「人类观察 透明」「星期三 2026」）
          if (epScore === 0 && mode === 'fuzzy') {
            epScore = matchTextScore(combined, q, 'fuzzy') * 0.88;
          }

          if (epScore > 0) {
            episodeHits.push({ show, season, episode: ep, index: i, score: epScore });
          }
        }
      }
    }
  }

  showHits.sort((a, b) => b.score - a.score);
  episodeHits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.season.sortKey !== a.season.sortKey) return b.season.sortKey - a.season.sortKey;
    return b.index - a.index;
  });

  return {
    shows: showHits,
    episodes: episodeHits.slice(0, maxEpisodes),
    totalEpisodes: episodeHits.length,
  };
}
