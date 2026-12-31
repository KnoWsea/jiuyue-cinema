import type {
  Episode,
  FamilySocialData,
  PlaybackProgress,
  PlaylistEpisodeRef,
  Season,
  ShowData,
  TvChannelId,
} from '../types';
import { getCachedEpisodeDuration } from './durationCache';
import { collectGodEpisodes } from './familySocialService';
import { getShowDisplayTitles } from './library';

export interface ResolvedEpisodeRef {
  show: ShowData;
  season: Season;
  episode: Episode;
  index: number;
  showTitle: string;
}

export interface OnThisDayItem extends ResolvedEpisodeRef {
  airYear: number;
  airMonth: number;
  airDay: number;
  yearsAgo: number;
  dayDiff: number;
}

export interface OnThisDayResult {
  month: number;
  day: number;
  mode: 'exact' | 'nearby';
  label: string;
  items: OnThisDayItem[];
}

export interface UniverseCollection {
  id: string;
  emoji: string;
  title: string;
  subtitle: string;
  accentFrom: string;
  accentTo: string;
  artImage: string;
  items: ResolvedEpisodeRef[];
}

export interface TvChannelMeta {
  id: TvChannelId;
  num: string;
  badge: string;
  name: string;
  shortName: string;
  desc: string;
  emoji: string;
  accent: string;
  badgeBg: string;
  artImage: string;
}

export const TV_CHANNELS: TvChannelMeta[] = [
  {
    id: 'all_hot',
    num: '01',
    badge: 'CH-01',
    name: '爆笑下饭综合台',
    shortName: '下饭综合台',
    desc: '经典日综混排轮播，饭点打开即看不用挑',
    emoji: '🍚',
    accent: '#F59E0B',
    badgeBg: 'rgba(245, 158, 11, 0.90)',
    artImage: './art/tv-hot.jpg',
  },
  {
    id: 'monitoring',
    num: '02',
    badge: 'CH-02',
    name: '人类观察专台',
    shortName: '人类观察台',
    desc: '《人类观察》历年名场面全天候不间断连播',
    emoji: '👀',
    accent: '#FB7185',
    badgeBg: 'rgba(244, 63, 94, 0.90)',
    artImage: './art/tv-monitoring.jpg',
  },
  {
    id: 'prank',
    num: '03',
    badge: 'CH-03',
    name: '整蛊爆笑大赏台',
    shortName: '整蛊大赏台',
    desc: '整人GP · 整人大赏 · 星期三高能整蛊合辑',
    emoji: '💥',
    accent: '#FB923C',
    badgeBg: 'rgba(234, 88, 12, 0.90)',
    artImage: './art/tv-prank.jpg',
  },
  {
    id: 'god_picks',
    num: '04',
    badge: 'CH-04',
    name: '家庭神回精选台',
    shortName: '神回精选台',
    desc: '家人打分收藏神回与超长高能特番循环放送',
    emoji: '🏆',
    accent: '#34D399',
    badgeBg: 'rgba(16, 185, 129, 0.90)',
    artImage: './art/tv-god.jpg',
  },
  {
    id: 'random_mix',
    num: '05',
    badge: 'CH-R',
    name: '全库随机混播台',
    shortName: '随机混播台',
    desc: '全片库无差别彻底洗牌，随时切出惊喜盲盒',
    emoji: '🎲',
    accent: '#A78BFA',
    badgeBg: 'rgba(124, 58, 237, 0.90)',
    artImage: './art/tv-random.jpg',
  },
];

export function getTvChannelMeta(id?: TvChannelId): TvChannelMeta {
  return TV_CHANNELS.find((c) => c.id === id) || TV_CHANNELS[0];
}

export function generatePlaylistId(): string {
  const rnd = Math.floor(Math.random() * 0x1000000).toString(36);
  return `pl_${Date.now().toString(36)}_${rnd}`;
}

export function parseEpisodeAirDate(ep: Episode): { year: number; month: number; day: number } | null {
  const d = ep.date || '';
  let m = d.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (year >= 1990 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { year, month, day };
    }
  }
  const fn = ep.fileName || '';
  m = fn.match(/(?:^|[^0-9])((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?:[^0-9]|$)/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (year >= 1990 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { year, month, day };
    }
  }
  return null;
}

function dayOfYear(month: number, day: number): number {
  const mdays = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let sum = 0;
  for (let i = 1; i < month; i++) sum += mdays[i];
  return sum + day;
}

function circularDayDiff(m1: number, d1: number, m2: number, d2: number): number {
  const diff = Math.abs(dayOfYear(m1, d1) - dayOfYear(m2, d2));
  return Math.min(diff, 366 - diff);
}

/**
 * 历史上的今天：按播期 MM-DD 匹配往年同日剧集；若当天正好 0 期，自动柔和扩展至 ±3 天（往年本周）
 */
export function collectOnThisDayEpisodes(
  shows: Record<string, ShowData>,
  refDate: Date = new Date()
): OnThisDayResult {
  const curYear = refDate.getFullYear();
  const month = refDate.getMonth() + 1;
  const day = refDate.getDate();

  const exact: OnThisDayItem[] = [];
  const nearby: OnThisDayItem[] = [];

  for (const show of Object.values(shows)) {
    const showTitle = getShowDisplayTitles(show.root.name, show.meta).primary;
    for (const season of show.seasons) {
      for (let i = 0; i < season.episodes.length; i++) {
        const ep = season.episodes[i];
        const parsed = parseEpisodeAirDate(ep);
        if (!parsed) continue;
        const diff = circularDayDiff(parsed.month, parsed.day, month, day);
        if (diff > 3) continue;
        const item: OnThisDayItem = {
          show,
          season,
          episode: ep,
          index: i,
          showTitle,
          airYear: parsed.year,
          airMonth: parsed.month,
          airDay: parsed.day,
          yearsAgo: Math.max(0, curYear - parsed.year),
          dayDiff: diff,
        };
        if (diff === 0) exact.push(item);
        else nearby.push(item);
      }
    }
  }

  const sortFn = (a: OnThisDayItem, b: OnThisDayItem) =>
    a.dayDiff - b.dayDiff || b.airYear - a.airYear || a.showTitle.localeCompare(b.showTitle);

  exact.sort(sortFn);
  nearby.sort(sortFn);

  if (exact.length > 0) {
    return {
      month,
      day,
      mode: 'exact',
      label: `往年 ${month} 月 ${day} 日播过 ${exact.length} 期`,
      items: exact.slice(0, 24),
    };
  }
  return {
    month,
    day,
    mode: 'nearby',
    label: `往年 ${month} 月 ${day} 日前后 3 天播过 ${nearby.length} 期`,
    items: nearby.slice(0, 24),
  };
}

function collectAllEpisodes(shows: Record<string, ShowData>): ResolvedEpisodeRef[] {
  const list: ResolvedEpisodeRef[] = [];
  for (const show of Object.values(shows)) {
    const showTitle = getShowDisplayTitles(show.root.name, show.meta).primary;
    for (const season of show.seasons) {
      for (let i = 0; i < season.episodes.length; i++) {
        list.push({
          show,
          season,
          episode: season.episodes[i],
          index: i,
          showTitle,
        });
      }
    }
  }
  return list;
}

/**
 * 自动聚合跨年份经典日综主题宇宙合集
 */
export function buildUniverseCollections(
  shows: Record<string, ShowData>,
  progressMap: Record<string, PlaybackProgress>
): UniverseCollection[] {
  const all = collectAllEpisodes(shows);
  if (all.length === 0) return [];

  const defs: Array<{
    id: string;
    emoji: string;
    title: string;
    subtitle: string;
    accentFrom: string;
    accentTo: string;
    artImage: string;
    match: (ref: ResolvedEpisodeRef) => boolean;
    sortAscDate?: boolean;
  }> = [
    {
      id: 'detective_tsuda',
      emoji: '🔍',
      title: '名侦探津田宇宙',
      subtitle: '星期三的Downtown 封神悬疑推理连载全集',
      accentFrom: '#1D4ED8',
      accentTo: '#312E81',
      artImage: './art/series-detective.jpg',
      sortAscDate: true,
      match: (r) => /名侦探|名探偵|津田/.test(`${r.episode.title} ${r.episode.fileName}`),
    },
    {
      id: 'spooky_prank',
      emoji: '👻',
      title: '深夜灵异与爆笑吓人',
      subtitle: '灵异停车场 · 闹鬼旅馆 · 胆小鬼名场面合集',
      accentFrom: '#6D28D9',
      accentTo: '#1E1B4B',
      artImage: './art/series-spooky.jpg',
      match: (r) => /灵异|闹鬼|鬼屋|幽灵|怪谈|停车场|凶案|恐怖|胆量|惊魂/.test(`${r.episode.title} ${r.episode.fileName}`),
    },
    {
      id: 'mega_sp',
      emoji: '🔥',
      title: '2.5小时+ 超大特番盛宴',
      subtitle: '周末长假专属，一次看爽超长 SP 大制作',
      accentFrom: '#B45309',
      accentTo: '#7C2D12',
      artImage: './art/series-megasp.jpg',
      match: (r) => {
        const dur = r.episode.duration || progressMap[r.episode.fileId]?.duration || getCachedEpisodeDuration(r.episode.fileId) || 0;
        const text = `${r.episode.title} ${r.episode.fileName}`;
        return dur >= 7800 || /3小时|4小时|3\.5小时|超长SP|特别篇/.test(text);
      },
    },
    {
      id: 'disguise_dream',
      emoji: '🎭',
      title: '明星变装 & 惊喜圆梦',
      subtitle: '大咖潜入校园/街头/理发店，笑中带泪高甜回',
      accentFrom: '#BE185D',
      accentTo: '#4C1D95',
      artImage: './art/series-disguise.jpg',
      match: (r) => /变装|假扮|潜入|圆梦|惊喜|初恋|透明|换脸|逆龄/.test(`${r.episode.title} ${r.episode.fileName}`),
    },
    {
      id: 'street_legends',
      emoji: '🚲',
      title: '街头神人 & 股东券大叔',
      subtitle: '月曜夜未央桐谷大叔与日本各地奇人爆笑采访',
      accentFrom: '#0F766E',
      accentTo: '#1E3A8A',
      artImage: './art/series-street.jpg',
      match: (r) => /桐谷|股东券|街头|采访|费弗尔|夜未央|地方|神人/.test(`${r.episode.title} ${r.episode.fileName} ${r.showTitle}`),
    },
    {
      id: 'holiday_sp',
      emoji: '🎄',
      title: '新春 · 圣诞 · 跨年特辑',
      subtitle: '历年元旦、圣诞与年末压轴狂欢大特番',
      accentFrom: '#B91C1C',
      accentTo: '#92400E',
      artImage: './art/series-holiday.jpg',
      match: (r) => {
        const text = `${r.episode.title} ${r.episode.fileName}`;
        if (/新春|新年|元旦|跨年|圣诞|年末|岁末/.test(text)) return true;
        const d = parseEpisodeAirDate(r.episode);
        return Boolean(d && ((d.month === 12 && d.day >= 23) || (d.month === 1 && d.day <= 4)));
      },
    },
  ];

  const out: UniverseCollection[] = [];
  for (const def of defs) {
    const hits = all.filter(def.match);
    if (hits.length === 0) continue;
    hits.sort((a, b) => {
      const da = a.episode.date || '';
      const db = b.episode.date || '';
      if (da && db && da !== db) return def.sortAscDate ? (da < db ? -1 : 1) : (da > db ? -1 : 1);
      return a.episode.fileName.localeCompare(b.episode.fileName);
    });
    out.push({
      id: def.id,
      emoji: def.emoji,
      title: def.title,
      subtitle: def.subtitle,
      accentFrom: def.accentFrom,
      accentTo: def.accentTo,
      artImage: def.artImage,
      items: hits,
    });
  }
  return out;
}

function shuffleArray<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function resolvePlaylistRefs(
  shows: Record<string, ShowData>,
  refs: PlaylistEpisodeRef[]
): ResolvedEpisodeRef[] {
  const res: ResolvedEpisodeRef[] = [];
  for (const ref of refs) {
    const show = shows[ref.rootId];
    if (!show) continue;
    const season =
      show.seasons.find((s) => s.key === ref.seasonKey) ||
      show.seasons.find((s) => s.episodes.some((e) => e.fileId === ref.fileId));
    if (!season) continue;
    const idx = season.episodes.findIndex((e) => e.fileId === ref.fileId);
    if (idx < 0) continue;
    res.push({
      show,
      season,
      episode: season.episodes[idx],
      index: idx,
      showTitle: getShowDisplayTitles(show.root.name, show.meta).primary,
    });
  }
  return res;
}

/**
 * 为「四宝电视台」指定频道构建轮播队列（支持 5 个频道，含全库随机混播台）
 */
export function buildTvChannelQueue(
  channelId: TvChannelId,
  shows: Record<string, ShowData>,
  social: FamilySocialData,
  progressMap: Record<string, PlaybackProgress>
): PlaylistEpisodeRef[] {
  const all = collectAllEpisodes(shows);
  if (all.length === 0) return [];

  const toRef = (r: ResolvedEpisodeRef): PlaylistEpisodeRef => ({
    rootId: r.show.root.id,
    seasonKey: r.season.key,
    fileId: r.episode.fileId,
  });

  if (channelId === 'random_mix') {
    return shuffleArray(all).map(toRef);
  }

  if (channelId === 'monitoring') {
    const list = all.filter((r) =>
      /monitoring|人类观察|人類觀察|モニタリング/i.test(`${r.show.root.name} ${r.showTitle}`)
    );
    return shuffleArray(list.length > 0 ? list : all).map(toRef);
  }

  if (channelId === 'prank') {
    const list = all.filter((r) =>
      /dokkiri|damasareta|suiyoubi|整人|整蛊|星期三/i.test(
        `${r.show.root.name} ${r.showTitle} ${r.episode.title}`
      )
    );
    return shuffleArray(list.length > 0 ? list : all).map(toRef);
  }

  if (channelId === 'god_picks') {
    const gods = collectGodEpisodes(shows, social).map((g) => ({
      rootId: g.show.root.id,
      seasonKey: g.season.key,
      fileId: g.episode.fileId,
    }));
    const seen = new Set(gods.map((g) => g.fileId));
    // 神回不够 16 集时自动补充高能 SP 特番保证无限连播不断档
    if (gods.length < 16) {
      const sps = shuffleArray(
        all.filter((r) => {
          if (seen.has(r.episode.fileId)) return false;
          const dur =
            r.episode.duration ||
            progressMap[r.episode.fileId]?.duration ||
            getCachedEpisodeDuration(r.episode.fileId) ||
            0;
          return dur >= 5400 || /SP|特别篇|名侦探/i.test(r.episode.title);
        })
      );
      for (const sp of sps.slice(0, 32)) {
        gods.push(toRef(sp));
        seen.add(sp.episode.fileId);
      }
    }
    if (gods.length === 0) return shuffleArray(all).slice(0, 60).map(toRef);
    return shuffleArray(gods);
  }

  // CH-01 爆笑下饭综合台：按各部综艺均衡抽样穿插，避免连续 5 集都是同一部
  const byShow = new Map<string, ResolvedEpisodeRef[]>();
  for (const r of all) {
    const arr = byShow.get(r.show.root.id) || [];
    arr.push(r);
    byShow.set(r.show.root.id, arr);
  }
  const buckets = shuffleArray(Array.from(byShow.values()).map((arr) => shuffleArray(arr)));
  const mixed: PlaylistEpisodeRef[] = [];
  let round = 0;
  while (mixed.length < Math.min(all.length, 240)) {
    let addedAny = false;
    for (const b of buckets) {
      if (round < b.length) {
        mixed.push(toRef(b[round]));
        addedAny = true;
      }
    }
    if (!addedAny) break;
    round++;
  }
  return mixed;
}
