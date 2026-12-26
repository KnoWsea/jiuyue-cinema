import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronLeft,
  Film,
  Loader2,
  Play,
  RefreshCw,
  Star,
  User,
  X,
} from 'lucide-react';
import { CloudImage } from '../components/CloudImage';
import { HorizontalScrollRow } from '../components/HorizontalScrollRow';
import { SearchBar } from '../components/SearchBar';
import { prefetchEpisodeStream } from '../engine/cloud189';
import {
  getCachedEpisodeDuration,
  probeEpisodeDuration,
  saveEpisodeDurationsBatch,
  subscribeDurationCache,
} from '../engine/durationCache';
import { getShowDisplayTitles, isEpisodeWatched } from '../engine/library';
import { formatDuration, formatProgressDurationPair } from '../engine/progressService';
import { searchShowEpisodes, type SearchMode } from '../engine/search';
import { focusAndSmoothScrollToTop } from '../engine/tvNavigation';
import { useCinema } from '../store/useCinemaStore';
import type { Actor } from '../types';

interface ShowDetailPageProps {
  rootId: string;
}

export const ShowDetailPage: React.FC<ShowDetailPageProps> = ({ rootId }) => {
  const {
    isTv,
    roots,
    shows,
    scanningIds,
    durationProbeProgress,
    scanRoot,
    progressMap,
    navigate,
    goBack,
  } = useCinema();

  const root = roots.find((r) => r.id === rootId);
  const show = shows[rootId];
  const scanning = Boolean(scanningIds[rootId]);
  const probeProg = durationProbeProgress[rootId];

  const [selectedSeasonKey, setSelectedSeasonKey] = useState<string>('');
  const [expandPlot, setExpandPlot] = useState(false);
  const [selectedActor, setSelectedActor] = useState<Actor | null>(null);
  const [epSearchQuery, setEpSearchQuery] = useState('');
  const [epSearchMode, setEpSearchMode] = useState<SearchMode>('fuzzy');
  const [, setDurationTick] = useState(0);

  useEffect(() => subscribeDurationCache(() => setDurationTick((t) => t + 1)), []);

  const topBarRef = useRef<HTMLDivElement | null>(null);
  const playBtnRef = useRef<HTMLButtonElement | null>(null);
  const backBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeActorBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastActorBtnRef = useRef<HTMLButtonElement | null>(null);
  const epRowRef = useRef<HTMLDivElement | null>(null);
  const epCardRefs = useRef<Record<string, HTMLElement | null>>({});
  const seasonRowRef = useRef<HTMLDivElement | null>(null);
  const seasonBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const hoverPrefetchTimerRef = useRef<number | null>(null);

  const scheduleHoverPrefetch = (epFileId: string) => {
    if (hoverPrefetchTimerRef.current !== null) window.clearTimeout(hoverPrefetchTimerRef.current);
    hoverPrefetchTimerRef.current = window.setTimeout(() => {
      hoverPrefetchTimerRef.current = null;
      void prefetchEpisodeStream(epFileId, false);
    }, 260);
  };

  useEffect(() => {
    return () => {
      if (hoverPrefetchTimerRef.current !== null) window.clearTimeout(hoverPrefetchTimerRef.current);
    };
  }, []);

  // 若当前节目缓存缺少刮削信息、演员简介/头像或总时长清单，静默后台自动补扫一次（每个节目仅触发一次防循环）
  const autoRefreshedRef = useRef<string>('');
  useEffect(() => {
    if (!show || scanning) return;
    // 先把已知的 ep.duration 同步进本地时长缓存
    const known: Array<[string, number]> = [];
    for (const s of show.seasons) {
      for (const ep of s.episodes) {
        if (ep.duration && ep.duration > 0) known.push([ep.fileId, ep.duration]);
      }
    }
    if (known.length) saveEpisodeDurationsBatch(known);

    if (autoRefreshedRef.current === rootId) return;
    // 仅在完全无剧集或有演员但完全缺少头像时才后台补扫（避免无 tvshow.nfo 简介的片子每次进入都重复重扫）
    const missingMeta =
      show.episodeCount === 0 ||
      (show.meta.actors.length > 0 &&
        show.meta.actors.every((a) => !a.thumbFileId && !a.thumb));
    if (missingMeta) {
      autoRefreshedRef.current = rootId;
      void scanRoot(rootId, true);
    }
  }, [progressMap, rootId, scanRoot, scanning, show]);

  // 详情页返回键拦截：
  // 1. 演员弹窗打开时 -> 关闭弹窗并恢复焦点到原演员卡片
  // 2. 投影仪下未处于最顶部栏（或页面已下滑）时 -> 先平滑推镜回到最顶部并聚焦「返回」按钮
  // 3. 光标已在最顶部栏时 -> 再次按返回才退出详情页回到片库主页
  useEffect(() => {
    const win = window as unknown as { __jycModalBack?: () => boolean };
    win.__jycModalBack = () => {
      if (selectedActor) {
        setSelectedActor(null);
        window.setTimeout(() => {
          lastActorBtnRef.current?.focus({ preventScroll: true });
        }, 30);
        return true;
      }
      if (epSearchQuery.trim()) {
        setEpSearchQuery('');
        return true;
      }
      if (isTv && backBtnRef.current) {
        const active = document.activeElement as HTMLElement | null;
        const inTopBar = Boolean(active && topBarRef.current && topBarRef.current.contains(active));
        const pageTop = Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0, document.body.scrollTop || 0);
        if (!inTopBar || pageTop > 16) {
          focusAndSmoothScrollToTop(backBtnRef.current, 340);
          return true;
        }
      }
      return false;
    };
    return () => {
      delete win.__jycModalBack;
    };
  }, [epSearchQuery, isTv, selectedActor]);

  // 演员资料弹窗打开时自动聚焦关闭按钮
  useEffect(() => {
    if (!selectedActor) return;
    const t = window.setTimeout(() => {
      closeActorBtnRef.current?.focus({ preventScroll: true });
    }, 40);
    return () => window.clearTimeout(t);
  }, [selectedActor]);

  const seasons = show?.seasons || [];

  // 切换不同节目时清空手动季选择与单片源搜索词，重新自动定位到该节目的上次观看季与集
  useEffect(() => {
    setSelectedSeasonKey('');
    setEpSearchQuery('');
  }, [rootId]);

  const trimmedEpQuery = epSearchQuery.trim();
  const epSearchHits = useMemo(
    () => (trimmedEpQuery ? searchShowEpisodes(show, trimmedEpQuery, epSearchMode) : null),
    [epSearchMode, show, trimmedEpQuery]
  );

  // 跨全部分类（季）找出本节目最近一次观看记录所在的季与集
  const lastWatchedOverall = useMemo(() => {
    if (!seasons.length) return null;
    let best: { seasonKey: string; fileId: string; updatedAt: number } | null = null;
    for (const s of seasons) {
      for (const ep of s.episodes) {
        const p = progressMap[ep.fileId];
        if (!p) continue;
        if (p.finished || isEpisodeWatched(p) || p.position >= 5) {
          const ts = p.updatedAt || 0;
          if (!best || ts >= best.updatedAt) {
            best = { seasonKey: s.key, fileId: ep.fileId, updatedAt: ts };
          }
        }
      }
    }
    return best;
  }, [seasons, progressMap]);

  const activeSeason = useMemo(() => {
    if (!seasons.length) return null;
    if (selectedSeasonKey) {
      const picked = seasons.find((s) => s.key === selectedSeasonKey);
      if (picked) return picked;
    }
    if (lastWatchedOverall) {
      const lastSeason = seasons.find((s) => s.key === lastWatchedOverall.seasonKey);
      if (lastSeason) return lastSeason;
    }
    return seasons[0];
  }, [seasons, selectedSeasonKey, lastWatchedOverall]);

  const displayEpisodes = activeSeason?.episodes || [];

  // 对当前季里仍未知总时长的视频（如刚上传的新视频），后台全量探测并永久写入缓存（不限数量）
  useEffect(() => {
    if (!displayEpisodes.length || scanning || probeProg) return;
    const missing = displayEpisodes.filter(
      (ep) => !ep.duration && !(progressMap[ep.fileId]?.duration > 0) && !getCachedEpisodeDuration(ep.fileId)
    );
    if (!missing.length) return;
    const t = window.setTimeout(() => {
      for (const ep of missing) {
        void probeEpisodeDuration(ep.fileId, ep.size);
      }
    }, 500);
    return () => window.clearTimeout(t);
  }, [displayEpisodes, probeProg, progressMap, scanning]);

  // 进入详情页时强制回到最顶部，并将投影仪初始焦点停在顶部主播放按钮（不触发自动滚到底部）
  useEffect(() => {
    const pinTop = () => {
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
      const rootEl = document.getElementById('root');
      if (rootEl) rootEl.scrollTop = 0;
    };
    pinTop();
    const raf = window.requestAnimationFrame(pinTop);
    const t = window.setTimeout(() => {
      pinTop();
      if (isTv) {
        const target = playBtnRef.current || backBtnRef.current;
        if (target) {
          target.focus({ preventScroll: true });
        }
      }
    }, 60);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t);
    };
  }, [rootId, isTv]);

  // 找出当前分类（季）中最近一次有观看记录的那一集
  const lastWatchedInSeasonId = useMemo(() => {
    if (!activeSeason) return null;
    let bestId: string | null = null;
    let bestUpdated = 0;
    for (const ep of activeSeason.episodes) {
      const p = progressMap[ep.fileId];
      if (!p) continue;
      if (p.finished || isEpisodeWatched(p) || p.position >= 5) {
        if ((p.updatedAt || 0) >= bestUpdated) {
          bestUpdated = p.updatedAt || 0;
          bestId = ep.fileId;
        }
      }
    }
    return bestId;
  }, [activeSeason, progressMap]);

  // 自动将当前激活的分类（季）标签水平居中到分类栏中（避免多季时目标分类在屏幕外）
  useEffect(() => {
    if (!activeSeason) return;
    const scrollSeasonTab = () => {
      const row = seasonRowRef.current;
      const btn = seasonBtnRefs.current[activeSeason.key];
      if (!row || !btn) return;
      const maxScroll = Math.max(0, row.scrollWidth - row.clientWidth);
      if (maxScroll <= 0) {
        row.scrollLeft = 0;
        return;
      }
      const centered = btn.offsetLeft + btn.offsetWidth / 2 - row.clientWidth / 2;
      row.scrollLeft = Math.max(0, Math.min(maxScroll, centered));
    };

    const raf = window.requestAnimationFrame(scrollSeasonTab);
    const t = window.setTimeout(scrollSeasonTab, 80);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t);
    };
  }, [activeSeason?.key, seasons.length]);

  // 切换分类（季）或首次进入时：自动将该分类上次观看的那一集水平居中定位到选集行中；
  // 仅操作横向 scrollLeft，绝不改变页面垂直位置（保持展示最上面）
  useEffect(() => {
    if (!activeSeason) return;
    const scrollToTarget = () => {
      const row = epRowRef.current;
      if (!row) return;
      if (!lastWatchedInSeasonId) {
        row.scrollLeft = 0;
        return;
      }
      const card = epCardRefs.current[lastWatchedInSeasonId];
      if (!card) {
        row.scrollLeft = 0;
        return;
      }
      const maxScroll = Math.max(0, row.scrollWidth - row.clientWidth);
      const centered = card.offsetLeft + card.offsetWidth / 2 - row.clientWidth / 2;
      row.scrollLeft = Math.max(0, Math.min(maxScroll, centered));
    };

    const raf = window.requestAnimationFrame(scrollToTarget);
    const t = window.setTimeout(scrollToTarget, 80);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t);
    };
  }, [activeSeason?.key, lastWatchedInSeasonId, displayEpisodes.length]);

  // 找本节目最近一次未播完的播放记录，用来渲染主按钮「继续播放」
  const resumeTarget = useMemo(() => {
    if (!show) return null;
    const recent = Object.values(progressMap)
      .filter((p) => p.rootId === rootId && !isEpisodeWatched(p) && p.position >= 5)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (recent) {
      const s =
        show.seasons.find((x) => x.key === recent.seasonKey) ||
        show.seasons.find((x) => x.episodes.some((e) => e.fileId === recent.fileId));
      if (s) {
        const idx = s.episodes.findIndex((e) => e.fileId === recent.fileId);
        if (idx >= 0) {
          return { season: s, episode: s.episodes[idx], index: idx, progress: recent };
        }
      }
    }
    const firstSeason = activeSeason || show.seasons[0];
    if (firstSeason && firstSeason.episodes.length > 0) {
      return { season: firstSeason, episode: firstSeason.episodes[0], index: 0, progress: null };
    }
    return null;
  }, [show, progressMap, rootId, activeSeason]);

  // 进入详情页自动预热「继续播放」目标集的直链与头尾索引，点主按钮即刻秒开
  const resumeFileId = resumeTarget?.episode.fileId || '';
  useEffect(() => {
    if (!resumeFileId) return;
    const t = window.setTimeout(() => {
      void prefetchEpisodeStream(resumeFileId, true);
    }, 450);
    return () => window.clearTimeout(t);
  }, [resumeFileId]);

  if (!root) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-8 text-center space-y-3 text-white">
        <div className="text-sm font-extrabold">未找到该片库目录</div>
        <button type="button" onClick={goBack} className="bistro-btn-primary px-4 py-2 text-xs font-extrabold">
          返回片库
        </button>
      </div>
    );
  }

  const meta = show?.meta;
  const heroFileId = show?.fanartFileId || show?.posterFileId;
  const { primary: displayTitle, secondary: subTitle } = getShowDisplayTitles(root.name, meta);
  const ratingBadge = meta?.rating
    ? {
        tag:
          meta.ratingSource?.toLowerCase() === 'douban'
            ? '豆'
            : meta.ratingSource?.toLowerCase() === 'imdb'
              ? 'IMDb'
              : '★',
        val: meta.rating.toFixed(1),
      }
    : null;

  return (
    <div className={`min-h-screen relative text-white ${isTv ? 'pb-16' : 'pb-28 md:pb-14'}`}>
      {/* 全屏氛围毛玻璃背景层（独立 GPU 合成层，避免滑动选集时重复实时模糊掉帧） */}
      <div
        className="fixed inset-0 z-0 pointer-events-none overflow-hidden bg-[#101A26]"
        style={{ contain: 'strict', transform: 'translateZ(0)', willChange: 'transform' }}
      >
        <CloudImage
          fileId={heroFileId}
          directUrl={show?.fallbackImage}
          alt=""
          className="h-full w-full object-cover object-top"
          style={{
            transform: 'translateZ(0) scale(1.22)',
            filter: isTv
              ? 'blur(22px) saturate(1.2) brightness(0.62)'
              : 'blur(34px) saturate(1.25) brightness(0.62)',
            opacity: 0.85,
          }}
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(10, 16, 24, 0.22) 0%, rgba(16, 28, 42, 0.56) 36%, rgba(28, 46, 62, 0.72) 66%, rgba(22, 36, 50, 0.88) 100%)',
          }}
        />
      </div>

      {/* 顶部高清海报 / 剧照头图（投影仪版适度紧凑 h-64，确保首屏稳稳容纳返回+大正方形封面+继续播放+简介） */}
      <div className={`relative z-10 w-full overflow-hidden ${isTv ? 'h-64' : 'h-60 sm:h-72 md:h-80'}`}>
        <CloudImage
          fileId={heroFileId}
          directUrl={show?.fallbackImage}
          alt={root.name}
          className="h-full w-full object-cover object-top"
          style={{
            WebkitMaskImage: 'linear-gradient(to bottom, rgba(0,0,0,1) 52%, rgba(0,0,0,0) 100%)',
            maskImage: 'linear-gradient(to bottom, rgba(0,0,0,1) 52%, rgba(0,0,0,0) 100%)',
          }}
        />
        <div
          className="absolute inset-x-0 top-0 h-24 pointer-events-none"
          style={{
            background: 'linear-gradient(180deg, rgba(0,0,0,0.52) 0%, rgba(0,0,0,0) 100%)',
          }}
        />

        {/* 悬浮返回 & 刷新 */}
        <div ref={topBarRef} className="absolute inset-x-0 top-0 safe-top px-4 md:px-6 pt-3 flex items-center justify-between">
          <button
            ref={backBtnRef}
            type="button"
            data-tv-focusable="true"
            onClick={goBack}
            className="flex h-10 w-10 items-center justify-center rounded-full border border-white/20 text-white cursor-pointer"
            style={{ backgroundColor: 'rgba(0, 0, 0, 0.35)' }}
            aria-label="返回"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
          <button
            type="button"
            data-tv-focusable="true"
            disabled={scanning}
            onClick={() => void scanRoot(root.id, false)}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/20 px-3.5 py-2 text-xs font-extrabold text-white disabled:opacity-60 cursor-pointer tabular-nums"
            style={{ backgroundColor: 'rgba(0, 0, 0, 0.35)' }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning || probeProg ? 'animate-spin' : ''}`} />
            {scanning
              ? '扫描中'
              : probeProg
                ? `补全时长 ${probeProg.done}/${probeProg.total}`
                : '重新扫描'}
          </button>
        </div>
      </div>

      {/* 主体内容（默认展示在最上方，遥控器可逐步向下移至选集） */}
      <div
        className={`mx-auto ${isTv ? 'max-w-7xl px-8' : 'max-w-md md:max-w-5xl px-4 md:px-6'} -mt-16 relative z-10 space-y-5`}
      >
        {/* 标题 + 标签胶囊 + 白色主播放按钮 */}
        <section className="space-y-3.5">
          <div className="flex items-end gap-5">
            {show?.posterFileId && (
              <div
                className={`shrink-0 overflow-hidden rounded-2xl border border-white/30 shadow-xl bg-[#162230] ${
                  isTv ? 'block h-44 w-44' : 'hidden sm:block h-36 w-36 md:h-44 md:w-44'
                }`}
              >
                <CloudImage fileId={show.posterFileId} alt={root.name} className="h-full w-full object-cover object-center" />
              </div>
            )}
            <div className="min-w-0 flex-1 space-y-2">
              <h1
                className="text-2xl md:text-3xl font-extrabold text-white tracking-tight"
                style={{ textShadow: '0 2px 10px rgba(0, 0, 0, 0.55)' }}
              >
                {displayTitle}
                {activeSeason && seasons.length > 1 ? ` · ${activeSeason.label}` : ''}
              </h1>
              {subTitle && (
                <div className="text-xs font-medium text-white/75">{subTitle}</div>
              )}

              <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-white/85 tabular-nums">
                {ratingBadge && (
                  <span className="inline-flex items-center gap-1 font-extrabold text-[#7EE6B2]">
                    <span className="rounded bg-[#2E9E6B] px-1.5 py-0.5 text-[10px] text-white">{ratingBadge.tag}</span>
                    {ratingBadge.val}
                  </span>
                )}
                {(meta?.premiered || meta?.year) && (
                  <span className="inline-flex items-center gap-1 text-white/85">
                    <Calendar className="h-3.5 w-3.5 text-white/70" />
                    {meta.premiered || meta.year}
                  </span>
                )}
                {show && (
                  <span className="text-white/85">
                    共 {seasons.length} 季 · {show.episodeCount} 集
                  </span>
                )}
              </div>

              {meta?.genres && meta.genres.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {meta.genres.slice(0, 4).map((g) => (
                    <span
                      key={g}
                      className="rounded-full border border-white/35 px-3 py-0.5 text-[11px] font-bold text-white/95"
                      style={{ backgroundColor: 'rgba(255, 255, 255, 0.12)' }}
                    >
                      {g}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {resumeTarget && (
            <button
              ref={playBtnRef}
              type="button"
              data-tv-focusable="true"
              onClick={() =>
                navigate({
                  name: 'player',
                  rootId: root.id,
                  seasonKey: resumeTarget.season.key,
                  fileId: resumeTarget.episode.fileId,
                })
              }
              className={`w-full md:w-auto md:min-w-[320px] rounded-full px-6 py-3 text-sm font-extrabold flex items-center justify-center gap-2 shadow-lg transition-all cursor-pointer tabular-nums ${
                isTv
                  ? 'border border-white/45 text-white'
                  : 'bg-white text-[#18222F] hover:bg-white/92 active:scale-[0.99]'
              }`}
              style={isTv ? { backgroundColor: 'rgba(255, 255, 255, 0.22)' } : undefined}
            >
              <Play className="h-4 w-4 fill-current shrink-0" />
              <span className="truncate">
                {resumeTarget.progress
                  ? `继续播放 ${resumeTarget.season.label} · ${resumeTarget.index + 1}、${resumeTarget.episode.title} (${formatDuration(resumeTarget.progress.position)})`
                  : `播放 ${resumeTarget.index + 1}、${resumeTarget.episode.title}`}
              </span>
            </button>
          )}

          {meta?.plot &&
            (isTv ? (
              <div
                className="w-full text-left rounded-2xl border border-white/15 px-4 py-2.5 text-xs font-medium text-white/85 leading-relaxed"
                style={{ backgroundColor: 'rgba(255, 255, 255, 0.08)' }}
              >
                <p className="line-clamp-2">{meta.plot}</p>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setExpandPlot((v) => !v)}
                className="w-full text-left rounded-2xl border border-white/15 px-4 py-3 text-xs font-medium text-white/90 leading-relaxed cursor-pointer"
                style={{ backgroundColor: 'rgba(255, 255, 255, 0.10)' }}
              >
                <p className={expandPlot ? '' : 'line-clamp-2'}>{meta.plot}</p>
              </button>
            ))}
        </section>

        {/* 相关成员 / 演员（置于分季与剧集上方；支持选中查看精简资料卡） */}
        {meta?.actors && meta.actors.length > 0 && (
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm md:text-base font-extrabold text-white flex items-center gap-1.5">
                <Star className="h-4 w-4 text-[#FFD666]" />
                相关成员 / 演员
              </h2>
              <span className="text-[11px] font-bold text-white/60">点击成员查看简介</span>
            </div>
            <HorizontalScrollRow isTv={isTv} lockWheel className="flex gap-3 overflow-x-auto pb-2.5 pt-1 no-scrollbar">
              {meta.actors.map((actor, i) => (
                <button
                  key={`${actor.name}-${i}`}
                  type="button"
                  data-tv-focusable="true"
                  onClick={(e) => {
                    lastActorBtnRef.current = e.currentTarget;
                    setSelectedActor(actor);
                  }}
                  className={`tv-card shrink-0 rounded-2xl border border-white/15 overflow-hidden text-center cursor-pointer flex flex-col items-center shadow-md ${
                    isTv ? 'w-28' : 'w-22 md:w-24'
                  }`}
                  style={{ backgroundColor: 'rgba(18, 28, 40, 0.58)' }}
                >
                  <div className="pt-2.5 pb-1.5 flex items-center justify-center">
                    <div
                      className={`overflow-hidden rounded-full border-2 border-white/45 shadow-md bg-[#1D2A3A] ${
                        isTv ? 'h-18 w-18' : 'h-15 w-15 md:h-16 md:w-16'
                      }`}
                    >
                      <CloudImage
                        fileId={actor.thumbFileId}
                        directUrl={actor.thumb}
                        alt={actor.name}
                        className="h-full w-full object-cover"
                        placeholder={<User className="h-6 w-6 text-white/60" />}
                      />
                    </div>
                  </div>
                  <div className="tv-card-body w-full px-2 pb-2.5 pt-1 space-y-0.5">
                    <div className="text-xs font-extrabold text-white line-clamp-1 w-full">{actor.name}</div>
                    {actor.role && (
                      <div className="text-[10px] font-bold text-white/65 line-clamp-1 w-full">{actor.role}</div>
                    )}
                  </div>
                </button>
              ))}
            </HorizontalScrollRow>
          </section>
        )}

        {/* 片源内跨季搜索 + 季标签 + 剧集列表 */}
        {seasons.length > 0 && (
          <section className="space-y-3">
            <SearchBar
              compact
              value={epSearchQuery}
              onChange={setEpSearchQuery}
              mode={epSearchMode}
              onModeChange={setEpSearchMode}
              isTv={isTv}
              placeholder={`在「${displayTitle}」全 ${show?.episodeCount || 0} 集中搜索标题、日期或集数…`}
            />

            {epSearchHits ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 text-xs font-extrabold text-white/85">
                  <span>
                    片内搜索「{trimmedEpQuery}」· {epSearchMode === 'exact' ? '精确' : '模糊'}
                  </span>
                  <span className="tabular-nums text-white/70">共找到 {epSearchHits.length} 集（跨全部分季）</span>
                </div>

                {epSearchHits.length === 0 ? (
                  <div className="bistro-card p-6 text-center space-y-2">
                    <div className="text-xs md:text-sm font-extrabold text-white">
                      「{displayTitle}」中未找到包含「{trimmedEpQuery}」的剧集
                    </div>
                    {epSearchMode === 'exact' && (
                      <button
                        type="button"
                        data-tv-focusable="true"
                        onClick={() => setEpSearchMode('fuzzy')}
                        className="bistro-btn-primary px-4 py-1.5 text-xs font-extrabold"
                      >
                        切换为模糊搜索重试
                      </button>
                    )}
                  </div>
                ) : (
                  <div
                    className={
                      isTv
                        ? 'tv-library-grid pt-1'
                        : 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5'
                    }
                  >
                    {epSearchHits.map(({ season, episode: ep, index: idx }) => {
                      const prog = progressMap[ep.fileId];
                      const watched = isEpisodeWatched(prog);
                      const hasProgress = Boolean(prog && (watched || prog.position >= 5));
                      const totalDur = ep.duration || prog?.duration || getCachedEpisodeDuration(ep.fileId) || 0;
                      const playedSec = watched
                        ? totalDur || prog?.duration || prog?.position || 0
                        : prog && prog.position > 0
                          ? totalDur > 0
                            ? Math.min(prog.position, totalDur)
                            : prog.position
                          : 0;
                      const pct = watched
                        ? 100
                        : prog && totalDur > 0
                          ? Math.min(100, Math.max(4, Math.round((prog.position / totalDur) * 100)))
                          : prog && prog.position >= 5
                            ? 8
                            : 0;
                      const durationLabel = formatProgressDurationPair(playedSec, totalDur);
                      const openEp = () =>
                        navigate({
                          name: 'player',
                          rootId: root.id,
                          seasonKey: season.key,
                          fileId: ep.fileId,
                        });
                      return (
                        <div
                          key={`${season.key}_${ep.fileId}`}
                          role="button"
                          tabIndex={0}
                          data-tv-focusable="true"
                          onMouseEnter={() => scheduleHoverPrefetch(ep.fileId)}
                          onFocus={() => scheduleHoverPrefetch(ep.fileId)}
                          onClick={openEp}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ' || e.key === 'Select' || e.keyCode === 13 || e.keyCode === 23 || e.keyCode === 66) {
                              e.preventDefault();
                              openEp();
                            }
                          }}
                          className="tv-card group rounded-2xl border border-white/15 overflow-hidden text-left cursor-pointer block w-full h-full shadow-md"
                          style={{ backgroundColor: 'rgba(18, 28, 40, 0.62)' }}
                        >
                          <div className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'aspect-video'}`}>
                            <CloudImage
                              fileId={ep.coverFileId}
                              directUrl={ep.thumbUrl}
                              fallbackUrl={show?.fallbackImage}
                              alt={ep.title}
                              className="absolute inset-0 h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                              placeholder={<Film className="h-6 w-6 text-white/50" />}
                            />
                            <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
                            <span className="absolute left-2 top-2 rounded-lg bg-black/70 px-2 py-0.5 text-[10px] font-extrabold text-white tabular-nums">
                              {season.label} · 第{idx + 1}集
                            </span>
                            {watched && (
                              <span
                                className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-[#2E9E6B] text-white shadow-md ring-2 ring-white/80"
                                title="已看完"
                              >
                                <Check className="h-3.5 w-3.5" strokeWidth={3} />
                              </span>
                            )}
                            <span
                              className="absolute right-0 bottom-0 rounded-tl-md px-1.5 py-0.5 text-[10px] leading-tight font-extrabold text-white tabular-nums tracking-tight"
                              style={{ backgroundColor: 'rgba(0, 0, 0, 0.74)' }}
                            >
                              {durationLabel}
                            </span>
                          </div>
                          {hasProgress && (
                            <div className="h-1.5 w-full overflow-hidden" style={{ backgroundColor: 'rgba(255, 255, 255, 0.22)' }}>
                              <div
                                className="h-full transition-all"
                                style={{
                                  width: `${pct}%`,
                                  backgroundColor: watched ? '#2E9E6B' : 'rgba(226, 229, 234, 0.92)',
                                }}
                              />
                            </div>
                          )}
                          <div className="tv-card-body p-2.5 space-y-0.5">
                            <div className="text-xs md:text-sm font-extrabold text-white line-clamp-2 leading-snug">
                              {idx + 1}、{ep.title}
                            </div>
                            <div className="text-[10px] font-bold text-white/65 tabular-nums min-h-[1rem]">
                              {ep.date || '\u00A0'}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <>
            <HorizontalScrollRow
              innerRef={seasonRowRef}
              isTv={isTv}
              compactArrows
              className="relative flex items-center gap-2 overflow-x-auto no-scrollbar py-1.5 touch-pan-x"
            >
              {seasons.map((s) => {
                const active = activeSeason?.key === s.key;
                return (
                  <button
                    key={s.key}
                    ref={(el) => {
                      seasonBtnRefs.current[s.key] = el;
                    }}
                    type="button"
                    data-tv-focusable="true"
                    data-tv-preferred={active ? 'true' : undefined}
                    onClick={() => setSelectedSeasonKey(s.key)}
                    className={`shrink-0 rounded-full px-4 py-2 text-sm font-extrabold transition-all cursor-pointer border ${
                      active
                        ? isTv
                          ? 'border-white text-white shadow-md'
                          : 'bg-white text-[#18222F] border-white shadow-md'
                        : 'border-white/25 text-white/85 hover:bg-white/15'
                    }`}
                    style={
                      isTv
                        ? { backgroundColor: active ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.10)' }
                        : !active
                          ? { backgroundColor: 'rgba(255, 255, 255, 0.12)' }
                          : undefined
                    }
                  >
                    {s.label}
                    <span
                      className={`ml-1.5 text-[11px] tabular-nums ${
                        active && !isTv ? 'text-[#526072]' : 'text-white/75'
                      }`}
                    >
                      {s.episodes.length}
                    </span>
                  </button>
                );
              })}
            </HorizontalScrollRow>

            <HorizontalScrollRow
              innerRef={epRowRef}
              isTv={isTv}
              lockWheel
              className="relative flex gap-3.5 overflow-x-auto pb-3.5 pt-1 no-scrollbar"
            >
              {displayEpisodes.map((ep, idx) => {
                const prog = progressMap[ep.fileId];
                const watched = isEpisodeWatched(prog);
                const hasProgress = Boolean(prog && (watched || prog.position >= 5));
                const isPreferred = ep.fileId === lastWatchedInSeasonId;
                const totalDur = ep.duration || prog?.duration || getCachedEpisodeDuration(ep.fileId) || 0;
                const playedSec = watched
                  ? totalDur || prog?.duration || prog?.position || 0
                  : prog && prog.position > 0
                    ? totalDur > 0
                      ? Math.min(prog.position, totalDur)
                      : prog.position
                    : 0;
                const pct = watched
                  ? 100
                  : prog && totalDur > 0
                    ? Math.min(100, Math.max(4, Math.round((prog.position / totalDur) * 100)))
                    : prog && prog.position >= 5
                      ? 8
                      : 0;
                const durationLabel = formatProgressDurationPair(playedSec, totalDur);
                const openEp = () =>
                  navigate({
                    name: 'player',
                    rootId: root.id,
                    seasonKey: activeSeason!.key,
                    fileId: ep.fileId,
                  });
                return (
                  <div
                    key={ep.fileId}
                    ref={(el) => {
                      epCardRefs.current[ep.fileId] = el;
                    }}
                    role="button"
                    tabIndex={0}
                    data-tv-focusable="true"
                    data-tv-preferred={isPreferred ? 'true' : undefined}
                    onMouseEnter={() => scheduleHoverPrefetch(ep.fileId)}
                    onFocus={() => scheduleHoverPrefetch(ep.fileId)}
                    onClick={openEp}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Select' || e.keyCode === 13 || e.keyCode === 23 || e.keyCode === 66) {
                        e.preventDefault();
                        openEp();
                      }
                    }}
                    className={`tv-card group shrink-0 rounded-2xl border border-white/15 overflow-hidden text-left cursor-pointer block shadow-md ${
                      isTv ? 'w-64' : 'w-52 sm:w-60 md:w-64'
                    }`}
                    style={{ backgroundColor: 'rgba(18, 28, 40, 0.62)' }}
                  >
                    <div className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'aspect-video'}`}>
                      <CloudImage
                        fileId={ep.coverFileId}
                        directUrl={ep.thumbUrl}
                        fallbackUrl={show?.fallbackImage}
                        alt={ep.title}
                        className="absolute inset-0 h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                        placeholder={<Film className="h-6 w-6 text-white/50" />}
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
                      <div className="absolute inset-0 flex items-center justify-center opacity-80 group-hover:opacity-100">
                        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white">
                          <Play className="h-4 w-4 fill-current ml-0.5" />
                        </span>
                      </div>

                      {/* 看完 >= 95% 右上角显示绿色小勾 ✓ */}
                      {watched && (
                        <span
                          className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-[#2E9E6B] text-white shadow-md ring-2 ring-white/80"
                          title="已看完"
                          aria-label="已看完"
                        >
                          <Check className="h-3.5 w-3.5" strokeWidth={3} />
                        </span>
                      )}

                      {/* 封面最右下角紧贴进度条显示 已播/总时长（如 00:05:02/1:37:27） */}
                      <span
                        className="absolute right-0 bottom-0 rounded-tl-md px-1.5 py-0.5 text-[10px] leading-tight font-extrabold text-white tabular-nums tracking-tight"
                        style={{ backgroundColor: 'rgba(0, 0, 0, 0.74)' }}
                      >
                        {durationLabel}
                      </span>
                    </div>

                    {/* 看过的视频：封面正下方显示清晰进度条（未看完白灰条、已看完满格绿条） */}
                    {hasProgress && (
                      <div className="h-1.5 w-full overflow-hidden" style={{ backgroundColor: 'rgba(255, 255, 255, 0.22)' }}>
                        <div
                          className="h-full transition-all"
                          style={{
                            width: `${pct}%`,
                            backgroundColor: watched ? '#2E9E6B' : 'rgba(226, 229, 234, 0.92)',
                          }}
                        />
                      </div>
                    )}

                    <div className="tv-card-body p-2.5 space-y-0.5">
                      <div className="text-xs md:text-sm font-extrabold text-white line-clamp-2 leading-snug">
                        {idx + 1}、{ep.title}
                      </div>
                      {ep.date && (
                        <div className="text-[10px] font-bold text-white/65 tabular-nums">{ep.date}</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </HorizontalScrollRow>
              </>
            )}
          </section>
        )}

        {!show && scanning && (
          <div
            className="rounded-2xl border border-white/15 p-10 flex flex-col items-center gap-2 text-xs font-bold text-white/80"
            style={{ backgroundColor: 'rgba(255, 255, 255, 0.10)' }}
          >
            <Loader2 className="h-6 w-6 animate-spin text-white" />
            正在扫描目录与刮削信息…
          </div>
        )}
      </div>

      {/* 演员精简资料弹窗（支持遥控器确认/返回关闭并恢复原焦点） */}
      {selectedActor && (
        <div
          data-tv-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.62)' }}
          onClick={() => {
            setSelectedActor(null);
            window.setTimeout(() => lastActorBtnRef.current?.focus({ preventScroll: true }), 30);
          }}
        >
          <div
            className="w-full max-w-md rounded-[26px] border border-white/25 p-5 text-white shadow-2xl space-y-4 backdrop-blur-xl animate-pop-up"
            style={{ backgroundColor: 'rgba(18, 30, 44, 0.94)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-4">
              <div className="h-24 w-24 shrink-0 overflow-hidden rounded-2xl border-2 border-white/35 bg-[#1D2A3A] shadow-lg">
                <CloudImage
                  fileId={selectedActor.thumbFileId}
                  directUrl={selectedActor.thumb}
                  alt={selectedActor.name}
                  className="h-full w-full object-cover"
                  placeholder={<User className="h-9 w-9 text-white/60" />}
                />
              </div>
              <div className="min-w-0 flex-1 space-y-1.5 pt-0.5">
                <div className="text-lg font-extrabold text-white leading-tight">{selectedActor.name}</div>
                {selectedActor.originalName && (
                  <div className="text-xs font-bold text-white/70">{selectedActor.originalName}</div>
                )}
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {selectedActor.role && (
                    <span className="rounded-full border border-white/30 bg-white/12 px-2.5 py-0.5 text-[11px] font-bold text-white">
                      {selectedActor.role}
                    </span>
                  )}
                  {selectedActor.birthday && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-white/8 px-2.5 py-0.5 text-[11px] font-bold text-white/85 tabular-nums">
                      <Calendar className="h-3 w-3 text-white/70" />
                      {selectedActor.birthday}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-white/12 bg-white/8 px-3.5 py-3 text-xs font-medium text-white/90 leading-relaxed">
              {selectedActor.bio || '该成员的详细简介暂未写入刮削文件（tvshow.nfo），后续刷新目录后将自动展示。'}
            </div>

            {selectedActor.works && selectedActor.works.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-white/65 mr-0.5">代表作：</span>
                {selectedActor.works.slice(0, 4).map((w) => (
                  <span
                    key={w}
                    className="rounded-full border border-white/20 bg-white/10 px-2.5 py-0.5 text-[11px] font-bold text-white/90"
                  >
                    {w}
                  </span>
                ))}
              </div>
            )}

            <button
              ref={closeActorBtnRef}
              type="button"
              data-tv-focusable="true"
              onClick={() => {
                setSelectedActor(null);
                window.setTimeout(() => lastActorBtnRef.current?.focus({ preventScroll: true }), 30);
              }}
              className="w-full rounded-xl bg-white text-[#141E2B] py-2.5 text-sm font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer shadow"
            >
              <X className="h-4 w-4" />
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
