import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import {
  AlertCircle,
  ArrowUpDown,
  Check,
  CheckCircle2,
  ChevronRight,
  Cloud,
  Dices,
  Eye,
  Film,
  FolderHeart,
  ImageDown,
  Layers,
  LayoutGrid,
  Loader2,
  LogIn,
  MessageSquareText,
  Play,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Tv,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { CloudImage } from '../components/CloudImage';
import { CollectionDetailModal } from '../components/CollectionsAndPlaylistsModal';
import { HomeSeriesTab } from '../components/HomeSeriesTab';
import { HomeTvTab } from '../components/HomeTvTab';
import { HorizontalScrollRow } from '../components/HorizontalScrollRow';
import { PetMascot } from '../components/PetMascot';
import { RandomEpisodeModal } from '../components/RandomEpisodeModal';
import { SearchBar } from '../components/SearchBar';
import { SubtitleSearchModal } from '../components/SubtitleSearchModal';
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
  getOtherFamilyStatusForEpisode,
} from '../engine/familySocialService';
import {
  SHOW_CATEGORIES,
  getShowCategoryLabel,
  getShowDisplayTitles,
  getShowLatestActivityTs,
  isEpisodeWatched,
  isShowUnwatched,
  resolveShowCategory,
} from '../engine/library';
import { formatProgressDurationPair } from '../engine/progressService';
import { searchLibrary } from '../engine/search';
import { focusAndSmoothScrollToTop } from '../engine/tvNavigation';
import { useCinema, type HomeSubTab } from '../store/useCinemaStore';
import type {
  CategorySortMode,
  Episode,
  PlaybackProgress,
  Season,
  ShowCategory,
  ShowCategoryFilter,
  ShowData,
} from '../types';

interface ContinueItem {
  show: ShowData;
  season: Season;
  episode: Episode;
  index: number;
  progress: PlaybackProgress;
}

const HOME_TABS: Array<{ id: HomeSubTab; label: string }> = [
  { id: 'home', label: '首页' },
  { id: 'category', label: '分类' },
  { id: 'series', label: '系列' },
  { id: 'tv', label: '电视台' },
];

const CATEGORY_SORT_OPTIONS: Array<{ id: CategorySortMode; label: string }> = [
  { id: 'recent', label: '最近更新' },
  { id: 'rating', label: '评分最高' },
  { id: 'episodes', label: '集数最多' },
];

function getCategoryBadgeClass(cat: ShowCategory): string {
  switch (cat) {
    case 'movie':
      return 'bg-sky-500/88 text-white';
    case 'variety':
      return 'bg-rose-500/88 text-white';
    case 'drama':
      return 'bg-indigo-500/88 text-white';
    case 'anime':
      return 'bg-amber-500/90 text-[#1A1304]';
    case 'documentary':
      return 'bg-emerald-600/90 text-white';
    default:
      return 'bg-black/72 text-white';
  }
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
    openTvChannel,
    openPlaylistPlayback,
    saveHomeReturnState,
    peekHomeReturnState,
    consumeHomeReturnState,
  } = useCinema();

  const anyScanning = discoveringRoots || Object.values(scanningIds).some(Boolean);
  const cloudLoggedIn = authStatus === 'logged_in';

  const topBarRef = useRef<HTMLDivElement | null>(null);
  const topTabBtnRef = useRef<HTMLButtonElement | null>(null);
  const tvCatTabBtnRef = useRef<HTMLButtonElement | null>(null);
  const tvSubTrayRef = useRef<HTMLDivElement | null>(null);
  const tvSearchBoxRef = useRef<HTMLDivElement | null>(null);
  const confirmAppExitBtnRef = useRef<HTMLButtonElement | null>(null);
  const cardRefs = useRef<Record<string, HTMLElement | null>>({});

  const [exitAppModalOpen, setExitAppModalOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState(() => {
    const snap = peekHomeReturnState();
    return snap?.pendingRestore ? snap.searchQuery || '' : '';
  });
  const [tvSearchOpen, setTvSearchOpen] = useState(() => {
    const snap = peekHomeReturnState();
    return Boolean(snap?.pendingRestore && snap.searchQuery?.trim());
  });
  const [subTab, setSubTab] = useState<HomeSubTab>(() => {
    const snap = peekHomeReturnState();
    return snap?.pendingRestore && snap.subTab ? snap.subTab : 'home';
  });
  const [categoryFilter, setCategoryFilter] = useState<ShowCategoryFilter>(() => {
    const snap = peekHomeReturnState();
    return snap?.pendingRestore && snap.categoryFilter ? snap.categoryFilter : 'all';
  });
  const [categorySort, setCategorySort] = useState<CategorySortMode>(() => {
    const snap = peekHomeReturnState();
    return snap?.pendingRestore && snap.categorySort ? snap.categorySort : 'recent';
  });
  const [categoryOnlyUnwatched, setCategoryOnlyUnwatched] = useState<boolean>(() => {
    const snap = peekHomeReturnState();
    return Boolean(snap?.pendingRestore && snap.categoryOnlyUnwatched);
  });
  const [tvSubPointerLeft, setTvSubPointerLeft] = useState<number | null>(null);
  const [tabSlideAnim, setTabSlideAnim] = useState<'none' | 'from-right' | 'from-left'>('none');
  const [swipeDragX, setSwipeDragX] = useState(0);

  const [restoredHighlightKey, setRestoredHighlightKey] = useState<string | null>(null);
  const [coverBtnHovered, setCoverBtnHovered] = useState(false);
  const [gachaOpen, setGachaOpen] = useState(false);
  const [subSearchOpen, setSubSearchOpen] = useState(false);
  const [subSearchRestore, setSubSearchRestore] = useState<{
    query?: string;
    scrollTop?: number;
    hitKey?: string | null;
  }>({});
  const [activeUniverse, setActiveUniverse] = useState<UniverseCollection | null>(null);
  const [collectionModalRestore, setCollectionModalRestore] = useState<{
    scrollTop?: number;
    fileId?: string | null;
  }>({});
  const [recentSortMode, setRecentSortMode] = useState<'upload' | 'aired'>('upload');

  const activeTabIdx = HOME_TABS.findIndex((t) => t.id === subTab);
  const safeTabIdx = activeTabIdx >= 0 ? activeTabIdx : 0;

  const switchSubTab = useCallback(
    (next: HomeSubTab, source: 'click' | 'swipe' = 'click') => {
      if (next === subTab) return;
      const curIdx = HOME_TABS.findIndex((t) => t.id === subTab);
      const nextIdx = HOME_TABS.findIndex((t) => t.id === next);
      setTabSlideAnim(nextIdx > curIdx ? 'from-right' : 'from-left');
      setSubTab(next);
      if (source === 'swipe' || window.scrollY > 260) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [subTab]
  );

  // 触屏左右滑动切换「片库 ↔ 系列 ↔ 电视台」，自动避让横向滚动条避免冲突
  const swipeRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    startTime: number;
    locked: 'none' | 'x' | 'y';
    hscrollEl: HTMLElement | null;
    initScrollLeft: number;
    maxScrollLeft: number;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    startTime: 0,
    locked: 'none',
    hscrollEl: null,
    initScrollLeft: 0,
    maxScrollLeft: 0,
  });

  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (isTv || !cloudLoggedIn || searchQuery.trim() || e.touches.length !== 1) return;
      if (gachaOpen || subSearchOpen || activeUniverse) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select')) return;
      const hscrollEl = target?.closest<HTMLElement>('[data-hscroll="true"]') || null;
      const maxScrollLeft = hscrollEl ? Math.max(0, hscrollEl.scrollWidth - hscrollEl.clientWidth) : 0;
      const touch = e.touches[0];
      swipeRef.current = {
        active: true,
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: Date.now(),
        locked: 'none',
        hscrollEl: maxScrollLeft > 6 ? hscrollEl : null,
        initScrollLeft: hscrollEl ? hscrollEl.scrollLeft : 0,
        maxScrollLeft,
      };
    },
    [activeUniverse, cloudLoggedIn, gachaOpen, isTv, searchQuery, subSearchOpen]
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const s = swipeRef.current;
      if (!s.active || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const dx = touch.clientX - s.startX;
      const dy = touch.clientY - s.startY;

      if (s.locked === 'none') {
        if (Math.hypot(dx, dy) < 10) return;
        if (Math.abs(dy) >= Math.abs(dx) * 0.92) {
          s.locked = 'y';
          return;
        }
        if (s.hscrollEl) {
          const pullingPrevAtLeftEdge = dx > 0 && s.initScrollLeft <= 4 && safeTabIdx > 0;
          const pullingNextAtRightEdge =
            dx < 0 && s.initScrollLeft >= s.maxScrollLeft - 4 && safeTabIdx < HOME_TABS.length - 1;
          if (!pullingPrevAtLeftEdge && !pullingNextAtRightEdge) {
            s.locked = 'y';
            return;
          }
        }
        s.locked = 'x';
      }

      if (s.locked !== 'x') return;
      const atLeftWall = safeTabIdx === 0 && dx > 0;
      const atRightWall = safeTabIdx === HOME_TABS.length - 1 && dx < 0;
      if (atLeftWall || atRightWall) {
        setSwipeDragX(Math.max(-24, Math.min(24, dx * 0.16)));
      } else {
        setSwipeDragX(Math.max(-68, Math.min(68, dx * 0.36)));
      }
    },
    [safeTabIdx]
  );

  const finishTouchSwipe = useCallback(
    (endX: number | null) => {
      const s = swipeRef.current;
      if (!s.active) return;
      const wasLockedX = s.locked === 'x';
      const dx = endX !== null ? endX - s.startX : 0;
      const dt = Date.now() - s.startTime;
      s.active = false;
      s.locked = 'none';
      setSwipeDragX(0);

      if (!wasLockedX) return;
      const triggered = Math.abs(dx) >= 54 || (Math.abs(dx) >= 32 && dt < 240);
      if (!triggered) return;

      if (dx < 0 && safeTabIdx < HOME_TABS.length - 1) {
        switchSubTab(HOME_TABS[safeTabIdx + 1].id, 'swipe');
      } else if (dx > 0 && safeTabIdx > 0) {
        switchSubTab(HOME_TABS[safeTabIdx - 1].id, 'swipe');
      }
    },
    [safeTabIdx, switchSubTab]
  );

  // 桌面端支持 Alt+左/右 快捷切页
  useEffect(() => {
    if (isTv || !cloudLoggedIn) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || searchQuery.trim()) return;
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      if (e.key === 'ArrowRight' && safeTabIdx < HOME_TABS.length - 1) {
        e.preventDefault();
        switchSubTab(HOME_TABS[safeTabIdx + 1].id);
      } else if (e.key === 'ArrowLeft' && safeTabIdx > 0) {
        e.preventDefault();
        switchSubTab(HOME_TABS[safeTabIdx - 1].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cloudLoggedIn, isTv, safeTabIdx, searchQuery, switchSubTab]);

  const onThisDay = useMemo(
    () => (cloudLoggedIn ? collectOnThisDayEpisodes(shows) : null),
    [cloudLoggedIn, shows]
  );

  const universeCollections = useMemo(
    () => (cloudLoggedIn ? buildUniverseCollections(shows, progressMap) : []),
    [cloudLoggedIn, progressMap, shows]
  );

  const openFromHome = useCallback(
    (focusKey: string, nextRoute: Parameters<typeof navigate>[0]) => {
      const sy = Math.max(
        window.scrollY || 0,
        document.documentElement.scrollTop || 0,
        document.body.scrollTop || 0
      );
      saveHomeReturnState({
        scrollY: sy,
        searchQuery,
        focusKey,
        subTab,
        categoryFilter,
        categorySort,
        categoryOnlyUnwatched,
      });
      navigate(nextRoute);
    },
    [categoryFilter, categoryOnlyUnwatched, categorySort, navigate, saveHomeReturnState, searchQuery, subTab]
  );

  // 片库分类自动解析 + 各品类数量统计（只展示云盘中实际存在的分类）
  const showCategoryMap = useMemo(() => {
    const map: Record<string, ShowCategory> = {};
    for (const r of roots) {
      map[r.id] = resolveShowCategory(r, shows[r.id], familySocial.categoryOverrides);
    }
    return map;
  }, [familySocial.categoryOverrides, roots, shows]);

  const categoryPills = useMemo(() => {
    const counts = new Map<ShowCategory, number>();
    for (const r of roots) {
      const c = showCategoryMap[r.id] || 'other';
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    const list: Array<{ id: ShowCategoryFilter; label: string; count: number }> = [
      { id: 'all', label: '全部', count: roots.length },
    ];
    for (const opt of SHOW_CATEGORIES) {
      const cnt = counts.get(opt.id) || 0;
      if (cnt > 0) {
        list.push({ id: opt.id, label: opt.label, count: cnt });
      }
    }
    return list;
  }, [roots, showCategoryMap]);

  const activeCategoryCount = useMemo(
    () => categoryPills.filter((p) => p.id !== 'all').length,
    [categoryPills]
  );

  // 当前选中的分类若因目录变动变为空，自动回退「全部」
  useEffect(() => {
    if (categoryFilter === 'all') return;
    if (!categoryPills.some((p) => p.id === categoryFilter)) {
      setCategoryFilter('all');
    }
  }, [categoryFilter, categoryPills]);

  const filteredCategoryRoots = useMemo(() => {
    let list =
      categoryFilter === 'all'
        ? [...roots]
        : roots.filter((r) => showCategoryMap[r.id] === categoryFilter);
    if (categoryOnlyUnwatched) {
      list = list.filter((r) => isShowUnwatched(shows[r.id], progressMap));
    }
    list.sort((a, b) => {
      const sa = shows[a.id];
      const sb = shows[b.id];
      if (categorySort === 'rating') {
        const diff = (sb?.meta.rating || 0) - (sa?.meta.rating || 0);
        if (Math.abs(diff) > 0.01) return diff;
      } else if (categorySort === 'episodes') {
        const diff = (sb?.episodeCount || 0) - (sa?.episodeCount || 0);
        if (diff !== 0) return diff;
      } else {
        const diff = getShowLatestActivityTs(sb) - getShowLatestActivityTs(sa);
        if (diff !== 0) return diff;
      }
      return getShowDisplayTitles(a.name, sa?.meta).primary.localeCompare(
        getShowDisplayTitles(b.name, sb?.meta).primary,
        'zh-CN'
      );
    });
    return list;
  }, [categoryFilter, categoryOnlyUnwatched, categorySort, progressMap, roots, showCategoryMap, shows]);

  const cycleCategorySort = useCallback(() => {
    setCategorySort((cur) => {
      const idx = CATEGORY_SORT_OPTIONS.findIndex((o) => o.id === cur);
      return CATEGORY_SORT_OPTIONS[(idx + 1) % CATEGORY_SORT_OPTIONS.length].id;
    });
  }, []);

  const currentSortLabel = useMemo(
    () => CATEGORY_SORT_OPTIONS.find((o) => o.id === categorySort)?.label || '最近更新',
    [categorySort]
  );

  // 投影仪「分类」页：让次级分类托盘上方的小尖角精准对准顶栏「分类」按钮中心
  useLayoutEffect(() => {
    if (!isTv || subTab !== 'category' || searchQuery.trim()) return;
    const syncPointer = () => {
      const catBtn = tvCatTabBtnRef.current;
      const tray = tvSubTrayRef.current;
      if (!catBtn || !tray) return;
      const btnRect = catBtn.getBoundingClientRect();
      const trayRect = tray.getBoundingClientRect();
      if (trayRect.width <= 0) return;
      const rawLeft = btnRect.left + btnRect.width / 2 - trayRect.left;
      const clamped = Math.max(20, Math.min(trayRect.width - 20, rawLeft));
      setTvSubPointerLeft(Math.round(clamped));
    };
    syncPointer();
    const raf = window.requestAnimationFrame(syncPointer);
    window.addEventListener('resize', syncPointer);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', syncPointer);
    };
  }, [categoryPills.length, isTv, searchQuery, subTab]);

  // 投影仪展开搜索栏时自动把焦点移入搜索条，关闭后无残留
  useEffect(() => {
    if (!isTv || !tvSearchOpen) return;
    const t = window.setTimeout(() => {
      const el = tvSearchBoxRef.current?.querySelector<HTMLElement>('[data-tv-focusable="true"]');
      el?.focus({ preventScroll: true });
    }, 40);
    return () => window.clearTimeout(t);
  }, [isTv, tvSearchOpen]);

  // 从详情页 / 播放页返回首页时，自动恢复原来所在的 Tab 页、滚动位置、弹窗现场与点击态
  useLayoutEffect(() => {
    const snap = peekHomeReturnState();
    if (!snap?.pendingRestore) return;

    const modalSnap = snap.modal || null;
    let restoredModal = false;
    if (modalSnap?.kind === 'universe' && modalSnap.id) {
      const matched = universeCollections.find((c) => c.id === modalSnap.id);
      if (matched) {
        setCollectionModalRestore({
          scrollTop: modalSnap.scrollTop,
          fileId: modalSnap.focusItemKey || null,
        });
        setActiveUniverse(matched);
        restoredModal = true;
      }
    } else if (modalSnap?.kind === 'subtitle') {
      setSubSearchRestore({
        query: modalSnap.query || '',
        scrollTop: modalSnap.scrollTop,
        hitKey: modalSnap.focusItemKey || null,
      });
      setSubSearchOpen(true);
      restoredModal = true;
    }

    const applyScroll = (y: number) => {
      window.scrollTo(0, y);
      document.documentElement.scrollTop = y;
      document.body.scrollTop = y;
    };

    const restoreOnce = (finalize: boolean) => {
      if (snap.scrollY > 0) {
        applyScroll(snap.scrollY);
      }
      if (!restoredModal) {
        const targetEl = snap.focusKey ? cardRefs.current[snap.focusKey] : null;
        if (targetEl) {
          const rect = targetEl.getBoundingClientRect();
          const vh = window.innerHeight || 720;
          if (rect.top < 36 || rect.bottom > vh - 56) {
            const curY = Math.max(
              window.scrollY || 0,
              document.documentElement.scrollTop || 0,
              document.body.scrollTop || 0
            );
            const desiredY = Math.max(0, curY + rect.top - Math.round(vh * 0.32));
            applyScroll(desiredY);
          }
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
  }, [consumeHomeReturnState, isTv, peekHomeReturnState, universeCollections]);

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

  // 主页返回键逻辑（手机 + 投影仪统一接管）：
  // 关弹窗 -> 清搜索 -> 从系列/电视台先回片库页 -> 投影仪再回顶栏/弹出退出确认，手机则正常退回桌面
  useEffect(() => {
    const win = window as unknown as { __jycHomeBack?: () => boolean };
    win.__jycHomeBack = () => {
      if (exitAppModalOpen) {
        setExitAppModalOpen(false);
        if (isTv) {
          window.setTimeout(() => topTabBtnRef.current?.focus({ preventScroll: true }), 30);
        }
        return true;
      }
      if (subSearchOpen || activeUniverse || gachaOpen) {
        setSubSearchOpen(false);
        setActiveUniverse(null);
        setGachaOpen(false);
        return true;
      }
      if (searchQuery.trim() || (isTv && tvSearchOpen)) {
        setSearchQuery('');
        setTvSearchOpen(false);
        if (isTv && topTabBtnRef.current) focusAndSmoothScrollToTop(topTabBtnRef.current, 220);
        return true;
      }
      if (subTab !== 'home') {
        switchSubTab('home');
        if (isTv && topTabBtnRef.current) focusAndSmoothScrollToTop(topTabBtnRef.current, 260);
        return true;
      }
      if (!isTv) {
        return false;
      }
      const active = document.activeElement as HTMLElement | null;
      const inTopBar = Boolean(active && topBarRef.current && topBarRef.current.contains(active));
      const pageTop = Math.max(
        window.scrollY || 0,
        document.documentElement.scrollTop || 0,
        document.body.scrollTop || 0
      );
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
  }, [activeUniverse, exitAppModalOpen, gachaOpen, isTv, searchQuery, subSearchOpen, subTab, switchSubTab, tvSearchOpen]);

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

  // 最新入库（最多 10 集）与 家庭神回精选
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

  const tabAnimClass =
    isTv || tabSlideAnim === 'none'
      ? ''
      : tabSlideAnim === 'from-right'
        ? 'animate-tab-from-right'
        : 'animate-tab-from-left';

  return (
    <div
      className={`mx-auto ${isTv ? 'max-w-7xl px-8 pt-5 pb-12' : 'max-w-md md:max-w-5xl px-4 md:px-6 pt-4 md:pt-6 pb-28 md:pb-12'} space-y-4`}
    >
      {/* ==================== 顶栏：投影仪三区悬浮影院顶栏 vs 手机/桌面舒展卡片顶栏 ==================== */}
      {isTv ? (
        <header className="space-y-2.5">
          <div
            ref={topBarRef}
            data-tv-row="true"
            className="cinema-tv-topbar flex items-center justify-between gap-3 pb-3"
          >
            {/* 左区：品牌 + 极简绿点有效期 */}
            <div className="flex items-center gap-2.5 shrink-0 min-w-[164px]">
              <PetMascot variant="duo" className="h-10 w-10 rounded-xl border border-white/20 shrink-0" />
              <div className="min-w-0">
                <h1 className="text-base font-extrabold text-white whitespace-nowrap leading-tight">四宝影院</h1>
                <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] font-bold text-white/75 tabular-nums whitespace-nowrap">
                  <span
                    className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                      cloudLoggedIn ? 'bg-emerald-400' : 'bg-amber-400'
                    }`}
                  />
                  {cloudLoggedIn ? (
                    <span className={cloudDaysLeft !== null && cloudDaysLeft <= 5 ? 'text-amber-300' : 'text-[#8CE6B4]'}>
                      天翼云盘{cloudDaysLeft !== null ? ` · 剩${cloudDaysLeft}天` : ' · 已连'}
                    </span>
                  ) : authStatus === 'checking' ? (
                    <span>检查云盘中…</span>
                  ) : (
                    <span>未登录天翼云盘</span>
                  )}
                </div>
              </div>
            </div>

            {/* 中区主角：4 个主频道悬浮胶囊（首页 · 分类 · 系列 · 电视台） */}
            {cloudLoggedIn && roots.length > 0 && (
              <div
                role="tablist"
                aria-label="首页频道切换"
                className="cinema-tab-track inline-flex items-center gap-1 rounded-full border border-white/16 p-1"
              >
                {HOME_TABS.map((tab) => {
                  const active = subTab === tab.id && !trimmedQuery;
                  return (
                    <button
                      key={tab.id}
                      ref={(el) => {
                        if (tab.id === subTab) topTabBtnRef.current = el;
                        if (tab.id === 'category') tvCatTabBtnRef.current = el;
                      }}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-tv-focusable="true"
                      onClick={() => {
                        if (trimmedQuery) {
                          setSearchQuery('');
                          setTvSearchOpen(false);
                        }
                        switchSubTab(tab.id, 'click');
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-full px-5 py-1.5 text-sm font-extrabold cursor-pointer whitespace-nowrap transition-colors ${
                        active
                          ? 'cinema-tab-active-pill bg-white text-[#141E2B] shadow'
                          : 'text-white/75 hover:text-white'
                      }`}
                    >
                      <span>{tab.label}</span>
                      {tab.id === 'tv' && (
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            active ? 'bg-rose-500' : 'bg-rose-400/90'
                          } animate-pulse`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/* 右区：轻量工具图标组（点击搜索才展开输入条，日常逛片零误触） */}
            <div className="flex items-start justify-end gap-1.5 shrink-0">
              {cloudLoggedIn && roots.length > 0 && (
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => {
                    if (tvSearchOpen && !trimmedQuery) {
                      setTvSearchOpen(false);
                    } else {
                      setTvSearchOpen(true);
                    }
                  }}
                  title="搜索影片或搜台词"
                  aria-label="搜索影片或搜台词"
                  className={`inline-flex items-center justify-center h-9 w-9 rounded-full border cursor-pointer ${
                    tvSearchOpen || trimmedQuery
                      ? 'bg-sky-400/25 border-sky-300/60 text-sky-200'
                      : 'bistro-btn-soft'
                  }`}
                >
                  <Search className="h-4 w-4" />
                </button>
              )}

              {cloudLoggedIn && (
                <div
                  className="relative flex flex-col items-center"
                  onMouseEnter={() => setCoverBtnHovered(true)}
                  onMouseLeave={() => setCoverBtnHovered(false)}
                >
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onFocus={() => setCoverBtnHovered(true)}
                    onBlur={() => setCoverBtnHovered(false)}
                    onClick={() => void startCacheAllCovers()}
                    title={coverCacheState.allCached ? '已经缓存所有封面' : '后台缓存全部片库封面'}
                    aria-label={coverCacheState.allCached ? '已经缓存所有封面' : '缓存所有封面'}
                    className={`inline-flex items-center justify-center gap-1 rounded-full h-9 cursor-pointer border tabular-nums ${
                      coverCacheState.running ? 'px-3 text-xs font-extrabold' : 'w-9'
                    } ${
                      coverCacheState.allCached && !coverCacheState.running
                        ? 'bg-[#2E9E6B]/22 text-[#A7F3CB] border-[#2E9E6B]/45'
                        : 'bistro-btn-soft'
                    }`}
                  >
                    {coverCacheState.running ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#8CE6B4] shrink-0" />
                        <span>{coverPct}%</span>
                      </>
                    ) : coverCacheState.allCached ? (
                      <CheckCircle2 className="h-4 w-4 text-[#8CE6B4]" />
                    ) : (
                      <ImageDown className="h-4 w-4" />
                    )}
                  </button>

                  {coverBtnHovered && coverCacheState.allCached && !coverCacheState.running && (
                    <div
                      role="tooltip"
                      className="pointer-events-none absolute left-1/2 top-full z-30 mt-1.5 -translate-x-1/2 whitespace-nowrap rounded-lg border border-[#2E9E6B]/50 px-2.5 py-1 text-[11px] font-extrabold text-[#A7F3CB] shadow-lg"
                      style={{ backgroundColor: 'rgba(13, 22, 34, 0.96)' }}
                    >
                      已经缓存所有封面
                    </div>
                  )}

                  {(coverCacheState.running || coverCacheState.checking) && (
                    <div className="pointer-events-none mt-1 w-20 space-y-0.5">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                        <div
                          className="h-full rounded-full bg-[#8CE6B4]"
                          style={{ width: `${coverCacheState.checking ? 12 : Math.max(4, coverPct)}%` }}
                        />
                      </div>
                      <div className="text-center text-[10px] font-bold text-white/75 tabular-nums leading-none">
                        {coverCacheState.checking ? '检查中…' : `${coverCacheState.done}/${coverCacheState.total}`}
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
                  title="刷新片库"
                  aria-label="刷新片库"
                  className="bistro-btn-soft inline-flex items-center justify-center h-9 w-9 rounded-full disabled:opacity-60"
                >
                  <RefreshCw className={`h-4 w-4 ${anyScanning ? 'animate-spin' : ''}`} />
                </button>
              ) : (
                <button
                  ref={(el) => {
                    if (!cloudLoggedIn || roots.length === 0) topTabBtnRef.current = el;
                  }}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => void loginCloud()}
                  className="bistro-btn-primary inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-xs font-extrabold whitespace-nowrap"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  <span>登录云盘</span>
                </button>
              )}

              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => switchTab('library')}
                title="云盘目录"
                aria-label="云盘目录"
                className="bistro-btn-soft inline-flex items-center justify-center h-9 w-9 rounded-full"
              >
                <FolderHeart className="h-4 w-4" />
              </button>

              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => switchTab('mine')}
                title="我的与设置"
                aria-label="我的与设置"
                className="relative bistro-btn-soft inline-flex items-center justify-center h-9 w-9 rounded-full"
              >
                <Settings className="h-4 w-4" />
                {availableUpdate && (
                  <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-rose-400 ring-2 ring-[#101A26]" />
                )}
              </button>

              <button
                type="button"
                data-tv-focusable="true"
                onClick={openAccountModal}
                className={`inline-flex items-center gap-1.5 rounded-full h-9 px-3 text-xs font-extrabold cursor-pointer whitespace-nowrap border ${
                  accountSession
                    ? 'bg-[#2E9E6B]/22 text-[#8CE6B4] border-[#2E9E6B]/45'
                    : 'bg-white/12 text-white/90 border-white/20'
                }`}
              >
                {accountSession ? <UserCheck className="h-3.5 w-3.5" /> : <UserPlus className="h-3.5 w-3.5" />}
                <span className="max-w-[84px] truncate">{accountSession ? accountSession.username : '登录'}</span>
              </button>
            </div>
          </div>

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
                  <li className="text-amber-200/75">… 其余 {coverCacheState.failedItems.length - 6} 项省略</li>
                )}
              </ul>
            </div>
          )}

          {/* 投影仪按需展开的搜索栏（日常收起，不挡遥控器向下选片） */}
          {cloudLoggedIn && roots.length > 0 && (tvSearchOpen || Boolean(trimmedQuery)) && (
            <div ref={tvSearchBoxRef}>
              <SearchBar
                value={searchQuery}
                onChange={setSearchQuery}
                isTv
                placeholder="搜索全部影片、剧集标题、演员或日期（如 2026 名侦探）…"
                rightSlot={
                  <>
                    <button
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => {
                        setSubSearchRestore({});
                        setSubSearchOpen(true);
                      }}
                      className="shrink-0 inline-flex items-center justify-center gap-1 rounded-xl border border-sky-300/35 bg-sky-400/14 hover:bg-sky-400/24 px-2.5 h-8 text-xs font-extrabold text-sky-200 cursor-pointer whitespace-nowrap"
                      title="搜索台词与高能名场面空降定位"
                    >
                      <MessageSquareText className="h-3.5 w-3.5 text-sky-300 shrink-0" />
                      <span>搜台词</span>
                    </button>
                    <button
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => {
                        setSearchQuery('');
                        setTvSearchOpen(false);
                        window.setTimeout(() => topTabBtnRef.current?.focus({ preventScroll: true }), 30);
                      }}
                      className="shrink-0 inline-flex items-center justify-center rounded-xl border border-white/18 bg-white/10 hover:bg-white/18 h-8 w-8 text-white/80 cursor-pointer"
                      aria-label="收起搜索"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </>
                }
              />
            </div>
          )}

          {/* 投影仪「分类」次级平铺托盘：带小尖角精准挂在顶栏「分类」按钮正下方 */}
          {cloudLoggedIn && roots.length > 0 && !trimmedQuery && subTab === 'category' && (
            <div className="flex justify-center pt-1 pb-0.5">
              <div
                ref={tvSubTrayRef}
                data-tv-row="true"
                className="cinema-cat-subtray relative inline-flex flex-wrap items-center justify-center gap-1.5 rounded-full px-3 py-1.5"
              >
                <span
                  aria-hidden="true"
                  className="cinema-cat-pointer pointer-events-none absolute -top-[6px] h-2.5 w-2.5 rotate-45"
                  style={{ left: tvSubPointerLeft !== null ? `${tvSubPointerLeft - 5}px` : '32%' }}
                />
                {categoryPills.map((pill) => {
                  const active = categoryFilter === pill.id;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => setCategoryFilter(pill.id)}
                      className={`inline-flex items-center gap-1 rounded-full px-3.5 py-1 text-xs font-extrabold cursor-pointer whitespace-nowrap tabular-nums ${
                        active ? 'cinema-cat-pill-active' : 'cinema-cat-pill'
                      }`}
                    >
                      <span>{pill.label}</span>
                      <span className="text-[10.5px] opacity-75">{pill.count}</span>
                    </button>
                  );
                })}

                <span aria-hidden="true" className="mx-1 h-4 w-px bg-white/18" />

                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={cycleCategorySort}
                  className="cinema-cat-pill inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-extrabold cursor-pointer whitespace-nowrap"
                  title="点击切换排序方式"
                >
                  <ArrowUpDown className="h-3 w-3 shrink-0" />
                  <span>{currentSortLabel}</span>
                </button>

                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => setCategoryOnlyUnwatched((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-extrabold cursor-pointer whitespace-nowrap ${
                    categoryOnlyUnwatched ? 'cinema-cat-pill-active' : 'cinema-cat-pill'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      categoryOnlyUnwatched ? 'bg-current' : 'border border-current'
                    }`}
                  />
                  <span>仅看未看</span>
                </button>
              </div>
            </div>
          )}
        </header>
      ) : (
        <header className="bistro-card p-3 sm:p-3.5 md:p-4 space-y-2.5">
          <div className="flex items-start justify-between gap-2 sm:gap-3">
            <div className="flex items-center gap-2 sm:gap-2.5 shrink-0 h-9 sm:h-10">
              <PetMascot variant="duo" className="h-9 w-9 sm:h-10 sm:w-10 rounded-xl border border-white/20 shrink-0" />
              <h1 className="text-base sm:text-lg font-extrabold text-white whitespace-nowrap leading-none">四宝影院</h1>
            </div>

            <div ref={topBarRef} className="flex items-start gap-1.5 sm:gap-2 shrink-0">
              {cloudLoggedIn && (
                <div
                  className="relative flex flex-col items-stretch"
                  onMouseEnter={() => setCoverBtnHovered(true)}
                  onMouseLeave={() => setCoverBtnHovered(false)}
                >
                  <button
                    type="button"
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
                    <span className="hidden sm:inline">
                      {coverCacheState.running ? `缓存中 ${coverPct}%` : '缓存所有封面'}
                    </span>
                    <span className="sm:hidden">
                      {coverCacheState.running ? `${coverPct}%` : '缓存封面'}
                    </span>
                  </button>

                  {coverBtnHovered && coverCacheState.allCached && !coverCacheState.running && (
                    <div
                      role="tooltip"
                      className="pointer-events-none absolute left-1/2 top-full z-30 mt-1.5 -translate-x-1/2 whitespace-nowrap rounded-lg border border-[#2E9E6B]/50 px-2.5 py-1 text-[11px] font-extrabold text-[#A7F3CB] shadow-lg"
                      style={{ backgroundColor: 'rgba(13, 22, 34, 0.96)' }}
                    >
                      已经缓存所有封面
                    </div>
                  )}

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
          </div>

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
                    onClick={() => void startCacheAllCovers()}
                    className="rounded-lg bg-amber-400/20 hover:bg-amber-400/30 border border-amber-300/35 px-2 py-0.5 text-[10px] font-extrabold text-amber-100 cursor-pointer"
                  >
                    重试
                  </button>
                  <button
                    type="button"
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
      )}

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
          {/* 手机/桌面端：搜索栏 + 4 分页丝滑切换条（首页 | 分类 | 系列 | 电视台）；投影仪端已集成至顶栏 */}
          {!isTv && roots.length > 0 && (
            <div className="space-y-3">
              <SearchBar
                value={searchQuery}
                onChange={setSearchQuery}
                isTv={false}
                placeholder="搜索全部影片、剧集标题、演员或日期（如 2026 名侦探）…"
                rightSlot={
                  <button
                    type="button"
                    onClick={() => {
                      setSubSearchRestore({});
                      setSubSearchOpen(true);
                    }}
                    className="shrink-0 inline-flex items-center justify-center gap-1 rounded-xl border border-sky-300/35 bg-sky-400/14 hover:bg-sky-400/24 px-2.5 h-8 text-[11px] sm:text-xs font-extrabold text-sky-200 cursor-pointer transition-colors whitespace-nowrap"
                    title="搜索台词与高能名场面空降定位"
                  >
                    <MessageSquareText className="h-3.5 w-3.5 text-sky-300 shrink-0" />
                    <span>搜台词</span>
                  </button>
                }
              />

              {/* 四分页切换条：首页 | 分类 | 系列 | 电视台（支持页面左右滑动切换） */}
              {!trimmedQuery && (
                <div
                  role="tablist"
                  aria-label="首页频道切换"
                  className="cinema-tab-track relative grid grid-cols-4 rounded-2xl border border-white/16 p-1 backdrop-blur-md"
                >
                  <div
                    aria-hidden="true"
                    className="cinema-tab-active-pill pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/4)] rounded-xl bg-white shadow-[0_4px_14px_rgba(0,0,0,0.32)] transition-transform duration-200 ease-out"
                    style={{ transform: `translate3d(${safeTabIdx * 100}%, 0, 0)` }}
                  />

                  {HOME_TABS.map((tab) => {
                    const active = subTab === tab.id;
                    const Icon =
                      tab.id === 'home'
                        ? Film
                        : tab.id === 'category'
                          ? LayoutGrid
                          : tab.id === 'series'
                            ? Layers
                            : Tv;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => switchSubTab(tab.id, 'click')}
                        className={`relative z-10 flex items-center justify-center gap-1 sm:gap-1.5 rounded-xl py-2.5 text-xs sm:text-sm font-extrabold cursor-pointer transition-colors whitespace-nowrap ${
                          active ? 'text-[#141E2B]' : 'text-white/75 hover:text-white'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0" />
                        <span>{tab.label}</span>
                        {tab.id === 'tv' && (
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              active ? 'bg-rose-500' : 'bg-rose-400/90'
                            } animate-pulse`}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 搜索结果视图 */}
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
                              <div data-force-dark="true" className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'h-48 sm:h-52'}`}>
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
                              <div data-force-dark="true" className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'aspect-video'}`}>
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
            /* 左右滑动三分页内容容器 */
            <div
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={(e) => finishTouchSwipe(e.changedTouches[0]?.clientX ?? null)}
              onTouchCancel={() => finishTouchSwipe(null)}
              style={
                swipeDragX !== 0
                  ? { transform: `translate3d(${swipeDragX}px, 0, 0)` }
                  : undefined
              }
              className={swipeDragX === 0 ? 'transition-transform duration-200 ease-out' : ''}
            >
              {/* ==================== 第 1 页：片库（下饭抽一集 · 继续观看 · 最新入库 · 我的片库） ==================== */}
              {subTab === 'home' && (
                <div key="tab-home" className={`space-y-5 ${tabAnimClass}`}>
                  {/* ① 下饭抽一集：精致暖金单行聚焦卡片 */}
                  {roots.length > 0 && (
                    <button
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => setGachaOpen(true)}
                      className="gacha-spotlight-card tv-card tv-art-card group w-full rounded-[22px] border border-amber-300/35 px-4 py-3.5 text-left cursor-pointer shadow-[0_8px_24px_rgba(0,0,0,0.26)] transition-all hover:border-amber-300/65 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-400/22 border border-amber-300/45 text-amber-300 shadow">
                          <Dices className="h-5 w-5" />
                        </span>
                        <div className="min-w-0">
                          <div className="text-sm sm:text-base font-extrabold text-white flex items-center gap-1.5">
                            <span>下饭抽一集</span>
                            <span className="rounded-full bg-amber-400/20 border border-amber-300/35 px-2 py-0.5 text-[10px] font-extrabold text-amber-200">
                              盲盒开播
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] font-bold text-white/75 truncate">
                            不知道看啥？一键摇出高能日综陪你下饭
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-amber-300 text-[#141E2B] px-3.5 py-2 text-xs font-extrabold shadow-md group-hover:scale-105 transition-transform">
                        <Dices className="h-3.5 w-3.5" />
                        <span>抽一集</span>
                      </span>
                    </button>
                  )}

                  {/* ② 继续观看 */}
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
                              <div data-force-dark="true" className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'aspect-video'}`}>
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

                              <div className="h-1.5 w-full overflow-hidden" style={{ backgroundColor: 'rgba(255, 255, 255, 0.22)' }}>
                                <div className="h-full" style={{ width: `${pct}%`, backgroundColor: 'rgba(226, 229, 234, 0.92)' }} />
                              </div>

                              <div
                                data-force-dark={show.posterFileId || show.fanartFileId || show.fallbackImage ? 'true' : undefined}
                                className="tv-card-body relative overflow-hidden p-3 space-y-0.5"
                              >
                                {(show.posterFileId || show.fanartFileId || show.fallbackImage) && (
                                  <div className="continue-poster-layer pointer-events-none absolute inset-0 overflow-hidden select-none">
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
                                    <div
                                      className="continue-dark-scrim absolute inset-0"
                                      style={{
                                        background:
                                          'linear-gradient(90deg, rgba(16, 24, 36, 0.90) 0%, rgba(16, 24, 36, 0.74) 48%, rgba(16, 24, 36, 0.24) 76%, rgba(16, 24, 36, 0.08) 100%)',
                                      }}
                                    />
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

                  {/* ③ 最新入库 */}
                  {recentData.items.length > 0 && (
                    <section className={isTv ? 'space-y-1.5' : 'space-y-3'}>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <h2 className="text-base font-extrabold text-white flex items-center gap-1.5">
                            <Sparkles className="h-4 w-4 text-rose-300" />
                            <span>最新入库</span>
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
                              <div data-force-dark="true" className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'aspect-video'}`}>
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

                  {/* ④ 空片库提示或快捷跳转「分类」片库 */}
                  {roots.length === 0 ? (
                    <div className="bistro-card p-8 flex flex-col items-center text-center gap-3">
                      <PetMascot variant="loaf" className="h-20 w-20 rounded-2xl" />
                      <div className="text-sm font-extrabold text-white">
                        {anyScanning ? '正在自动扫描 /我的备份 下的视频文件夹…' : '暂未在 /我的备份 发现视频文件夹'}
                      </div>
                      <p className="text-xs font-bold text-white/75 max-w-sm leading-relaxed">
                        将剧集、电影或综艺文件夹放在天翼云盘 <code className="rounded bg-white/15 px-1.5 py-0.5 text-white">/我的备份/</code> 目录下（如 <code className="rounded bg-white/15 px-1.5 py-0.5 text-white">/我的备份/电影/星际穿越</code>），系统会自动识别并分类展示。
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
                    <button
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => switchSubTab('category', 'click')}
                      className="bistro-card tv-card tv-row-btn w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer hover:border-sky-300/45 transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-400/18 border border-sky-300/35 text-sky-300">
                          <LayoutGrid className="h-5 w-5" />
                        </span>
                        <div className="min-w-0">
                          <div className="text-sm font-extrabold text-white truncate">
                            按分类逛全部片库（共 {roots.length} 部）
                          </div>
                          <div className="text-[11px] font-bold text-white/65 truncate">
                            {categoryPills
                              .filter((p) => p.id !== 'all')
                              .map((p) => `${p.label} ${p.count}`)
                              .join(' · ') || '综艺 · 电影 · 剧集自动分类'}
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 inline-flex items-center gap-0.5 text-xs font-extrabold text-sky-300">
                        <span>进入分类</span>
                        <ChevronRight className="h-4 w-4" />
                      </span>
                    </button>
                  )}
                </div>
              )}

              {/* ==================== 第 2 页：分类（全片库平铺筛选 + 排序 + 海报墙） ==================== */}
              {subTab === 'category' && (
                <div key="tab-category" className={`space-y-4 ${tabAnimClass}`}>
                  {/* 手机 / 桌面端：双排轻量筛选卡片（独立横滑 data-hscroll，与外层 4 Tab 滑动零冲突） */}
                  {!isTv && roots.length > 0 && (
                    <section className="cinema-cat-subtray rounded-2xl p-3 space-y-2.5">
                      <div
                        data-hscroll="true"
                        className="flex items-center gap-1.5 overflow-x-auto no-scrollbar"
                      >
                        <span className="shrink-0 text-[11px] font-extrabold text-white/55 pr-1">品类</span>
                        {categoryPills.map((pill) => {
                          const active = categoryFilter === pill.id;
                          return (
                            <button
                              key={pill.id}
                              type="button"
                              onClick={() => setCategoryFilter(pill.id)}
                              className={`shrink-0 inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-extrabold cursor-pointer whitespace-nowrap tabular-nums transition-colors ${
                                active ? 'cinema-cat-pill-active' : 'cinema-cat-pill'
                              }`}
                            >
                              <span>{pill.label}</span>
                              <span className="text-[10.5px] opacity-75">{pill.count}</span>
                            </button>
                          );
                        })}
                      </div>

                      <div
                        data-hscroll="true"
                        className="flex items-center gap-1.5 overflow-x-auto no-scrollbar"
                      >
                        <span className="shrink-0 text-[11px] font-extrabold text-white/55 pr-1">排序</span>
                        {CATEGORY_SORT_OPTIONS.map((opt) => {
                          const active = categorySort === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setCategorySort(opt.id)}
                              className={`shrink-0 rounded-xl px-2.5 py-1 text-[11px] font-extrabold cursor-pointer whitespace-nowrap transition-colors border ${
                                active
                                  ? 'bg-white/20 text-white border-white/35'
                                  : 'bg-white/6 text-white/68 border-white/10 hover:bg-white/12'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          onClick={() => setCategoryOnlyUnwatched((v) => !v)}
                          className={`shrink-0 inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-extrabold cursor-pointer whitespace-nowrap transition-colors border ${
                            categoryOnlyUnwatched
                              ? 'bg-sky-400/22 text-sky-200 border-sky-300/50'
                              : 'bg-white/6 text-white/68 border-white/10 hover:bg-white/12'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              categoryOnlyUnwatched ? 'bg-sky-300' : 'border border-current'
                            }`}
                          />
                          <span>仅看未看</span>
                        </button>
                      </div>
                    </section>
                  )}

                  {/* 结果统计头 + 满宽海报墙 */}
                  <section className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-base font-extrabold text-white tabular-nums">
                        {categoryFilter === 'all' ? '全部影片' : getShowCategoryLabel(categoryFilter)} · 共{' '}
                        {filteredCategoryRoots.length} 部
                        {categoryOnlyUnwatched ? '（仅未看）' : ''}
                      </h2>
                      <span className="text-[11px] font-bold text-white/65">按{currentSortLabel}</span>
                    </div>

                    {roots.length === 0 ? (
                      <div className="bistro-card p-8 flex flex-col items-center text-center gap-3">
                        <PetMascot variant="loaf" className="h-20 w-20 rounded-2xl" />
                        <div className="text-sm font-extrabold text-white">
                          {anyScanning ? '正在自动扫描 /我的备份 下的视频文件夹…' : '暂未在 /我的备份 发现视频文件夹'}
                        </div>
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
                    ) : filteredCategoryRoots.length === 0 ? (
                      <div className="bistro-card p-8 flex flex-col items-center text-center gap-2.5">
                        <div className="text-sm font-extrabold text-white">当前筛选条件下暂无影片</div>
                        <div className="text-xs font-bold text-white/65">
                          可关闭「仅看未看」或切换其他分类查看全部片库。
                        </div>
                        <button
                          type="button"
                          data-tv-focusable="true"
                          onClick={() => {
                            setCategoryFilter('all');
                            setCategoryOnlyUnwatched(false);
                          }}
                          className="bistro-btn-soft mt-1 px-4 py-2 text-xs font-extrabold"
                        >
                          查看全部影片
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
                        {filteredCategoryRoots.map((root) => {
                          const show = shows[root.id];
                          const scanning = Boolean(scanningIds[root.id]);
                          const { primary: displayTitle, secondary: subTitle } = getShowDisplayTitles(root.name, show?.meta);
                          const cat = showCategoryMap[root.id] || 'other';
                          const showCatBadge = categoryFilter === 'all' && activeCategoryCount > 1;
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
                                if (
                                  e.key === 'Enter' ||
                                  e.key === ' ' ||
                                  e.key === 'Select' ||
                                  e.keyCode === 13 ||
                                  e.keyCode === 23 ||
                                  e.keyCode === 66
                                ) {
                                  e.preventDefault();
                                  openShow();
                                }
                              }}
                              className={`tv-card group bistro-card overflow-hidden text-left cursor-pointer block w-full h-full transition-shadow duration-300 ${
                                restoredHighlightKey === focusKey ? 'ring-2 ring-white/80 shadow-[0_0_24px_rgba(255,255,255,0.28)]' : ''
                              }`}
                            >
                              <div
                                data-force-dark="true"
                                className={`relative w-full overflow-hidden bg-[#141F2C] ${
                                  isTv ? 'h-40' : 'h-48 sm:h-52'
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

                                <div className="absolute left-2 top-2 flex items-center gap-1.5">
                                  {show?.meta.rating && (
                                    <span className="rounded-lg bg-[#2E9E6B] px-1.5 py-0.5 text-[10px] font-extrabold text-white shadow tabular-nums">
                                      {show.meta.ratingSource?.toLowerCase() === 'douban' ? '豆 ' : '★ '}
                                      {show.meta.rating.toFixed(1)}
                                    </span>
                                  )}
                                  {showCatBadge && (
                                    <span
                                      className={`rounded-lg px-1.5 py-0.5 text-[10px] font-extrabold shadow ${getCategoryBadgeClass(cat)}`}
                                    >
                                      {getShowCategoryLabel(cat)}
                                    </span>
                                  )}
                                </div>

                                {scanning ? (
                                  <span className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white">
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  </span>
                                ) : (
                                  show && (
                                    <span className="absolute right-2 bottom-2 rounded-lg bg-black/70 px-2 py-0.5 text-[10px] font-extrabold text-white tabular-nums">
                                      {cat === 'movie' && show.episodeCount === 1
                                        ? '电影'
                                        : `${show.seasons.length > 0 ? `${show.seasons.length} 季 · ` : ''}${show.episodeCount} 集`}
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
                </div>
              )}

              {/* ==================== 第 2 页：系列（15 大电影感主题宇宙海报 + 神回 + 历史上的今天） ==================== */}
              {subTab === 'series' && (
                <div key="tab-series" className={tabAnimClass}>
                  <HomeSeriesTab
                    isTv={isTv}
                    universeCollections={universeCollections}
                    godEpisodes={godEpisodes}
                    onThisDay={onThisDay}
                    familySocial={familySocial}
                    restoredHighlightKey={restoredHighlightKey}
                    cardRefs={cardRefs}
                    onSelectUniverse={(col) => {
                      setCollectionModalRestore({});
                      setActiveUniverse(col);
                    }}
                    onPlayUniverse={(col, items) => {
                      saveHomeReturnState({
                        scrollY: Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0),
                        searchQuery,
                        focusKey: `series:${col.id}`,
                        subTab: 'series',
                        modal: null,
                      });
                      openPlaylistPlayback(`${col.emoji} ${col.title}`, items, 0);
                    }}
                    onOpenFromHome={openFromHome}
                  />
                </div>
              )}

              {/* ==================== 第 3 页：电视台（四宝电视台 5 频道电影感轮播大厅） ==================== */}
              {subTab === 'tv' && (
                <div key="tab-tv" className={tabAnimClass}>
                  <HomeTvTab
                    isTv={isTv}
                    shows={shows}
                    familySocial={familySocial}
                    progressMap={progressMap}
                    restoredHighlightKey={restoredHighlightKey}
                    cardRefs={cardRefs}
                    onSelectChannel={(chId) => {
                      saveHomeReturnState({
                        scrollY: Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0),
                        searchQuery,
                        focusKey: `tv:${chId}`,
                        subTab: 'tv',
                        modal: null,
                      });
                      openTvChannel(chId);
                    }}
                  />
                </div>
              )}
            </div>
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

      {/* 📝 搜台词空降名场面 */}
      <SubtitleSearchModal
        open={subSearchOpen}
        onClose={() => {
          setSubSearchOpen(false);
          setSubSearchRestore({});
        }}
        initialQuery={subSearchRestore.query}
        initialScrollTop={subSearchRestore.scrollTop}
        highlightHitKey={subSearchRestore.hitKey}
        onJumpToHit={(hit, meta) => {
          saveHomeReturnState({
            scrollY: Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0),
            searchQuery,
            focusKey: '',
            subTab,
            modal: {
              kind: 'subtitle',
              query: meta.query,
              scrollTop: meta.scrollTop,
              focusItemKey: meta.hitKey,
            },
          });
          navigate({
            name: 'player',
            rootId: hit.rootId,
            seasonKey: hit.seasonKey,
            fileId: hit.fileId,
            startAt: hit.timeSec,
          });
        }}
      />

      {/* 🎞️ 主题宇宙合集详情与一键连播 */}
      <CollectionDetailModal
        open={Boolean(activeUniverse)}
        onClose={() => {
          setActiveUniverse(null);
          setCollectionModalRestore({});
        }}
        universe={activeUniverse}
        playlist={null}
        initialScrollTop={collectionModalRestore.scrollTop}
        highlightFileId={collectionModalRestore.fileId}
        onBeforePlay={({ scrollTop, fileId }) => {
          saveHomeReturnState({
            scrollY: Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0),
            searchQuery,
            focusKey: activeUniverse ? `series:${activeUniverse.id}` : '',
            subTab: 'series',
            modal: activeUniverse
              ? {
                  kind: 'universe',
                  id: activeUniverse.id,
                  scrollTop,
                  focusItemKey: fileId,
                }
              : null,
          });
        }}
      />

      {/* 投影仪主页退出 App 确认弹窗 */}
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
            className="cinema-modal-surface w-full max-w-xs rounded-[24px] border border-white/25 p-5 text-center text-white shadow-2xl space-y-4 backdrop-blur-xl animate-pop-up"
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
