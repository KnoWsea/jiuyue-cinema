import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import {
  AlertCircle,
  Award,
  BarChart3,
  CalendarHeart,
  Check,
  CheckCircle2,
  Cloud,
  Dices,
  Eye,
  Film,
  FolderHeart,
  ImageDown,
  Layers,
  ListPlus,
  Loader2,
  LogIn,
  MessageSquare,
  MessageSquareText,
  Play,
  RefreshCw,
  Smartphone,
  Sparkles,
  Star,
  Tv,
  User,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { CloudImage } from '../components/CloudImage';
import { CollectionDetailModal } from '../components/CollectionsAndPlaylistsModal';
import { HorizontalScrollRow } from '../components/HorizontalScrollRow';
import { PetMascot } from '../components/PetMascot';
import { RandomEpisodeModal } from '../components/RandomEpisodeModal';
import { RemoteControlModal } from '../components/RemoteControlModal';
import { SearchBar } from '../components/SearchBar';
import { SubtitleSearchModal } from '../components/SubtitleSearchModal';
import { TvChannelModal } from '../components/TvChannelModal';
import { prefetchEpisodeStream } from '../engine/cloud189';
import {
  buildUniverseCollections,
  collectOnThisDayEpisodes,
  type UniverseCollection,
} from '../engine/discoveryEngine';
import { estimateResumeByteOffset, estimateResumeRatio } from '../engine/hotStreamCache';
import { getCachedEpisodeDuration } from '../engine/durationCache';
import {
  collectGodEpisodes,
  collectRecentEpisodes,
  getEpisodeMoments,
  getOtherFamilyStatusForEpisode,
} from '../engine/familySocialService';
import { getShowDisplayTitles, isEpisodeWatched } from '../engine/library';
import { formatProgressDurationPair } from '../engine/progressService';
import { searchLibrary } from '../engine/search';
import { focusAndSmoothScrollToTop } from '../engine/tvNavigation';
import { useCinema } from '../store/useCinemaStore';
import type { Episode, FamilyPlaylist, PlaybackProgress, Season, ShowData } from '../types';

interface ContinueItem {
  show: ShowData;
  season: Season;
  episode: Episode;
  index: number;
  progress: PlaybackProgress;
}

export const HomePage: React.FC = () => {
  const {
    isTv,
    authStatus,
    user,
    cloudSession,
    syncConfig,
    syncingCloudSession,
    loginCloud,
    pullSharedCloudSessionNow,
    accountSession,
    openAccountModal,
    roots,
    shows,
    scanningIds,
    discoveringRoots,
    discoverAndScanBackupRoots,
    coverCacheState,
    startCacheAllCovers,
    dismissCoverCacheFailures,
    progressMap,
    familySocial,
    familyMembers,
    availableUpdate,
    navigate,
    switchTab,
    saveHomeReturnState,
    peekHomeReturnState,
    consumeHomeReturnState,
    showToast,
  } = useCinema();

  const anyScanning = discoveringRoots || Object.values(scanningIds).some(Boolean);
  const cloudLoggedIn = authStatus === 'logged_in';

  const topBarRef = useRef<HTMLDivElement | null>(null);
  const topTabBtnRef = useRef<HTMLButtonElement | null>(null);
  const confirmAppExitBtnRef = useRef<HTMLButtonElement | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [exitAppModalOpen, setExitAppModalOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState(() => {
    const snap = peekHomeReturnState();
    return snap?.pendingRestore ? snap.searchQuery || '' : '';
  });
  const [restoredHighlightKey, setRestoredHighlightKey] = useState<string | null>(null);
  const [coverBtnHovered, setCoverBtnHovered] = useState(false);
  const [gachaOpen, setGachaOpen] = useState(false);
  const [tvModalOpen, setTvModalOpen] = useState(false);
  const [subSearchOpen, setSubSearchOpen] = useState(false);
  const [remoteModalOpen, setRemoteModalOpen] = useState(false);
  const [activeUniverse, setActiveUniverse] = useState<UniverseCollection | null>(null);
  const [activePlaylist, setActivePlaylist] = useState<FamilyPlaylist | null>(null);
  const [recentSortMode, setRecentSortMode] = useState<'upload' | 'aired'>('upload');
  const godSectionRef = useRef<HTMLElement | null>(null);

  const onThisDay = useMemo(
    () => (cloudLoggedIn ? collectOnThisDayEpisodes(shows) : null),
    [cloudLoggedIn, shows]
  );

  const universeCollections = useMemo(
    () => (cloudLoggedIn ? buildUniverseCollections(shows, progressMap) : []),
    [cloudLoggedIn, progressMap, shows]
  );

  const activeFamilyPlaylists = useMemo(
    () => (familySocial.playlists || []).filter((p) => !p.deleted),
    [familySocial.playlists]
  );

  const openFromHome = useCallback(
    (focusKey: string, nextRoute: Parameters<typeof navigate>[0]) => {
      const sy = Math.max(
        window.scrollY || 0,
        document.documentElement.scrollTop || 0,
        document.body.scrollTop || 0
      );
      saveHomeReturnState({ scrollY: sy, searchQuery, focusKey });
      navigate(nextRoute);
    },
    [navigate, saveHomeReturnState, searchQuery]
  );

  // 从详情页 / 播放页返回片库首页时，自动定位回刚才点击进去的影片位置并恢复焦点/高亮点击态
  useLayoutEffect(() => {
    const snap = peekHomeReturnState();
    if (!snap?.pendingRestore) return;

    const applyScroll = (y: number) => {
      window.scrollTo(0, y);
      document.documentElement.scrollTop = y;
      document.body.scrollTop = y;
    };

    const restoreOnce = (finalize: boolean) => {
      if (snap.scrollY > 0) {
        applyScroll(snap.scrollY);
      }
      const targetEl = snap.focusKey ? cardRefs.current[snap.focusKey] : null;
      if (targetEl) {
        const rect = targetEl.getBoundingClientRect();
        const vh = window.innerHeight || 720;
        // 若因继续观看行新增/高度变化导致该卡片偏出可视区，自动微调滚动使其稳稳落在视野中上部
        if (rect.top < 36 || rect.bottom > vh - 56) {
          const curY = Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0, document.body.scrollTop || 0);
          const desiredY = Math.max(0, curY + rect.top - Math.round(vh * 0.32));
          applyScroll(desiredY);
        }
        // 若位于横向继续观看行，顺便水平滚入视野
        const hRow = targetEl.closest<HTMLElement>('[data-tv-row="true"]');
        if (hRow && hRow.scrollWidth > hRow.clientWidth + 4) {
          const maxLeft = Math.max(0, hRow.scrollWidth - hRow.clientWidth);
          const centered = targetEl.offsetLeft + targetEl.offsetWidth / 2 - hRow.clientWidth / 2;
          hRow.scrollLeft = Math.max(0, Math.min(maxLeft, centered));
        }
        if (isTv) {
          targetEl.focus({ preventScroll: true });
          const prevs = document.getElementsByClassName('tv-focused');
          for (let i = prevs.length - 1; i >= 0; i--) {
            if (prevs[i] !== targetEl) prevs[i].classList.remove('tv-focused');
          }
          targetEl.classList.add('tv-focused');
        } else if (finalize && snap.focusKey) {
          setRestoredHighlightKey(snap.focusKey);
        }
      }
      if (finalize) {
        consumeHomeReturnState();
      }
    };

    restoreOnce(false);
    const raf = window.requestAnimationFrame(() => restoreOnce(false));
    const t1 = window.setTimeout(() => restoreOnce(true), 70);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t1);
    };
  }, [consumeHomeReturnState, isTv, peekHomeReturnState]);

  // 手机/桌面端返回后的轻微高亮定位提示，950ms 后自然淡出
  useEffect(() => {
    if (!restoredHighlightKey) return;
    const t = window.setTimeout(() => setRestoredHighlightKey(null), 950);
    return () => window.clearTimeout(t);
  }, [restoredHighlightKey]);

  const coverPct =
    coverCacheState.total > 0
      ? Math.min(100, Math.max(0, Math.round((coverCacheState.done / coverCacheState.total) * 100)))
      : 0;

  const trimmedQuery = searchQuery.trim();
  const searchResult = useMemo(
    () => (cloudLoggedIn && trimmedQuery ? searchLibrary(roots, shows, trimmedQuery, 'fuzzy', 80) : null),
    [cloudLoggedIn, roots, shows, trimmedQuery]
  );

  // 投影仪主页返回键逻辑：
  // 1. 退出确认框已打开 -> 关闭确认框
  // 2. 光标不在顶部 Tab 卡片内 -> 平滑滚回顶部并把光标切到最顶部第一个 Tab（「目录」）
  // 3. 光标已在顶部 Tab 卡片内 -> 弹出「退出 / 取消」确认框（默认光标停在「退出」）
  useEffect(() => {
    if (!isTv) return;
    const win = window as unknown as { __jycHomeBack?: () => boolean };
    win.__jycHomeBack = () => {
      if (exitAppModalOpen) {
        setExitAppModalOpen(false);
        window.setTimeout(() => topTabBtnRef.current?.focus({ preventScroll: true }), 30);
        return true;
      }
      if (tvModalOpen || subSearchOpen || remoteModalOpen || activeUniverse || activePlaylist || gachaOpen) {
        setTvModalOpen(false);
        setSubSearchOpen(false);
        setRemoteModalOpen(false);
        setActiveUniverse(null);
        setActivePlaylist(null);
        setGachaOpen(false);
        return true;
      }
      if (searchQuery.trim()) {
        setSearchQuery('');
        return true;
      }
      const active = document.activeElement as HTMLElement | null;
      const inTopBar = Boolean(active && topBarRef.current && topBarRef.current.contains(active));
      const pageTop = Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0, document.body.scrollTop || 0);
      if ((!inTopBar || pageTop > 16) && topTabBtnRef.current) {
        focusAndSmoothScrollToTop(topTabBtnRef.current, 340);
        return true;
      }
      setExitAppModalOpen(true);
      return true;
    };
    return () => {
      delete win.__jycHomeBack;
    };
  }, [exitAppModalOpen, isTv, searchQuery]);

  useEffect(() => {
    if (!exitAppModalOpen) return;
    const t = window.setTimeout(() => {
      confirmAppExitBtnRef.current?.focus({ preventScroll: true });
    }, 40);
    return () => window.clearTimeout(t);
  }, [exitAppModalOpen]);

  const confirmExitApp = () => {
    setExitAppModalOpen(false);
    if (Capacitor.isNativePlatform()) {
      void CapApp.exitApp().catch(() => CapApp.minimizeApp().catch(() => {}));
    }
  };

  const cloudDaysLeft = useMemo(() => {
    if (!cloudSession?.expiresAt) return null;
    return Math.max(0, Math.ceil((cloudSession.expiresAt - Date.now()) / (24 * 60 * 60 * 1000)));
  }, [cloudSession]);

  // 继续观看：每个片（rootId）只展示最新一条未看完的记录
  const continueList = useMemo<ContinueItem[]>(() => {
    if (!cloudLoggedIn) return [];
    const entries = Object.values(progressMap)
      .filter((p) => !isEpisodeWatched(p) && p.position >= 5)
      .sort((a, b) => b.updatedAt - a.updatedAt);

    const seenRoots = new Set<string>();
    const list: ContinueItem[] = [];
    for (const p of entries) {
      if (seenRoots.has(p.rootId)) continue;
      const show = shows[p.rootId];
      if (!show) continue;
      const season =
        show.seasons.find((s) => s.key === p.seasonKey) ||
        show.seasons.find((s) => s.episodes.some((e) => e.fileId === p.fileId));
      if (!season) continue;
      const idx = season.episodes.findIndex((e) => e.fileId === p.fileId);
      if (idx < 0) continue;
      seenRoots.add(p.rootId);
      list.push({ show, season, episode: season.episodes[idx], index: idx, progress: p });
      if (list.length >= 10) break;
    }
    return list;
  }, [cloudLoggedIn, progressMap, shows]);

  // 最近上新（最多 10 集）与 家庭神回精选
  const recentData = useMemo(
    () => (cloudLoggedIn ? collectRecentEpisodes(shows, recentSortMode, 10) : { items: [], hasUploadTimes: false }),
    [cloudLoggedIn, recentSortMode, shows]
  );

  const godEpisodes = useMemo(
    () => (cloudLoggedIn ? collectGodEpisodes(shows, familySocial) : []),
    [cloudLoggedIn, familySocial, shows]
  );

  const hasFamily = familyMembers.length > 0;

  // 静默预热首页「继续观看」首条剧集的直链与续播点本地磁盘缓存，点击即可秒播
  const topContinue = continueList[0];
  const topContinueFileId = topContinue?.episode.fileId || '';
  const topContinueSize = topContinue?.episode.size || 0;
  const topContinuePos = topContinue?.progress.position || 0;
  const topContinueDur = topContinue?.progress.duration || topContinue?.episode.duration || 0;
  useEffect(() => {
    if (!cloudLoggedIn || !topContinueFileId) return;
    const t = window.setTimeout(() => {
      const ratio = estimateResumeRatio(topContinuePos, topContinueDur);
      const offsetBytes = estimateResumeByteOffset(topContinueSize, topContinuePos, topContinueDur);
      if (ratio > 0.002 && offsetBytes > 1024 * 1024) {
        void prefetchEpisodeStream(topContinueFileId, {
          warmupOffsetBytes: offsetBytes,
          warmupResumeRatio: ratio,
          warmupResumeChunks: 16,
          backgroundPriority: true,
          skipIfDiskCached: true,
        });
      } else {
        void prefetchEpisodeStream(topContinueFileId, {
          warmupHeadChunks: 16,
          backgroundPriority: true,
          skipIfDiskCached: true,
        });
      }
    }, 800);
    return () => window.clearTimeout(t);
  }, [cloudLoggedIn, topContinueDur, topContinueFileId, topContinuePos, topContinueSize]);

  return (
    <div
      className={`mx-auto ${isTv ? 'max-w-7xl px-8 pt-6 pb-12' : 'max-w-md md:max-w-5xl px-4 md:px-6 pt-4 md:pt-6 pb-28 md:pb-12'} space-y-5`}
    >
      {/* 舒展顶栏：第一行只放品牌与操作按钮，第二行放云盘状态与账号胶囊，彻底消除手机端挤压与遮挡 */}
      <header className="bistro-card p-3 sm:p-3.5 md:p-4 space-y-2.5">
        <div className="flex items-start justify-between gap-2 sm:gap-3">
          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0 h-9 sm:h-10">
            <PetMascot variant="duo" className="h-9 w-9 sm:h-10 sm:w-10 rounded-xl border border-white/20 shrink-0" />
            <h1 className="text-base sm:text-lg font-extrabold text-white whitespace-nowrap leading-none">四宝影院</h1>
          </div>

          <div ref={topBarRef} data-tv-row="true" className="flex items-start gap-1.5 sm:gap-2 shrink-0">
            {isTv && (
              <>
                <button
                  ref={topTabBtnRef}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => switchTab('library')}
                  className="bistro-btn-soft inline-flex items-center gap-1.5 h-9 px-3 text-xs font-extrabold whitespace-nowrap"
                >
                  <FolderHeart className="h-3.5 w-3.5" />
                  <span>目录</span>
                </button>
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => switchTab('mine')}
                  className="relative bistro-btn-soft inline-flex items-center gap-1.5 h-9 px-3 text-xs font-extrabold whitespace-nowrap"
                >
                  <User className="h-3.5 w-3.5" />
                  <span>我的</span>
                  {availableUpdate && (
                    <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-white ring-2 ring-[#101A26]" />
                  )}
                </button>
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={openAccountModal}
                  className={`inline-flex items-center gap-1.5 rounded-xl h-9 px-3 text-xs font-extrabold cursor-pointer whitespace-nowrap border ${
                    accountSession
                      ? 'bg-[#2E9E6B]/25 text-[#8CE6B4] border-[#2E9E6B]/45'
                      : 'bg-white/12 text-white/90 border-white/20'
                  }`}
                >
                  {accountSession ? <UserCheck className="h-3.5 w-3.5" /> : <UserPlus className="h-3.5 w-3.5" />}
                  <span>{accountSession ? accountSession.username : '登录'}</span>
                </button>
              </>
            )}

            {cloudLoggedIn && (
              <div
                className="relative flex flex-col items-stretch"
                onMouseEnter={() => setCoverBtnHovered(true)}
                onMouseLeave={() => setCoverBtnHovered(false)}
              >
                <button
                  type="button"
                  data-tv-focusable="true"
                  onFocus={() => setCoverBtnHovered(true)}
                  onBlur={() => setCoverBtnHovered(false)}
                  onClick={() => void startCacheAllCovers()}
                  title={
                    coverCacheState.allCached
                      ? '已经缓存所有封面'
                      : '后台缓存全部片库封面，不影响观影'
                  }
                  aria-label={coverCacheState.allCached ? '已经缓存所有封面' : '缓存所有封面'}
                  className={`inline-flex items-center justify-center gap-1 sm:gap-1.5 rounded-xl h-9 px-2.5 sm:px-3 text-[11px] sm:text-xs font-extrabold cursor-pointer whitespace-nowrap border transition-colors tabular-nums ${
                    coverCacheState.allCached && !coverCacheState.running
                      ? 'bg-[#2E9E6B]/22 text-[#A7F3CB] border-[#2E9E6B]/45 hover:bg-[#2E9E6B]/30'
                      : 'bistro-btn-soft'
                  }`}
                >
                  {coverCacheState.running ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#8CE6B4] shrink-0" />
                  ) : coverCacheState.allCached ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#8CE6B4] shrink-0" />
                  ) : (
                    <ImageDown className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className={isTv ? '' : 'hidden sm:inline'}>
                    {coverCacheState.running ? `缓存中 ${coverPct}%` : '缓存所有封面'}
                  </span>
                  {!isTv && (
                    <span className="sm:hidden">
                      {coverCacheState.running ? `${coverPct}%` : '缓存封面'}
                    </span>
                  )}
                </button>

                {/* 已全部缓存时，hover / 遥控器聚焦立即浮现明确提示 */}
                {coverBtnHovered && coverCacheState.allCached && !coverCacheState.running && (
                  <div
                    role="tooltip"
                    className="pointer-events-none absolute left-1/2 top-full z-30 mt-1.5 -translate-x-1/2 whitespace-nowrap rounded-lg border border-[#2E9E6B]/50 px-2.5 py-1 text-[11px] font-extrabold text-[#A7F3CB] shadow-lg"
                    style={{ backgroundColor: 'rgba(13, 22, 34, 0.96)' }}
                  >
                    已经缓存所有封面
                  </div>
                )}

                {/* 点击后在按钮正下方展示后台下载进度条（不阻挡点选其他视频观看） */}
                {(coverCacheState.running || coverCacheState.checking) && (
                  <div className="pointer-events-none mt-1.5 w-full space-y-0.5">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                      <div
                        className="h-full rounded-full bg-[#8CE6B4] transition-all duration-150"
                        style={{ width: `${coverCacheState.checking ? 12 : Math.max(4, coverPct)}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-center sm:justify-between text-[10px] font-bold text-white/75 tabular-nums leading-none">
                      <span>
                        {coverCacheState.checking
                          ? '检查中…'
                          : `${coverCacheState.done}/${coverCacheState.total}`}
                      </span>
                      <span className="hidden sm:inline">{coverPct}%</span>
                    </div>
                  </div>
                )}
              </div>
            )}

            {cloudLoggedIn ? (
              <button
                type="button"
                data-tv-focusable="true"
                disabled={anyScanning}
                onClick={() => void discoverAndScanBackupRoots(false)}
                className="bistro-btn-soft inline-flex items-center gap-1 sm:gap-1.5 h-9 px-2.5 sm:px-3 text-[11px] sm:text-xs font-extrabold disabled:opacity-60 whitespace-nowrap"
                aria-label="刷新片库"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${anyScanning ? 'animate-spin' : ''}`} />
                <span>刷新</span>
              </button>
            ) : (
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => void loginCloud()}
                className="bistro-btn-primary inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-extrabold whitespace-nowrap"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>登录云盘</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-xl bg-white/8 border border-white/12 px-3 py-2 text-[11px] font-bold text-white/80 tabular-nums">
          <div className="min-w-0 flex-1 flex items-center gap-2 truncate">
            <span className="truncate">
              {cloudLoggedIn
                ? `天翼云盘 · ${user?.nickname || user?.loginName || '已连'}`
                : authStatus === 'checking'
                  ? '正在检查天翼云盘…'
                  : '未登录天翼云盘'}
            </span>
            {cloudLoggedIn && cloudDaysLeft !== null && (
              <span
                className={`shrink-0 whitespace-nowrap font-extrabold ${
                  cloudDaysLeft <= 5 ? 'text-white' : 'text-[#8CE6B4]'
                }`}
              >
                剩约{cloudDaysLeft}天
              </span>
            )}
          </div>

          {!isTv && (
            <button
              type="button"
              onClick={openAccountModal}
              className={`shrink-0 inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-extrabold cursor-pointer whitespace-nowrap border ${
                accountSession
                  ? 'bg-[#2E9E6B]/25 text-[#8CE6B4] border-[#2E9E6B]/45'
                  : 'bg-white/12 text-white/90 border-white/20'
              }`}
            >
              {accountSession ? <UserCheck className="h-3 w-3" /> : <UserPlus className="h-3 w-3" />}
              <span className="max-w-[96px] truncate">{accountSession ? accountSession.username : '登录账号'}</span>
            </button>
          )}
        </div>

        {/* 若封面缓存存在失败项，精确列出对应影片/季/集与原因，方便排查或刷新片库 */}
        {!coverCacheState.running && coverCacheState.failedItems.length > 0 && (
          <div className="rounded-xl border border-amber-400/35 bg-amber-500/12 px-3 py-2 text-[11px] text-amber-100 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-extrabold text-amber-200 min-w-0">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  有 {coverCacheState.failedItems.length} 张封面缓存失败（可点「刷新」同步目录或重试）
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => void startCacheAllCovers()}
                  className="rounded-lg bg-amber-400/20 hover:bg-amber-400/30 border border-amber-300/35 px-2 py-0.5 text-[10px] font-extrabold text-amber-100 cursor-pointer"
                >
                  重试
                </button>
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={dismissCoverCacheFailures}
                  className="flex h-5 w-5 items-center justify-center rounded-full hover:bg-white/15 text-amber-200/85 cursor-pointer"
                  aria-label="关闭失败提示"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <ul className="space-y-0.5 text-[10.5px] font-medium text-amber-100/90 leading-snug">
              {coverCacheState.failedItems.slice(0, 6).map((item) => (
                <li key={item.key} className="truncate">
                  · {item.label}（{item.reason}）
                </li>
              ))}
              {coverCacheState.failedItems.length > 6 && (
                <li className="text-amber-200/75">
                  … 其余 {coverCacheState.failedItems.length - 6} 项省略
                </li>
              )}
            </ul>
          </div>
        )}
      </header>

      {/* 未登录天翼云盘时不显示任何片库与观看记录 */}
      {!cloudLoggedIn ? (
        authStatus === 'checking' ? (
          <section className="bistro-card p-10 flex flex-col items-center gap-2 text-xs font-bold text-white/80">
            <Loader2 className="h-6 w-6 animate-spin text-white" />
            正在验证天翼云盘登录状态…
          </section>
        ) : (
          <section className="bistro-card p-6 md:p-8 flex flex-col md:flex-row items-center gap-5 text-center md:text-left">
            <PetMascot variant="gaogao" className="h-20 w-20 rounded-2xl shrink-0" />
            <div className="flex-1 space-y-2">
              <h2 className="text-base md:text-lg font-extrabold text-white">
                登录后即可查看天翼云盘片库与观看记录
              </h2>
              <p className="text-xs font-bold text-white/75 leading-relaxed">
                直连你的天翼云盘原画播放，登录后自动扫描 <code className="rounded bg-white/15 px-1.5 py-0.5 text-white">/我的备份</code> 下所有包含视频的文件夹，免手动选目录。
                {syncConfig ? ' 任意一端登录天翼云盘后会自动加密同步至家庭共享，其余设备免扫码直连。' : ''}
              </p>
              <div className="pt-2 flex flex-wrap items-center justify-center md:justify-start gap-2.5">
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => void loginCloud()}
                  className="bistro-btn-primary inline-flex items-center gap-2 px-6 py-3 text-sm font-extrabold"
                >
                  <Cloud className="h-4 w-4" />
                  立即登录天翼云盘
                </button>
                {syncConfig && (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    disabled={syncingCloudSession}
                    onClick={() => void pullSharedCloudSessionNow(true)}
                    className="bistro-btn-soft inline-flex items-center gap-2 px-4 py-3 text-xs font-extrabold text-white disabled:opacity-60"
                  >
                    <RefreshCw className={`h-4 w-4 ${syncingCloudSession ? 'animate-spin' : ''}`} />
                    {syncingCloudSession ? '同步登录态中…' : '同步家庭云盘登录态'}
                  </button>
                )}
              </div>
            </div>
          </section>
        )
      ) : (
        <>
          {/* 全片库智能搜索栏：精确命中置顶 + 模糊/多词自动补充，同时检索片源与剧集 */}
          {roots.length > 0 && (
            <div className="space-y-2.5">
              <SearchBar
                value={searchQuery}
                onChange={setSearchQuery}
                isTv={isTv}
                placeholder="搜索全部影片、剧集标题、演员或日期（如 2026 名侦探）…"
              />

              {/* 快捷趣味功能条：四宝电视台 / 下饭抽一集 / 搜台词空降 / 无线遥控 / 神回精选 / 观影报告 */}
              {!trimmedQuery && (
                <div data-tv-row="true" className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => setTvModalOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-2xl border border-violet-300/45 bg-violet-500/20 hover:bg-violet-500/30 px-3.5 py-2 text-xs font-extrabold text-violet-100 shadow-sm cursor-pointer transition-colors"
                  >
                    <Tv className="h-3.5 w-3.5 text-violet-200 shrink-0" />
                    <span>四宝电视台</span>
                  </button>

                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => setGachaOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-2xl border border-amber-300/40 bg-amber-400/16 hover:bg-amber-400/24 px-3.5 py-2 text-xs font-extrabold text-amber-100 shadow-sm cursor-pointer transition-colors"
                  >
                    <Dices className="h-3.5 w-3.5 text-amber-300 shrink-0" />
                    <span>下饭抽一集</span>
                  </button>

                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => setSubSearchOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-2xl border border-sky-300/40 bg-sky-500/16 hover:bg-sky-500/26 px-3.5 py-2 text-xs font-extrabold text-sky-100 shadow-sm cursor-pointer transition-colors"
                  >
                    <MessageSquareText className="h-3.5 w-3.5 text-sky-300 shrink-0" />
                    <span>搜台词空降</span>
                  </button>

                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => setRemoteModalOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-2xl border border-emerald-300/40 bg-emerald-500/16 hover:bg-emerald-500/26 px-3.5 py-2 text-xs font-extrabold text-emerald-100 shadow-sm cursor-pointer transition-colors"
                  >
                    <Smartphone className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
                    <span>{isTv ? '手机遥控配对' : '遥控投影仪'}</span>
                  </button>

                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => {
                      if (godEpisodes.length > 0 && godSectionRef.current) {
                        godSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      } else {
                        showToast('在播放页或详情页给喜欢的剧集点「⭐ 打分/神回」，就会自动收录到这里！');
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-2xl border border-rose-300/35 bg-rose-400/14 hover:bg-rose-400/22 px-3.5 py-2 text-xs font-extrabold text-rose-100 shadow-sm cursor-pointer transition-colors tabular-nums"
                  >
                    <Award className="h-3.5 w-3.5 text-rose-300 shrink-0" />
                    <span>神回精选{godEpisodes.length > 0 ? ` (${godEpisodes.length})` : ''}</span>
                  </button>

                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => switchTab('mine')}
                    className="inline-flex items-center gap-1.5 rounded-2xl border border-white/25 bg-white/10 hover:bg-white/18 px-3.5 py-2 text-xs font-extrabold text-white shadow-sm cursor-pointer transition-colors"
                  >
                    <BarChart3 className="h-3.5 w-3.5 text-amber-200 shrink-0" />
                    <span>四宝装扮 &amp; 报告</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {searchResult ? (
            <section className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs md:text-sm font-extrabold text-white">
                  搜索「{trimmedQuery}」
                </div>
                <div className="text-[11px] font-bold text-white/70 tabular-nums">
                  {searchResult.shows.length} 部影片 · {searchResult.totalEpisodes} 集
                  {searchResult.totalEpisodes > searchResult.episodes.length
                    ? `（展示前 ${searchResult.episodes.length} 集）`
                    : ''}
                </div>
              </div>

              {searchResult.shows.length === 0 && searchResult.episodes.length === 0 ? (
                <div className="bistro-card p-8 flex flex-col items-center text-center gap-2.5">
                  <div className="text-sm font-extrabold text-white">未找到与「{trimmedQuery}」相关的影片或剧集</div>
                  <div className="text-xs font-bold text-white/70">
                    可尝试减少关键词、改用年份日期（如 202612）或点顶部刷新同步最新片库。
                  </div>
                </div>
              ) : (
                <>
                  {searchResult.shows.length > 0 && (
                    <div className="space-y-3">
                      <h2 className="text-sm md:text-base font-extrabold text-white">
                        匹配片源（{searchResult.shows.length}）
                      </h2>
                      <div
                        className={
                          isTv
                            ? 'tv-library-grid pt-1'
                            : 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5 md:gap-4'
                        }
                      >
                        {searchResult.shows.map(({ root, show, matchHint }) => {
                          const { primary: displayTitle, secondary: subTitle } = getShowDisplayTitles(root.name, show?.meta);
                          const focusKey = `search-show:${root.id}`;
                          const openShow = () => openFromHome(focusKey, { name: 'show', rootId: root.id });
                          return (
                            <div
                              key={root.id}
                              ref={(el) => {
                                cardRefs.current[focusKey] = el;
                              }}
                              role="button"
                              tabIndex={0}
                              data-tv-focusable="true"
                              onClick={openShow}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ' || e.key === 'Select' || e.keyCode === 13 || e.keyCode === 23 || e.keyCode === 66) {
                                  e.preventDefault();
                                  openShow();
                                }
                              }}
                              className={`tv-card group bistro-card overflow-hidden text-left cursor-pointer block w-full h-full transition-shadow duration-300 ${
                                restoredHighlightKey === focusKey ? 'ring-2 ring-white/80 shadow-[0_0_24px_rgba(255,255,255,0.28)]' : ''
                              }`}
                            >
                              <div className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'h-48 sm:h-52'}`}>
                                <CloudImage
                                  fileId={show?.posterFileId || show?.fanartFileId}
                                  directUrl={show?.fallbackImage}
                                  alt={displayTitle}
                                  className="absolute inset-0 h-full w-full object-cover object-center group-hover:scale-105 transition-transform duration-300"
                                  placeholder={
                                    <div className="flex flex-col items-center gap-2 p-4 text-center">
                                      <Film className="h-8 w-8 text-white/50" />
                                      <span className="text-xs font-extrabold text-white/75">{displayTitle}</span>
                                    </div>
                                  }
                                />
                                <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/75 to-transparent" />
                                {matchHint && (
                                  <span className="absolute left-2 top-2 rounded-lg bg-sky-500/85 px-2 py-0.5 text-[10px] font-extrabold text-white shadow">
                                    {matchHint}
                                  </span>
                                )}
                                {show && (
                                  <span className="absolute right-2 bottom-2 rounded-lg bg-black/70 px-2 py-0.5 text-[10px] font-extrabold text-white tabular-nums">
                                    {show.seasons.length > 0 ? `${show.seasons.length} 季 · ` : ''}
                                    {show.episodeCount} 集
                                  </span>
                                )}
                              </div>
                              <div className="tv-card-body w-full p-3 space-y-0.5">
                                <div className="text-sm font-extrabold text-white truncate">{displayTitle}</div>
                                <div className="text-[11px] font-medium text-white/65 truncate min-h-[1rem]">
                                  {subTitle || '\u00A0'}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {searchResult.episodes.length > 0 && (
                    <div className="space-y-3">
                      <h2 className="text-sm md:text-base font-extrabold text-white">
                        匹配剧集（{searchResult.totalEpisodes}）
                      </h2>
                      <div
                        className={
                          isTv
                            ? 'tv-library-grid pt-1'
                            : 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5 md:gap-4'
                        }
                      >
                        {searchResult.episodes.map(({ show, season, episode, index }) => {
                          const prog = progressMap[episode.fileId];
                          const watched = isEpisodeWatched(prog);
                          const totalDur = episode.duration || prog?.duration || getCachedEpisodeDuration(episode.fileId) || 0;
                          const playedSec = watched ? totalDur : prog?.position || 0;
                          const durationLabel = formatProgressDurationPair(playedSec, totalDur);
                          const showName = getShowDisplayTitles(show.root.name, show.meta).primary;
                          const focusKey = `search-ep:${show.root.id}:${episode.fileId}`;
                          const openEp = () =>
                            openFromHome(focusKey, {
                              name: 'player',
                              rootId: show.root.id,
                              seasonKey: season.key,
                              fileId: episode.fileId,
                            });
                          return (
                            <div
                              key={`${show.root.id}_${episode.fileId}`}
                              ref={(el) => {
                                cardRefs.current[focusKey] = el;
                              }}
                              role="button"
                              tabIndex={0}
                              data-tv-focusable="true"
                              onClick={openEp}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ' || e.key === 'Select' || e.keyCode === 13 || e.keyCode === 23 || e.keyCode === 66) {
                                  e.preventDefault();
                                  openEp();
                                }
                              }}
                              className={`tv-card group bistro-card overflow-hidden text-left cursor-pointer block w-full h-full transition-shadow duration-300 ${
                                restoredHighlightKey === focusKey ? 'ring-2 ring-white/80 shadow-[0_0_24px_rgba(255,255,255,0.28)]' : ''
                              }`}
                            >
                              <div className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'aspect-video'}`}>
                                <CloudImage
                                  fileId={episode.coverFileId}
                                  directUrl={episode.thumbUrl}
                                  fallbackUrl={show.fallbackImage}
                                  alt={episode.title}
                                  className="absolute inset-0 h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                                  placeholder={<Film className="h-6 w-6 text-white/50" />}
                                />
                                <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
                                <span className="absolute left-2 top-2 rounded-lg bg-black/70 px-2 py-0.5 text-[10px] font-extrabold text-white">
                                  {showName} · {season.label}
                                </span>
                                {watched && (
                                  <span
                                    className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-[#2E9E6B] text-white shadow"
                                    title="已看完"
                                  >
                                    <Check className="h-3 w-3" strokeWidth={3} />
                                  </span>
                                )}
                                <span
                                  className="absolute right-0 bottom-0 rounded-tl-md px-1.5 py-0.5 text-[10px] leading-tight font-extrabold text-white tabular-nums tracking-tight"
                                  style={{ backgroundColor: 'rgba(0, 0, 0, 0.74)' }}
                                >
                                  {durationLabel}
                                </span>
                              </div>
                              <div className="tv-card-body w-full p-3 space-y-0.5">
                                <div className="text-xs font-extrabold text-white truncate">
                                  {index + 1}、{episode.title}
                                </div>
                                <div className="text-[10px] font-medium text-white/65 truncate min-h-[1rem] tabular-nums">
                                  {episode.date || '\u00A0'}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          ) : (
            <>
          {/* 继续观看（每部片只保留 1 条最新记录；TV 版与片库保持完全一致的 w-64 16:9 尺寸） */}
          {continueList.length > 0 && (
            <section className={isTv ? 'space-y-1.5' : 'space-y-3'}>
              <div className="flex items-center justify-between">
                <h2 className="text-base font-extrabold text-white">继续观看</h2>
                <span className="text-[11px] font-bold text-white/65">每部影片显示最新进度</span>
              </div>
              <HorizontalScrollRow
                isTv={isTv}
                dataTvEntry="first"
                className={
                  isTv
                    ? 'flex gap-4 overflow-x-auto pt-3.5 pb-4 px-3 -mx-3 no-scrollbar'
                    : 'flex gap-4 overflow-x-auto pb-2.5 pt-1 no-scrollbar'
                }
              >
                {continueList.map(({ show, season, episode, index, progress }) => {
                  const totalDur = episode.duration || progress.duration || getCachedEpisodeDuration(episode.fileId) || 0;
                  const pct =
                    totalDur > 0
                      ? Math.min(100, Math.max(4, Math.round((progress.position / totalDur) * 100)))
                      : 8;
                  const durationLabel = formatProgressDurationPair(progress.position, totalDur);
                  const focusKey = `continue:${show.root.id}`;
                  const openEpisode = () =>
                    openFromHome(focusKey, {
                      name: 'player',
                      rootId: show.root.id,
                      seasonKey: season.key,
                      fileId: episode.fileId,
                    });
                  return (
                    <div
                      key={show.root.id}
                      ref={(el) => {
                        cardRefs.current[focusKey] = el;
                      }}
                      role="button"
                      tabIndex={0}
                      data-tv-focusable="true"
                      onClick={openEpisode}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Select' || e.keyCode === 13 || e.keyCode === 23 || e.keyCode === 66) {
                          e.preventDefault();
                          openEpisode();
                        }
                      }}
                      className={`tv-card group shrink-0 bistro-card overflow-hidden text-left cursor-pointer block transition-shadow duration-300 ${
                        isTv ? 'w-64 rounded-2xl' : 'w-60 sm:w-64'
                      } ${
                        restoredHighlightKey === focusKey ? 'ring-2 ring-white/80 shadow-[0_0_24px_rgba(255,255,255,0.28)]' : ''
                      }`}
                      style={isTv ? { borderRadius: '14px' } : undefined}
                    >
                      <div className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'aspect-video'}`}>
                        <CloudImage
                          fileId={episode.coverFileId}
                          directUrl={episode.thumbUrl}
                          fallbackUrl={show.fallbackImage}
                          alt={episode.title}
                          className="absolute inset-0 h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
                        <div className="absolute inset-0 flex items-center justify-center">
                          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/90 text-[#18222F] shadow-lg">
                            <Play className="h-5 w-5 fill-current ml-0.5" />
                          </span>
                        </div>
                        <span
                          className="absolute right-0 bottom-0 rounded-tl-md px-1.5 py-0.5 text-[10px] leading-tight font-extrabold text-white tabular-nums tracking-tight"
                          style={{ backgroundColor: 'rgba(0, 0, 0, 0.74)' }}
                        >
                          {durationLabel}
                        </span>
                      </div>

                      {/* 封面下方清晰进度条（白灰色已播 + 透明白底轨） */}
                      <div className="h-1.5 w-full overflow-hidden" style={{ backgroundColor: 'rgba(255, 255, 255, 0.22)' }}>
                        <div className="h-full" style={{ width: `${pct}%`, backgroundColor: 'rgba(226, 229, 234, 0.92)' }} />
                      </div>

                      <div className="tv-card-body relative overflow-hidden p-3 space-y-0.5">
                        {/* 底部片库封面底图：左侧柔和氛围色晕保证文字清晰，右侧按近 16:9 完整清晰展示对应片库主海报（聚焦高亮时同样保留展示） */}
                        {(show.posterFileId || show.fanartFileId || show.fallbackImage) && (
                          <div className="continue-poster-layer pointer-events-none absolute inset-0 overflow-hidden select-none">
                            {/* 未聚焦态：左侧铺底氛围色晕 */}
                            <CloudImage
                              fileId={show.posterFileId || show.fanartFileId}
                              directUrl={show.fallbackImage}
                              alt=""
                              className="continue-dark-bg h-full w-full object-cover object-center"
                              style={{
                                transform: 'scale(1.15)',
                                filter: 'blur(14px) saturate(1.25) brightness(0.62)',
                                opacity: 0.48,
                              }}
                            />
                            {/* 右侧 52%（接近 16:9 原比例）清晰完整呈现片源封面，左缘平滑羽化融入（未聚焦与聚焦态均保持清晰可见） */}
                            <div
                              className="absolute inset-y-0 right-0 w-[52%] overflow-hidden"
                              style={{
                                WebkitMaskImage:
                                  'linear-gradient(to right, rgba(0,0,0,0) 0%, rgba(0,0,0,0.45) 26%, rgba(0,0,0,0.92) 62%, rgba(0,0,0,1) 100%)',
                                maskImage:
                                  'linear-gradient(to right, rgba(0,0,0,0) 0%, rgba(0,0,0,0.45) 26%, rgba(0,0,0,0.92) 62%, rgba(0,0,0,1) 100%)',
                              }}
                            >
                              <CloudImage
                                fileId={show.posterFileId || show.fanartFileId}
                                directUrl={show.fallbackImage}
                                alt=""
                                className="h-full w-full object-cover object-center"
                                style={{
                                  filter: 'saturate(1.08) brightness(0.95)',
                                  opacity: 0.92,
                                }}
                              />
                            </div>
                            {/* 未聚焦态：左侧深色文字可读暗罩 */}
                            <div
                              className="continue-dark-scrim absolute inset-0"
                              style={{
                                background:
                                  'linear-gradient(90deg, rgba(16, 24, 36, 0.90) 0%, rgba(16, 24, 36, 0.74) 48%, rgba(16, 24, 36, 0.24) 76%, rgba(16, 24, 36, 0.08) 100%)',
                              }}
                            />
                            {/* 投影仪聚焦高亮态：左侧纯白渐变平滑过渡到右侧清晰片库封面 */}
                            <div
                              className="continue-light-scrim absolute inset-0 opacity-0"
                              style={{
                                background:
                                  'linear-gradient(90deg, rgba(255, 255, 255, 0.98) 0%, rgba(255, 255, 255, 0.92) 48%, rgba(255, 255, 255, 0.34) 76%, rgba(255, 255, 255, 0.04) 100%)',
                              }}
                            />
                          </div>
                        )}
                        <div
                          className="continue-text-shadow relative z-10 text-[11px] font-extrabold text-white/95 truncate"
                          style={{ textShadow: '0 1px 4px rgba(0, 0, 0, 0.9)' }}
                        >
                          {getShowDisplayTitles(show.root.name, show.meta).primary} · {season.label}
                        </div>
                        <div
                          className="continue-text-shadow relative z-10 text-xs font-extrabold text-white truncate"
                          style={{ textShadow: '0 1px 5px rgba(0, 0, 0, 0.95)' }}
                        >
                          {index + 1}、{episode.title}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </HorizontalScrollRow>
            </section>
          )}

          {/* 🆕 最近上新速递栏 */}
          {recentData.items.length > 0 && (
            <section className={isTv ? 'space-y-1.5' : 'space-y-3'}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-extrabold text-white flex items-center gap-1.5">
                    <Sparkles className="h-4 w-4 text-rose-300" />
                    <span>最近上新</span>
                  </h2>
                  <span className="rounded-full bg-rose-500/25 border border-rose-400/40 px-2 py-0.5 text-[10px] font-extrabold text-rose-200">
                    最新 {recentData.items.length} 集
                  </span>
                </div>
                {recentData.hasUploadTimes ? (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => setRecentSortMode((m) => (m === 'upload' ? 'aired' : 'upload'))}
                    className="rounded-lg bg-white/10 hover:bg-white/18 border border-white/15 px-2.5 py-1 text-[11px] font-extrabold text-white/85 cursor-pointer"
                  >
                    {recentSortMode === 'upload' ? '按入库时间' : '按播出日期'}
                  </button>
                ) : (
                  <span className="text-[11px] font-bold text-white/60">按播出日期速递</span>
                )}
              </div>

              <HorizontalScrollRow
                isTv={isTv}
                dataTvEntry="first"
                className={
                  isTv
                    ? 'flex gap-4 overflow-x-auto pt-3.5 pb-4 px-3 -mx-3 no-scrollbar'
                    : 'flex gap-4 overflow-x-auto pb-2.5 pt-1 no-scrollbar'
                }
              >
                {recentData.items.map(({ show, season, episode, index, isNewTag, displayDateLabel }) => {
                  const prog = progressMap[episode.fileId];
                  const watched = isEpisodeWatched(prog);
                  const totalDur = episode.duration || prog?.duration || getCachedEpisodeDuration(episode.fileId) || 0;
                  const playedSec = watched ? totalDur : prog?.position || 0;
                  const durationLabel = formatProgressDurationPair(playedSec, totalDur);
                  const showName = getShowDisplayTitles(show.root.name, show.meta).primary;
                  const otherFam = hasFamily ? getOtherFamilyStatusForEpisode(familyMembers, episode.fileId) : null;
                  const focusKey = `recent:${episode.fileId}`;
                  const openEp = () =>
                    openFromHome(focusKey, {
                      name: 'player',
                      rootId: show.root.id,
                      seasonKey: season.key,
                      fileId: episode.fileId,
                    });
                  return (
                    <div
                      key={episode.fileId}
                      ref={(el) => {
                        cardRefs.current[focusKey] = el;
                      }}
                      role="button"
                      tabIndex={0}
                      data-tv-focusable="true"
                      onClick={openEp}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Select' || e.keyCode === 13 || e.keyCode === 23 || e.keyCode === 66) {
                          e.preventDefault();
                          openEp();
                        }
                      }}
                      className={`tv-card group shrink-0 bistro-card overflow-hidden text-left cursor-pointer block transition-shadow duration-300 ${
                        isTv ? 'w-64' : 'w-56 sm:w-64'
                      } ${
                        restoredHighlightKey === focusKey ? 'ring-2 ring-white/80 shadow-[0_0_24px_rgba(255,255,255,0.28)]' : ''
                      }`}
                      style={isTv ? { borderRadius: '14px' } : undefined}
                    >
                      <div className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'aspect-video'}`}>
                        <CloudImage
                          fileId={episode.coverFileId}
                          directUrl={episode.thumbUrl}
                          fallbackUrl={show.fallbackImage}
                          alt={episode.title}
                          className="absolute inset-0 h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                          placeholder={<Film className="h-6 w-6 text-white/45" />}
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
                        <div className="absolute left-2 top-2 flex items-center gap-1 max-w-[82%]">
                          {isNewTag && (
                            <span className="shrink-0 rounded-md bg-rose-500 px-1.5 py-0.5 text-[9.5px] font-extrabold text-white shadow tracking-wide">
                              NEW
                            </span>
                          )}
                          <span className="truncate rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
                            {showName}
                          </span>
                        </div>
                        {watched && (
                          <span
                            className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-[#2E9E6B] text-white shadow"
                            title="已看完"
                          >
                            <Check className="h-3 w-3" strokeWidth={3} />
                          </span>
                        )}
                        {otherFam && otherFam.watchedBy.length > 0 && (
                          <span className="absolute left-2 bottom-2 inline-flex items-center gap-0.5 rounded-md bg-indigo-500/80 px-1.5 py-0.5 text-[9.5px] font-extrabold text-white shadow">
                            <Eye className="h-2.5 w-2.5" />
                            {otherFam.watchedBy[0]}已看
                          </span>
                        )}
                        <span
                          className="absolute right-0 bottom-0 rounded-tl-md px-1.5 py-0.5 text-[10px] leading-tight font-extrabold text-white tabular-nums tracking-tight"
                          style={{ backgroundColor: 'rgba(0, 0, 0, 0.74)' }}
                        >
                          {durationLabel}
                        </span>
                      </div>
                      <div className="tv-card-body p-2.5 space-y-0.5">
                        <div className="text-xs font-extrabold text-white truncate">
                          {index + 1}、{episode.title}
                        </div>
                        <div className="text-[10px] font-bold text-white/65 truncate tabular-nums">
                          {season.label}
                          {displayDateLabel ? ` · ${displayDateLabel}` : ''}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </HorizontalScrollRow>
            </section>
          )}

          {/* 📅 历史上的今天 · 往年今日综艺盲盒 */}
          {onThisDay && onThisDay.items.length > 0 && (
            <section className={isTv ? 'space-y-1.5' : 'space-y-3'}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="text-base font-extrabold text-white flex items-center gap-1.5 shrink-0">
                    <CalendarHeart className="h-4 w-4 text-amber-300" />
                    <span>历史上的今天</span>
                  </h2>
                  <span className="truncate rounded-full bg-amber-400/20 border border-amber-300/40 px-2.5 py-0.5 text-[10.5px] font-extrabold text-amber-100">
                    {onThisDay.label}
                  </span>
                </div>
                <span className="hidden sm:inline text-[11px] font-bold text-white/60 shrink-0">往年同日回忆杀</span>
              </div>

              <HorizontalScrollRow
                isTv={isTv}
                dataTvEntry="first"
                className={
                  isTv
                    ? 'flex gap-4 overflow-x-auto pt-3.5 pb-4 px-3 -mx-3 no-scrollbar'
                    : 'flex gap-4 overflow-x-auto pb-2.5 pt-1 no-scrollbar'
                }
              >
                {onThisDay.items.map((item) => {
                  const focusKey = `otd:${item.episode.fileId}`;
                  const openEp = () =>
                    openFromHome(focusKey, {
                      name: 'player',
                      rootId: item.show.root.id,
                      seasonKey: item.season.key,
                      fileId: item.episode.fileId,
                    });
                  return (
                    <div
                      key={item.episode.fileId}
                      ref={(el) => {
                        cardRefs.current[focusKey] = el;
                      }}
                      role="button"
                      tabIndex={0}
                      data-tv-focusable="true"
                      onClick={openEp}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Select' || e.keyCode === 13 || e.keyCode === 23 || e.keyCode === 66) {
                          e.preventDefault();
                          openEp();
                        }
                      }}
                      className={`tv-card group shrink-0 bistro-card overflow-hidden text-left cursor-pointer block border-amber-300/30 ${
                        isTv ? 'w-64' : 'w-56 sm:w-64'
                      }`}
                      style={isTv ? { borderRadius: '14px' } : undefined}
                    >
                      <div className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'aspect-video'}`}>
                        <CloudImage
                          fileId={item.episode.coverFileId}
                          directUrl={item.episode.thumbUrl}
                          fallbackUrl={item.show.fallbackImage}
                          alt={item.episode.title}
                          className="absolute inset-0 h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                          placeholder={<Film className="h-6 w-6 text-white/45" />}
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent" />
                        <span className="absolute left-2 top-2 rounded-md bg-amber-400 px-1.5 py-0.5 text-[10px] font-extrabold text-[#141E2B] shadow tabular-nums">
                          {item.yearsAgo > 0 ? `${item.yearsAgo}年前 · ${item.airYear}` : `${item.airYear}年`}
                        </span>
                        <span className="absolute left-2 bottom-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-extrabold text-white max-w-[90%] truncate">
                          {item.showTitle} · {item.airMonth}月{item.airDay}日
                        </span>
                      </div>
                      <div className="tv-card-body p-2.5 space-y-0.5">
                        <div className="text-xs font-extrabold text-white truncate">
                          {item.index + 1}、{item.episode.title}
                        </div>
                        <div className="text-[10px] font-bold text-amber-200/80 truncate tabular-nums">
                          {item.airYear}-{String(item.airMonth).padStart(2, '0')}-{String(item.airDay).padStart(2, '0')} 播出
                        </div>
                      </div>
                    </div>
                  );
                })}
              </HorizontalScrollRow>
            </section>
          )}

          {/* 🎞️ 主题宇宙合集 & 家庭共享片单（支持一键顺序连播整套系列） */}
          {(universeCollections.length > 0 || activeFamilyPlaylists.length > 0) && (
            <section className={isTv ? 'space-y-1.5' : 'space-y-3'}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-extrabold text-white flex items-center gap-1.5">
                  <Layers className="h-4 w-4 text-emerald-300" />
                  <span>主题宇宙合集 &amp; 家庭共享片单</span>
                </h2>
                <span className="text-[11px] font-bold text-white/60">一键连播整套企划</span>
              </div>

              <HorizontalScrollRow
                isTv={isTv}
                dataTvEntry="first"
                className={
                  isTv
                    ? 'flex gap-3.5 overflow-x-auto pt-3 pb-3.5 px-3 -mx-3 no-scrollbar'
                    : 'flex gap-3 overflow-x-auto pb-2 pt-1 no-scrollbar'
                }
              >
                {activeFamilyPlaylists.map((pl) => (
                  <button
                    key={pl.id}
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => setActivePlaylist(pl)}
                    className="tv-card shrink-0 w-56 sm:w-60 rounded-2xl border border-emerald-300/45 p-3.5 text-left cursor-pointer space-y-1.5 shadow-md"
                    style={{
                      background:
                        'linear-gradient(135deg, rgba(16, 185, 129, 0.28) 0%, rgba(15, 23, 42, 0.88) 100%)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xl leading-none">{pl.emoji}</span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/25 border border-emerald-300/40 px-2 py-0.5 text-[10px] font-extrabold text-emerald-100 tabular-nums">
                        <ListPlus className="h-2.5 w-2.5" />
                        共享片单 · {pl.items.length} 集
                      </span>
                    </div>
                    <div className="text-sm font-extrabold text-white truncate">{pl.name}</div>
                    <div className="text-[10.5px] font-bold text-white/70 truncate">
                      {pl.createdBy} 创建 · 点击查看或一键连播
                    </div>
                  </button>
                ))}

                {universeCollections.map((col) => (
                  <button
                    key={col.id}
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => setActiveUniverse(col)}
                    className="tv-card shrink-0 w-56 sm:w-60 rounded-2xl border border-white/20 p-3.5 text-left cursor-pointer space-y-1.5 shadow-md"
                    style={{
                      background: `linear-gradient(135deg, ${col.accentFrom}AA 0%, ${col.accentTo}DD 100%)`,
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xl leading-none">{col.emoji}</span>
                      <span className="rounded-full bg-black/35 border border-white/20 px-2 py-0.5 text-[10px] font-extrabold text-white tabular-nums">
                        {col.items.length} 集宇宙
                      </span>
                    </div>
                    <div className="text-sm font-extrabold text-white truncate">{col.title}</div>
                    <div className="text-[10.5px] font-bold text-white/80 line-clamp-1">
                      {col.subtitle}
                    </div>
                  </button>
                ))}
              </HorizontalScrollRow>
            </section>
          )}

          {/* 🏆 我们的神回精选（家人收藏打分 ≥4星或贴标签后自动呈现） */}
          {godEpisodes.length > 0 && (
            <section ref={godSectionRef} className={isTv ? 'space-y-1.5' : 'space-y-3'}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-extrabold text-white flex items-center gap-1.5">
                  <Award className="h-4 w-4 text-amber-300" />
                  <span>我们的神回精选</span>
                </h2>
                <span className="text-[11px] font-bold text-amber-200/85 tabular-nums">
                  共 {godEpisodes.length} 集必二刷
                </span>
              </div>

              <HorizontalScrollRow
                isTv={isTv}
                dataTvEntry="first"
                className={
                  isTv
                    ? 'flex gap-4 overflow-x-auto pt-3.5 pb-4 px-3 -mx-3 no-scrollbar'
                    : 'flex gap-4 overflow-x-auto pb-2.5 pt-1 no-scrollbar'
                }
              >
                {godEpisodes.map(({ show, season, episode, index, reviews, avgRating, allTags }) => {
                  const showName = getShowDisplayTitles(show.root.name, show.meta).primary;
                  const moments = getEpisodeMoments(familySocial, episode.fileId);
                  const leadReview = reviews[0];
                  const focusKey = `god:${episode.fileId}`;
                  const openEp = () =>
                    openFromHome(focusKey, {
                      name: 'player',
                      rootId: show.root.id,
                      seasonKey: season.key,
                      fileId: episode.fileId,
                    });
                  return (
                    <div
                      key={episode.fileId}
                      ref={(el) => {
                        cardRefs.current[focusKey] = el;
                      }}
                      role="button"
                      tabIndex={0}
                      data-tv-focusable="true"
                      onClick={openEp}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Select' || e.keyCode === 13 || e.keyCode === 23 || e.keyCode === 66) {
                          e.preventDefault();
                          openEp();
                        }
                      }}
                      className={`tv-card group shrink-0 bistro-card overflow-hidden text-left cursor-pointer block transition-shadow duration-300 border-amber-300/35 ${
                        isTv ? 'w-64' : 'w-60 sm:w-64'
                      } ${
                        restoredHighlightKey === focusKey ? 'ring-2 ring-white/80 shadow-[0_0_24px_rgba(255,255,255,0.28)]' : ''
                      }`}
                      style={isTv ? { borderRadius: '14px' } : undefined}
                    >
                      <div className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'aspect-video'}`}>
                        <CloudImage
                          fileId={episode.coverFileId}
                          directUrl={episode.thumbUrl}
                          fallbackUrl={show.fallbackImage}
                          alt={episode.title}
                          className="absolute inset-0 h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                          placeholder={<Film className="h-6 w-6 text-white/45" />}
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent" />
                        <div className="absolute left-2 top-2 flex items-center gap-1">
                          {avgRating > 0 && (
                            <span className="inline-flex items-center gap-0.5 rounded-md bg-amber-400 px-1.5 py-0.5 text-[10px] font-extrabold text-[#18222F] shadow tabular-nums">
                              <Star className="h-2.5 w-2.5 fill-current" />
                              {avgRating.toFixed(1)}
                            </span>
                          )}
                          {allTags[0] && (
                            <span className="rounded-md bg-black/72 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-200 shadow">
                              {allTags[0]}
                            </span>
                          )}
                        </div>
                        {moments.length > 0 && (
                          <span className="absolute right-2 top-2 inline-flex items-center gap-0.5 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-200 tabular-nums">
                            <MessageSquare className="h-2.5 w-2.5" />
                            {moments.length}
                          </span>
                        )}
                        <span className="absolute left-2 bottom-2 rounded-md bg-black/68 px-1.5 py-0.5 text-[10px] font-extrabold text-white/95 max-w-[90%] truncate">
                          {showName} · {season.label}
                        </span>
                      </div>
                      <div className="tv-card-body p-2.5 space-y-0.5">
                        <div className="text-xs font-extrabold text-white truncate">
                          {index + 1}、{episode.title}
                        </div>
                        <div className="text-[10.5px] font-bold text-amber-200/85 truncate">
                          {leadReview?.note
                            ? `${leadReview.author}：${leadReview.note}`
                            : `${reviews.map((r) => r.author).join(' & ')} 推荐${allTags.length > 1 ? ` · ${allTags.slice(1, 3).join(' / ')}` : ''}`}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </HorizontalScrollRow>
            </section>
          )}

          {/* 我的片库：手机版单列占满左右宽度且保持适中高度；TV 版与继续观看严格同尺寸（w-64 + 16:9） */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-extrabold text-white">我的片库</h2>
              <span className="text-[11px] font-bold text-white/65 tabular-nums">
                共 {roots.length} 部
              </span>
            </div>

            {roots.length === 0 ? (
              <div className="bistro-card p-8 flex flex-col items-center text-center gap-3">
                <PetMascot variant="loaf" className="h-20 w-20 rounded-2xl" />
                <div className="text-sm font-extrabold text-white">
                  {anyScanning ? '正在自动扫描 /我的备份 下的视频文件夹…' : '暂未在 /我的备份 发现视频文件夹'}
                </div>
                <p className="text-xs font-bold text-white/75 max-w-sm leading-relaxed">
                  将剧集或综艺文件夹放在天翼云盘 <code className="rounded bg-white/15 px-1.5 py-0.5 text-white">/我的备份/</code> 目录下（例如 <code className="rounded bg-white/15 px-1.5 py-0.5 text-white">/我的备份/monitoring</code>），系统会自动识别并展示。
                </p>
                <button
                  type="button"
                  data-tv-focusable="true"
                  disabled={anyScanning}
                  onClick={() => void discoverAndScanBackupRoots(false)}
                  className="bistro-btn-primary mt-1 inline-flex items-center gap-1.5 px-5 py-2.5 text-xs font-extrabold disabled:opacity-60"
                >
                  <RefreshCw className={`h-4 w-4 ${anyScanning ? 'animate-spin' : ''}`} />
                  {anyScanning ? '扫描中…' : '重新扫描 /我的备份'}
                </button>
              </div>
            ) : (
              <div
                className={
                  isTv
                    ? 'tv-library-grid pt-1'
                    : 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5 md:gap-4'
                }
              >
                {roots.map((root) => {
                  const show = shows[root.id];
                  const scanning = Boolean(scanningIds[root.id]);
                  const { primary: displayTitle, secondary: subTitle } = getShowDisplayTitles(root.name, show?.meta);
                  const focusKey = `show:${root.id}`;
                  const openShow = () => openFromHome(focusKey, { name: 'show', rootId: root.id });
                  return (
                    <div
                      key={root.id}
                      ref={(el) => {
                        cardRefs.current[focusKey] = el;
                      }}
                      role="button"
                      tabIndex={0}
                      data-tv-focusable="true"
                      onClick={openShow}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Select' || e.keyCode === 13 || e.keyCode === 23 || e.keyCode === 66) {
                          e.preventDefault();
                          openShow();
                        }
                      }}
                      className={`tv-card group bistro-card overflow-hidden text-left cursor-pointer block w-full h-full transition-shadow duration-300 ${
                        restoredHighlightKey === focusKey ? 'ring-2 ring-white/80 shadow-[0_0_24px_rgba(255,255,255,0.28)]' : ''
                      }`}
                    >
                      <div
                        className={`relative w-full overflow-hidden bg-[#141F2C] ${
                          isTv ? 'h-36' : 'h-48 sm:h-52'
                        }`}
                      >
                        <CloudImage
                          fileId={show?.posterFileId || show?.fanartFileId}
                          directUrl={show?.fallbackImage}
                          alt={displayTitle}
                          className="absolute inset-0 h-full w-full object-cover object-center group-hover:scale-105 transition-transform duration-300"
                          placeholder={
                            <div className="flex flex-col items-center gap-2 p-4 text-center">
                              <Film className="h-8 w-8 text-white/50" />
                              <span className="text-xs font-extrabold text-white/75">{displayTitle}</span>
                            </div>
                          }
                        />
                        <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/75 to-transparent" />

                        {show?.meta.rating && (
                          <span className="absolute left-2 top-2 rounded-lg bg-[#2E9E6B] px-1.5 py-0.5 text-[10px] font-extrabold text-white shadow tabular-nums">
                            {show.meta.ratingSource?.toLowerCase() === 'douban' ? '豆 ' : '★ '}
                            {show.meta.rating.toFixed(1)}
                          </span>
                        )}

                        {scanning ? (
                          <span className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          </span>
                        ) : (
                          show && (
                            <span className="absolute right-2 bottom-2 rounded-lg bg-black/70 px-2 py-0.5 text-[10px] font-extrabold text-white tabular-nums">
                              {show.seasons.length > 0 ? `${show.seasons.length} 季 · ` : ''}
                              {show.episodeCount} 集
                            </span>
                          )
                        )}
                      </div>

                      <div className="tv-card-body w-full p-3 space-y-0.5">
                        <div className="text-sm font-extrabold text-white truncate">{displayTitle}</div>
                        <div className="text-[11px] font-medium text-white/65 truncate min-h-[1rem]">
                          {subTitle || '\u00A0'}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
            </>
          )}
        </>
      )}

      {/* 🍚 下饭抽一集 随机盲盒弹窗 */}
      <RandomEpisodeModal
        open={gachaOpen}
        onClose={() => setGachaOpen(false)}
        onPlay={(ref) =>
          openFromHome(`gacha:${ref.episode.fileId}`, {
            name: 'player',
            rootId: ref.show.root.id,
            seasonKey: ref.season.key,
            fileId: ref.episode.fileId,
          })
        }
      />

      {/* 📺 四宝电视台 5 频道选台大厅 */}
      <TvChannelModal open={tvModalOpen} onClose={() => setTvModalOpen(false)} />

      {/* 📝 搜台词空降名场面 */}
      <SubtitleSearchModal
        open={subSearchOpen}
        onClose={() => setSubSearchOpen(false)}
        onJumpToHit={(hit) =>
          openFromHome(`subhit:${hit.fileId}`, {
            name: 'player',
            rootId: hit.rootId,
            seasonKey: hit.seasonKey,
            fileId: hit.fileId,
            startAt: hit.timeSec,
          })
        }
      />

      {/* 📱 手机无线遥控投影仪 / 投影仪配对弹窗 */}
      <RemoteControlModal open={remoteModalOpen} onClose={() => setRemoteModalOpen(false)} />

      {/* 🎞️ 主题宇宙合集 / 家庭共享片单详情与一键连播 */}
      <CollectionDetailModal
        open={Boolean(activeUniverse || activePlaylist)}
        onClose={() => {
          setActiveUniverse(null);
          setActivePlaylist(null);
        }}
        universe={activeUniverse}
        playlist={activePlaylist}
      />

      {/* 投影仪主页退出 App 确认弹窗（默认光标停在「退出」） */}
      {exitAppModalOpen && (
        <div
          data-tv-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.62)' }}
          onClick={() => {
            setExitAppModalOpen(false);
            window.setTimeout(() => topTabBtnRef.current?.focus({ preventScroll: true }), 30);
          }}
        >
          <div
            className="w-full max-w-xs rounded-[24px] border border-white/25 p-5 text-center text-white shadow-2xl space-y-4 backdrop-blur-xl animate-pop-up"
            style={{ backgroundColor: 'rgba(18, 30, 44, 0.94)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <div className="text-base font-extrabold text-white">退出四宝影院？</div>
              <div className="text-xs font-bold text-white/70">确定要退出应用吗？</div>
            </div>
            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                ref={confirmAppExitBtnRef}
                type="button"
                data-tv-focusable="true"
                onClick={confirmExitApp}
                className="rounded-xl bg-white text-[#141E2B] py-2.5 text-sm font-extrabold cursor-pointer shadow"
              >
                退出
              </button>
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => {
                  setExitAppModalOpen(false);
                  window.setTimeout(() => topTabBtnRef.current?.focus({ preventScroll: true }), 30);
                }}
                className="rounded-xl border border-white/25 py-2.5 text-sm font-extrabold text-white cursor-pointer"
                style={{ backgroundColor: 'rgba(255, 255, 255, 0.14)' }}
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
