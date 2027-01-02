import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  ArrowLeft,
  AudioLines,
  Award,
  Cast,
  ChevronLeft,
  Cpu,
  Eye,
  FastForward,
  ListVideo,
  Loader2,
  Lock,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Moon,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  Rewind,
  Send,
  Shuffle,
  SkipForward,
  Star,
  Subtitles,
  Sun,
  Trash2,
  Tv,
  Unlock,
  Volume1,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import { CloudImage } from '../components/CloudImage';
import { EpisodeReviewModal } from '../components/EpisodeReviewModal';
import { HorizontalScrollRow } from '../components/HorizontalScrollRow';
import { TvChannelModal } from '../components/TvChannelModal';
import {
  Cloud189,
  getDirectPlayableUrl,
  getFileText,
  getFileUrl,
  getPlayableUrl,
  isDesktopCloud,
  isNativeCloud,
  prefetchEpisodeStream,
  type DlnaControlAction,
  type DlnaDevice,
} from '../engine/cloud189';
import {
  TV_CHANNELS,
  buildTvChannelQueue,
  getTvChannelMeta,
} from '../engine/discoveryEngine';
import { saveEpisodeDuration } from '../engine/durationCache';
import { estimateResumeByteOffset, estimateResumeRatio } from '../engine/hotStreamCache';
import {
  PRESET_MOMENT_STAMPS,
  getEpisodeMoments,
  getEpisodeReviews,
  getOtherFamilyStatusForEpisode,
} from '../engine/familySocialService';
import { findEpisode, getShowDisplayTitles, isLikelyHardsubVideo, shouldAutoEnableSubtitle } from '../engine/library';
import {
  NativePlayer,
  buildWindowsTranscodeUrl,
  canBrowserPlayHevc8Bit,
  extractProxyBaseAndKey,
  fetchWindowsEmbeddedSub,
  formatTrackDisplayName,
  getNativePlaybackCaps,
  probeWindowsStream,
  shouldAutoUseEnhancedDecode,
  type NativePlaybackCaps,
  type NativePlayerEventPayload,
  type UnifiedAudioTrack,
  type UnifiedSubtitleTrack,
} from '../engine/playbackController';
import { formatDuration } from '../engine/progressService';
import type { RemoteCommandPayload } from '../engine/remoteControlService';
import { recordEpisodeSubtitlesToIndex } from '../engine/subtitleIndexService';
import { cuesToSrt, findActiveSubtitleText, parseSubtitleCues, type SubtitleCue } from '../engine/subtitleParser';
import { useCinema } from '../store/useCinemaStore';
import type { DecodeMode, EpisodeMoment, PlaylistEpisodeRef, SubtitleSize, TvChannelId } from '../types';

interface PlayerPageProps {
  rootId: string;
  seasonKey: string;
  fileId: string;
  startAt?: number;
  tvChannelId?: TvChannelId;
  playlistTitle?: string;
  playlistItems?: PlaylistEpisodeRef[];
}

const SLEEP_PRESETS = [15, 30, 45, 60, 90] as const;
const DANMAKU_LANE_TOPS = ['9%', '16.5%', '24%', '31.5%'] as const;

interface FlyingDanmaku {
  instanceKey: string;
  moment: EpisodeMoment;
  lane: number;
  durationSec: number;
  isOwnFresh?: boolean;
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
const SUBTITLE_SIZE_OPTIONS: Array<{ key: SubtitleSize; label: string }> = [
  { key: 'small', label: '小' },
  { key: 'medium', label: '中' },
  { key: 'large', label: '大' },
];
const SUBTITLE_SIZE_LABELS: Record<SubtitleSize, string> = {
  small: '小',
  medium: '中',
  large: '大',
};
// 透明 1x1 像素占位图：彻底屏蔽 Android WebView 在 <video> 首帧未解码前绘制的灰色大圆播放图标
const TRANSPARENT_POSTER =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

type GestureMode = 'none' | 'longpress' | 'seek' | 'volume' | 'brightness';

interface GestureState {
  active: boolean;
  mode: GestureMode;
  startX: number;
  startY: number;
  startTime: number;
  startVolume: number;
  startBrightness: number;
  targetTime: number;
  pointerId: number;
  moved: boolean;
}

export const PlayerPage: React.FC<PlayerPageProps> = ({
  rootId,
  seasonKey,
  fileId,
  startAt,
  tvChannelId,
  playlistTitle,
  playlistItems,
}) => {
  const {
    isTv,
    shows,
    progressMap,
    recordProgress,
    accountSession,
    familySocial,
    familyMembers,
    addEpisodeMoment,
    deleteEpisodeMoment,
    prefs,
    updatePrefs,
    goBack,
    showToast,
  } = useCinema();

  const [curRootId, setCurRootId] = useState(rootId);
  const [curSeasonKey, setCurSeasonKey] = useState(seasonKey);
  const [curFileId, setCurFileId] = useState(fileId);
  const [activeTvChannelId, setActiveTvChannelId] = useState<TvChannelId | undefined>(tvChannelId);
  const [queueTitle, setQueueTitle] = useState<string | undefined>(playlistTitle);
  const [queueItems, setQueueItems] = useState<PlaylistEpisodeRef[]>(playlistItems || []);
  const [tvChannelModalOpen, setTvChannelModalOpen] = useState(false);

  // 路由入参变化（如收到手机无线遥控推送新剧集或切台）时同步播放器当前状态
  useEffect(() => {
    setCurRootId(rootId);
    setCurSeasonKey(seasonKey);
    setCurFileId(fileId);
    setActiveTvChannelId(tvChannelId);
    setQueueTitle(playlistTitle);
    setQueueItems(playlistItems || []);
  }, [fileId, playlistItems, playlistTitle, rootId, seasonKey, tvChannelId]);

  const show = shows[curRootId];
  const showDisplayTitle = show ? getShowDisplayTitles(show.root.name, show.meta).primary : '';
  const activeChannelMeta = useMemo(
    () => (activeTvChannelId ? getTvChannelMeta(activeTvChannelId) : null),
    [activeTvChannelId]
  );
  const loc = useMemo(
    () => (show ? findEpisode(show, curSeasonKey, curFileId) : null),
    [show, curSeasonKey, curFileId]
  );
  const episode = loc ? loc.season.episodes[loc.index] : null;
  const nextTarget = useMemo(() => {
    // 1. 四宝电视台或主题片单连播模式：按片单队列跨剧集无缝切下一期（电视台自动循环）
    if (queueItems.length > 1) {
      const qIdx = queueItems.findIndex((q) => q.fileId === curFileId);
      const nextIdx = qIdx >= 0 ? qIdx + 1 : 0;
      const wrappedIdx = nextIdx < queueItems.length ? nextIdx : activeTvChannelId ? 0 : -1;
      if (wrappedIdx >= 0 && wrappedIdx < queueItems.length) {
        const ref = queueItems[wrappedIdx];
        const nextShow = shows[ref.rootId];
        const found = nextShow ? findEpisode(nextShow, ref.seasonKey, ref.fileId) : null;
        if (nextShow && found) {
          return {
            rootId: ref.rootId,
            seasonKey: found.season.key,
            seasonLabel: found.season.label,
            index: found.index,
            episode: found.season.episodes[found.index],
          };
        }
      }
    }
    // 2. 常规单剧顺序连播
    if (!show || !loc) return null;
    if (loc.index + 1 < loc.season.episodes.length) {
      return {
        rootId: curRootId,
        seasonKey: loc.season.key,
        seasonLabel: loc.season.label,
        index: loc.index + 1,
        episode: loc.season.episodes[loc.index + 1],
      };
    }
    const sIdx = show.seasons.findIndex((s) => s.key === loc.season.key);
    if (sIdx >= 0 && sIdx + 1 < show.seasons.length && show.seasons[sIdx + 1].episodes.length > 0) {
      const nextSeason = show.seasons[sIdx + 1];
      return {
        rootId: curRootId,
        seasonKey: nextSeason.key,
        seasonLabel: nextSeason.label,
        index: 0,
        episode: nextSeason.episodes[0],
      };
    }
    return null;
  }, [activeTvChannelId, curFileId, curRootId, loc, queueItems, show, shows]);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerSeasonKey, setDrawerSeasonKey] = useState(seasonKey);
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);

  // 💬 家庭高能名场面 & 从右往左滚动弹幕状态
  const [momentsModalOpen, setMomentsModalOpen] = useState(false);
  const [danmakuEnabled, setDanmakuEnabled] = useState(true);
  const [momentDraftText, setMomentDraftText] = useState('');
  const [momentDraftTime, setMomentDraftTime] = useState(0);
  const [flyingDanmaku, setFlyingDanmaku] = useState<FlyingDanmaku[]>([]);
  const momentsWasPlayingRef = useRef(false);
  const firedDanmakuRef = useRef<Set<string>>(new Set());
  const lastDanmakuSecRef = useRef<number>(-1);
  const danmakuLaneRef = useRef<number>(0);
  const danmakuSeqRef = useRef<number>(0);

  // 🏆 神回打分弹窗 & 播完评分引导
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [endedOverlayOpen, setEndedOverlayOpen] = useState(false);

  // 🌙 睡前神器：睡眠定时 & 播完本集自动停
  const [sleepModalOpen, setSleepModalOpen] = useState(false);
  const [sleepMode, setSleepMode] = useState<'off' | 'episode_end' | 'countdown'>('off');
  const [sleepEndsAt, setSleepEndsAt] = useState<number | null>(null);
  const [sleepRemainSec, setSleepRemainSec] = useState(0);
  const [sleepTriggeredMsg, setSleepTriggeredMsg] = useState('');
  const initialStartAtConsumedRef = useRef(false);

  const activeEpBtnRef = useRef<HTMLButtonElement | null>(null);
  const activeSeasonTabRef = useRef<HTMLButtonElement | null>(null);
  const confirmExitBtnRef = useRef<HTMLButtonElement | null>(null);
  const hudBottomBarRef = useRef<HTMLDivElement | null>(null);
  const [hudFocusActive, setHudFocusActive] = useState(false);
  const hudFocusActiveRef = useRef(false);
  hudFocusActiveRef.current = hudFocusActive;

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [streamUrl, setStreamUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [firstFrameReady, setFirstFrameReady] = useState(false);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const scrubTimeRef = useRef<number | null>(null);
  const pendingSeekTimerRef = useRef<number | null>(null);
  const pendingSeekTargetRef = useRef<number | null>(null);
  const pendingSeekDeltaRef = useRef<number>(0);
  const [duration, setDuration] = useState(0);
  const [speedIdx, setSpeedIdx] = useState(1);
  const [hudVisible, setHudVisible] = useState(true);
  const [locked, setLocked] = useState(false);
  const [landscape, setLandscape] = useState(true);
  const [desktopFullscreen, setDesktopFullscreen] = useState(false);
  const [inPipMode, setInPipMode] = useState(false);
  const [miniHovered, setMiniHovered] = useState(false);
  const isDesktop = isDesktopCloud();

  // DLNA 投屏状态（手机端默认走手机 6 线程加速中转并支持切换电视直连，Windows 桌面端默认直连 CDN）
  const [castModalOpen, setCastModalOpen] = useState(false);
  const [castScanning, setCastScanning] = useState(false);
  const [castDevices, setCastDevices] = useState<DlnaDevice[]>([]);
  const [castError, setCastError] = useState('');
  const [castLanIp, setCastLanIp] = useState('');
  const [castMode, setCastMode] = useState<'proxy' | 'direct'>(() => (isDesktopCloud() ? 'direct' : 'proxy'));
  const [castingDevice, setCastingDevice] = useState<DlnaDevice | null>(null);
  const [castState, setCastState] = useState<string>('TRANSITIONING');
  const [castPos, setCastPos] = useState(0);
  const [castDur, setCastDur] = useState(0);
  const [castVol, setCastVol] = useState(-1);
  const [castBusy, setCastBusy] = useState(false);
  const [castSubEnabled, setCastSubEnabled] = useState(true);
  const [castSubSent, setCastSubSent] = useState(false);
  const [castScrubTime, setCastScrubTime] = useState<number | null>(null);
  const castScrubRef = useRef<number | null>(null);
  const castDeviceRef = useRef<DlnaDevice | null>(null);
  const castPosRef = useRef<number>(0);
  const castDurRef = useRef<number>(0);
  const castEpisodeIdRef = useRef<string>('');
  const castModeRef = useRef<'proxy' | 'direct'>(isDesktopCloud() ? 'direct' : 'proxy');
  castDeviceRef.current = castingDevice;
  castPosRef.current = castPos;
  castDurRef.current = castDur;
  castModeRef.current = castMode;
  const miniDragRef = useRef<{ down: boolean; startX: number; startY: number; dragged: boolean }>({
    down: false,
    startX: 0,
    startY: 0,
    dragged: false,
  });

  const [seekHint, setSeekHint] = useState('');
  const [boost2x, setBoost2x] = useState(false);
  const [seekPreview, setSeekPreview] = useState<{ target: number; delta: number } | null>(null);
  const [meterHud, setMeterHud] = useState<{ kind: 'volume' | 'brightness'; pct: number } | null>(null);

  const [subCues, setSubCues] = useState<SubtitleCue[]>([]);
  const [subLoadedFileId, setSubLoadedFileId] = useState('');
  const [subEnabled, setSubEnabled] = useState(false);
  const subtitleSize: SubtitleSize = prefs.subtitleSize || 'medium';
  const decodeMode: DecodeMode = prefs.decodeMode || 'auto';

  // 🎬 杜比/MKV/HEVC 10-bit 增强解码状态（Android Media3+FFmpeg / Windows FFmpeg 转码代理）
  const [nativeCaps, setNativeCaps] = useState<NativePlaybackCaps>({
    available: false,
    engine: 'none',
    codecs: [],
  });
  const nativeCapsRef = useRef<NativePlaybackCaps>(nativeCaps);
  nativeCapsRef.current = nativeCaps;

  const [playbackBackend, setPlaybackBackend] = useState<'html5' | 'android-native' | 'win-transcode'>('html5');
  const playbackBackendRef = useRef<'html5' | 'android-native' | 'win-transcode'>('html5');
  playbackBackendRef.current = playbackBackend;

  const [audioTracks, setAudioTracks] = useState<UnifiedAudioTrack[]>([]);
  const [selectedAudioIdx, setSelectedAudioIdx] = useState<number>(0);
  const [embeddedSubTracks, setEmbeddedSubTracks] = useState<UnifiedSubtitleTrack[]>([]);
  const [selectedEmbeddedSubIdx, setSelectedEmbeddedSubIdx] = useState<number>(-1);
  const [usingEmbeddedSub, setUsingEmbeddedSub] = useState<boolean>(false);
  const [nativeCueText, setNativeCueText] = useState<string>('');

  const rawProxyUrlRef = useRef<string>('');
  const transcodeBaseTimeRef = useRef<number>(0);
  const transcodeVmodeRef = useRef<'auto' | 'copy' | 'h264'>('auto');
  const transcodeAudioTrackRef = useRef<number>(0);
  const transcodeSessionRef = useRef<string>('win_player_main');
  const probedDurationRef = useRef<number>(0);
  const nativeCurrentTimeRef = useRef<number>(0);
  const nativeDurationRef = useRef<number>(0);
  const nativePausedRef = useRef<boolean>(true);
  const nativeVideoDimsRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const nativeFirstFrameRenderedRef = useRef<boolean>(false);
  const nativePlayStartMsRef = useRef<number>(0);
  const nativeNoVideoWarnedRef = useRef<boolean>(false);
  const nativeLoadedFileIdRef = useRef<string>('');
  const nativeListenerReadyRef = useRef<Promise<void>>(Promise.resolve());
  const nativeEventHandlerRef = useRef<(ev: NativePlayerEventPayload) => void>(() => {});
  const fetchStreamRef = useRef<
    (
      targetFileId: string,
      resumeAt: number,
      forceRefresh?: boolean,
      overrideBackend?: 'auto' | 'enhanced' | 'html5'
    ) => Promise<void>
  >(async () => {});
  const persistProgressRef = useRef<(flushCloud?: boolean, overridePos?: number) => void>(() => {});
  const stopEnhancedBackendsRef = useRef<() => void>(() => {});
  const enhancedFallbackEpisodeRef = useRef<string>('');
  const html5PlaySinceMsRef = useRef<number>(0);
  const loadGenRef = useRef<number>(0);
  const handlePlaybackEndedRef = useRef<() => void>(() => {});
  const [viewport, setViewport] = useState<{ w: number; h: number }>(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight || 720 : 720,
  }));

  useEffect(() => {
    const syncViewport = () => {
      setViewport({
        w: window.innerWidth || 1280,
        h: window.innerHeight || 720,
      });
    };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    window.addEventListener('orientationchange', syncViewport);
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', syncViewport);
    };
  }, []);

  const resumePosRef = useRef<number>(0);
  const retryCountRef = useRef<number>(0);
  const retryTimerRef = useRef<number | null>(null);
  const hudTimerRef = useRef<number | null>(null);
  const seekHintTimerRef = useRef<number | null>(null);
  const lastSavedRef = useRef<number>(0);
  const latestPlaybackRef = useRef<{
    fileId: string;
    rootId: string;
    seasonKey: string;
    position: number;
    duration: number;
  } | null>(null);
  const brightnessRef = useRef<number>(0.75);
  const systemVolumeRef = useRef<number>(1);
  const systemVolumeMaxRef = useRef<number>(15);
  const hasNativeVolumeRef = useRef<boolean>(false);
  const lastVolIndexRef = useRef<number>(-1);
  const longPressTimerRef = useRef<number | null>(null);
  const tapTimerRef = useRef<number | null>(null);
  const lastTapRef = useRef<{ time: number; x: number }>({ time: 0, x: 0 });
  const keyRightHoldRef = useRef<boolean>(false);

  const gestureRef = useRef<GestureState>({
    active: false,
    mode: 'none',
    startX: 0,
    startY: 0,
    startTime: 0,
    startVolume: 1,
    startBrightness: 0.75,
    targetTime: 0,
    pointerId: -1,
    moved: false,
  });

  // 打开选集抽屉时，默认切到当前正在播放的季，并平滑定位到当前集
  useEffect(() => {
    if (!drawerOpen || !loc) return;
    setDrawerSeasonKey(loc.season.key);
  }, [drawerOpen, loc]);

  useEffect(() => {
    if (!drawerOpen || !loc) return;
    const t = window.setTimeout(() => {
      activeSeasonTabRef.current?.scrollIntoView({ inline: 'center', block: 'nearest' });
      if (drawerSeasonKey === loc.season.key && activeEpBtnRef.current) {
        activeEpBtnRef.current.scrollIntoView({ block: 'center', behavior: 'auto' });
        if (isTv) activeEpBtnRef.current.focus({ preventScroll: true });
      }
    }, 60);
    return () => window.clearTimeout(t);
  }, [drawerOpen, drawerSeasonKey, loc, isTv]);

  const drawerSeason = useMemo(() => {
    if (!show) return null;
    return show.seasons.find((s) => s.key === drawerSeasonKey) || loc?.season || show.seasons[0] || null;
  }, [show, drawerSeasonKey, loc]);

  // 进入全屏横屏 + 屏幕常亮，退出恢复（Windows 桌面端默认窗口内播放，按全屏按钮/F/F11切换全屏）
  useEffect(() => {
    document.body.dataset.playerActive = 'true';
    if (isNativeCloud()) {
      if (!isDesktop) void Cloud189.setImmersive({ on: true }).catch(() => {});
      void Cloud189.setKeepScreenOn({ on: true }).catch(() => {});
      if (!isTv && !isDesktop) void Cloud189.setOrientation({ mode: 'landscape' }).catch(() => {});
      if (!isDesktop) {
        // 读取真实 Android 系统媒体音量与亮度，保证视频页滑动手势与系统音量 100% 对齐
        void Cloud189.getVolume?.()
          .then((res) => {
            if (res && typeof res.level === 'number' && res.level >= 0) {
              hasNativeVolumeRef.current = true;
              systemVolumeRef.current = Math.max(0, Math.min(1, res.level));
              if (res.max && res.max > 0) systemVolumeMaxRef.current = res.max;
              if (typeof res.index === 'number') lastVolIndexRef.current = res.index;
              if (videoRef.current) videoRef.current.volume = 1;
            }
          })
          .catch(() => {});
        void Cloud189.getBrightness?.()
          .then((res) => {
            if (res && typeof res.level === 'number' && res.level >= 0) {
              brightnessRef.current = Math.max(0.05, Math.min(1, res.level));
            }
          })
          .catch(() => {});
      }
    }
    return () => {
      delete document.body.dataset.playerActive;
      if (isNativeCloud()) {
        void Cloud189.setImmersive({ on: false }).catch(() => {});
        void Cloud189.setKeepScreenOn({ on: false }).catch(() => {});
        void Cloud189.setBrightness({ level: -1 }).catch(() => {});
        if (isDesktop) {
          void Cloud189.setMiniWindow?.({ on: false }).catch(() => {});
        } else if (!isTv) {
          void Cloud189.setPipState?.({ enabled: false, playing: false }).catch(() => {});
          void Cloud189.setOrientation({ mode: 'auto' }).catch(() => {});
        }
      }
    };
  }, [isTv, isDesktop]);

  const getVisibleHudButtons = useCallback((): HTMLButtonElement[] => {
    const root = hudBottomBarRef.current;
    if (!root) return [];
    return Array.from(root.querySelectorAll<HTMLButtonElement>('[data-tv-hud-btn="true"]')).filter((btn) => {
      if (btn.disabled) return false;
      const r = btn.getBoundingClientRect();
      return r.width > 4 && r.height > 4;
    });
  }, []);

  const clearHudFocus = useCallback(() => {
    hudFocusActiveRef.current = false;
    setHudFocusActive(false);
    const active = document.activeElement as HTMLElement | null;
    if (active && hudBottomBarRef.current && hudBottomBarRef.current.contains(active)) {
      active.blur();
    }
    hudBottomBarRef.current?.querySelectorAll('.tv-focused').forEach((el) => el.classList.remove('tv-focused'));
  }, []);

  const bumpHud = useCallback(
    (keepOpen = false) => {
      setHudVisible(true);
      if (hudTimerRef.current !== null) window.clearTimeout(hudTimerRef.current);
      const isPausedNow =
        playbackBackendRef.current === 'android-native'
          ? nativePausedRef.current
          : Boolean(videoRef.current?.paused);
      if (keepOpen || (isTv && (hudFocusActiveRef.current || isPausedNow))) {
        hudTimerRef.current = null;
        return;
      }
      hudTimerRef.current = window.setTimeout(() => {
        const pausedCheck =
          playbackBackendRef.current === 'android-native'
            ? nativePausedRef.current
            : Boolean(videoRef.current?.paused);
        if (!drawerOpen && !hudFocusActiveRef.current && !(isTv && pausedCheck)) {
          setHudVisible(false);
        }
      }, 4200);
    },
    [drawerOpen, isTv]
  );

  const focusHudBar = useCallback(
    (preferred: 'play' | 'subtitle' = 'play') => {
      hudFocusActiveRef.current = true;
      setHudFocusActive(true);
      setHudVisible(true);
      if (hudTimerRef.current !== null) {
        window.clearTimeout(hudTimerRef.current);
        hudTimerRef.current = null;
      }

      const pickAndFocus = () => {
        const btns = getVisibleHudButtons();
        if (!btns.length) return;
        let target: HTMLButtonElement | undefined;
        if (preferred === 'subtitle') {
          target =
            btns.find((b) => b.dataset.tvHudRole === 'subtitle') ||
            btns.find((b) => b.dataset.tvHudRole === 'speed') ||
            btns[0];
        } else {
          target = btns.find((b) => b.dataset.tvHudRole === 'play-toggle') || btns[0];
        }
        const chosen = target || btns[0];
        document.documentElement.classList.add('tv-nav-active');
        chosen.focus({ preventScroll: true });
      };

      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(pickAndFocus);
      });
    },
    [getVisibleHudButtons]
  );

  const moveHudFocus = useCallback(
    (dir: 'left' | 'right' | 'up' | 'down') => {
      if (!hudFocusActiveRef.current) return;
      const btns = getVisibleHudButtons();
      if (!btns.length) return;
      const active = document.activeElement as HTMLButtonElement | null;
      const idx = active ? btns.indexOf(active) : -1;

      if (dir === 'left' || dir === 'right') {
        const nextIdx =
          idx < 0
            ? dir === 'right'
              ? 0
              : btns.length - 1
            : dir === 'right'
              ? Math.min(btns.length - 1, idx + 1)
              : Math.max(0, idx - 1);
        document.documentElement.classList.add('tv-nav-active');
        btns[nextIdx].focus({ preventScroll: true });
        return;
      }

      if (idx < 0) {
        document.documentElement.classList.add('tv-nav-active');
        btns[0].focus({ preventScroll: true });
        return;
      }

      // 若窄屏下底栏发生换行，↑/↓ 可在两行按钮间就近跳转；已在首行按 ↑ 则退出按钮焦点回到视频播放控制
      const curRect = btns[idx].getBoundingClientRect();
      const curCx = curRect.left + curRect.width / 2;
      const candidates = btns.filter((b) => {
        const r = b.getBoundingClientRect();
        return dir === 'down' ? r.top > curRect.top + 12 : r.bottom < curRect.bottom - 12;
      });
      if (candidates.length > 0) {
        let best = candidates[0];
        let bestDist = Infinity;
        for (const c of candidates) {
          const r = c.getBoundingClientRect();
          const dist = Math.abs(r.left + r.width / 2 - curCx);
          if (dist < bestDist) {
            bestDist = dist;
            best = c;
          }
        }
        document.documentElement.classList.add('tv-nav-active');
        best.focus({ preventScroll: true });
      } else if (dir === 'up') {
        clearHudFocus();
        bumpHud(false);
      }
    },
    [bumpHud, clearHudFocus, getVisibleHudButtons]
  );

  const flashHint = useCallback((text: string) => {
    setSeekHint(text);
    if (seekHintTimerRef.current !== null) window.clearTimeout(seekHintTimerRef.current);
    seekHintTimerRef.current = window.setTimeout(() => setSeekHint(''), 1400);
  }, []);

  const getEffectiveTime = useCallback((): number => {
    if (playbackBackendRef.current === 'android-native') {
      return nativeCurrentTimeRef.current || 0;
    }
    const v = videoRef.current;
    if (playbackBackendRef.current === 'win-transcode') {
      return transcodeBaseTimeRef.current + (v && Number.isFinite(v.currentTime) ? v.currentTime : 0);
    }
    return v && Number.isFinite(v.currentTime) ? v.currentTime : 0;
  }, []);

  const getEffectiveDuration = useCallback((): number => {
    if (playbackBackendRef.current === 'android-native') {
      return nativeDurationRef.current || duration || episode?.duration || 0;
    }
    if (playbackBackendRef.current === 'win-transcode') {
      return probedDurationRef.current || episode?.duration || duration || 0;
    }
    const v = videoRef.current;
    if (v && Number.isFinite(v.duration) && v.duration > 0) return v.duration;
    return duration || episode?.duration || 0;
  }, [duration, episode?.duration]);

  const isEffectivePaused = useCallback((): boolean => {
    if (playbackBackendRef.current === 'android-native') {
      return nativePausedRef.current;
    }
    return Boolean(videoRef.current?.paused);
  }, []);

  const doPlay = useCallback(() => {
    if (playbackBackendRef.current === 'android-native') {
      const meta = episodeMetaRef.current;
      if (meta && nativeLoadedFileIdRef.current !== meta.fileId) {
        void fetchStreamRef.current(meta.fileId, getEffectiveTime(), false, 'enhanced');
        return;
      }
      void NativePlayer.play().catch(() => {});
    } else if (videoRef.current) {
      void videoRef.current.play().catch(() => {});
    }
  }, [getEffectiveTime]);

  const doPause = useCallback(() => {
    if (playbackBackendRef.current === 'android-native') {
      void NativePlayer.pause().catch(() => {});
    } else if (videoRef.current) {
      videoRef.current.pause();
    }
  }, []);

  const doSeek = useCallback((targetSec: number) => {
    const safeTarget = Math.max(0, Number.isFinite(targetSec) ? targetSec : 0);
    if (playbackBackendRef.current === 'android-native') {
      nativeCurrentTimeRef.current = safeTarget;
      setCurrentTime(safeTarget);
      void NativePlayer.seek({ position: safeTarget }).catch(() => {});
      return;
    }
    if (playbackBackendRef.current === 'win-transcode') {
      const parsed = extractProxyBaseAndKey(rawProxyUrlRef.current);
      if (parsed) {
        transcodeBaseTimeRef.current = safeTarget;
        setCurrentTime(safeTarget);
        setLoading(true);
        const nextUrl = buildWindowsTranscodeUrl(parsed.baseUrl, parsed.key, {
          start: safeTarget,
          vmode: transcodeVmodeRef.current,
          audioTrack: transcodeAudioTrackRef.current,
          session: transcodeSessionRef.current,
          nonce: Date.now(),
        });
        setStreamUrl(nextUrl);
      }
      return;
    }
    if (videoRef.current) {
      videoRef.current.currentTime = safeTarget;
      setCurrentTime(safeTarget);
    }
  }, []);

  const doSetRate = useCallback((rate: number) => {
    if (playbackBackendRef.current === 'android-native') {
      void NativePlayer.setRate({ rate }).catch(() => {});
    } else if (videoRef.current) {
      videoRef.current.playbackRate = rate;
    }
  }, []);

  const doSetVolume = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    if (playbackBackendRef.current === 'android-native') {
      void NativePlayer.setVolume({ volume: clamped }).catch(() => {});
    } else if (videoRef.current) {
      videoRef.current.volume = clamped;
    }
  }, []);

  const persistProgress = useCallback(
    (flushCloud = false, overridePos?: number) => {
      const snap = latestPlaybackRef.current;
      const targetFileId = episode?.fileId || snap?.fileId;
      const targetRootId = curRootId || snap?.rootId;
      const targetSeasonKey = loc?.season.key || snap?.seasonKey;
      if (!targetFileId || !targetRootId || !targetSeasonKey) return;

      const isCastingNow = Boolean(castDeviceRef.current);
      const effPos = getEffectiveTime();
      const effDur = getEffectiveDuration();
      const pos =
        typeof overridePos === 'number' && Number.isFinite(overridePos)
          ? overridePos
          : isCastingNow && castPosRef.current > 0
            ? castPosRef.current
            : effPos > 0
              ? effPos
              : snap && snap.fileId === targetFileId
                ? snap.position
                : 0;
      const dur =
        isCastingNow && castDurRef.current > 0
          ? castDurRef.current
          : effDur > 0
            ? effDur
            : snap && snap.fileId === targetFileId
              ? snap.duration
              : 0;
      if (pos < 2 && !flushCloud) return;
      if (pos < 2 && dur <= 0) return;

      const finished = dur > 60 && pos / dur >= 0.95;
      recordProgress(
        {
          fileId: targetFileId,
          rootId: targetRootId,
          seasonKey: targetSeasonKey,
          position: finished ? 0 : Math.floor(pos),
          duration: Math.floor(dur || 0),
          updatedAt: Date.now(),
          finished,
        },
        flushCloud
      );
      lastSavedRef.current = Date.now();
    },
    [curRootId, episode, getEffectiveDuration, getEffectiveTime, loc, recordProgress]
  );

  const episodeMetaRef = useRef<{ fileId: string; fileName: string; size: number; duration: number; subtitleFileId?: string } | null>(null);
  episodeMetaRef.current = episode
    ? {
        fileId: episode.fileId,
        fileName: episode.fileName,
        size: episode.size || 0,
        duration: episode.duration || duration || 0,
        subtitleFileId: episode.subtitleFileId,
      }
    : null;

  // 探测当前平台的原生杜比/MKV/HEVC 解码能力（Android Media3+FFmpeg / Windows FFmpeg 代理）
  useEffect(() => {
    let alive = true;
    void getNativePlaybackCaps().then((caps) => {
      if (!alive) return;
      nativeCapsRef.current = caps;
      setNativeCaps(caps);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Android 原生播放器激活时切换根容器透明，露出下层 ExoPlayer SurfaceView
  useEffect(() => {
    const active = playbackBackend === 'android-native';
    if (active) {
      document.documentElement.classList.add('native-video-active');
      document.body.classList.add('native-video-active');
    } else {
      document.documentElement.classList.remove('native-video-active');
      document.body.classList.remove('native-video-active');
    }
    return () => {
      document.documentElement.classList.remove('native-video-active');
      document.body.classList.remove('native-video-active');
    };
  }, [playbackBackend]);

  const stopEnhancedBackends = useCallback(() => {
    if (playbackBackendRef.current === 'android-native' || nativeLoadedFileIdRef.current) {
      nativeLoadedFileIdRef.current = '';
      void NativePlayer.stop().catch(() => {});
    }
    if (isDesktop) {
      void Cloud189.stopTranscode?.({ key: transcodeSessionRef.current }).catch(() => {});
    }
    setNativeCueText('');
  }, [isDesktop]);

  persistProgressRef.current = persistProgress;
  stopEnhancedBackendsRef.current = stopEnhancedBackends;

  const activateEnhancedPlayback = useCallback(
    async (
      proxyUrl: string,
      targetFileId: string,
      fileName: string,
      resumeAt: number,
      opts?: { audioTrackIdx?: number; reasonToast?: string }
    ) => {
      const caps = nativeCapsRef.current.available ? nativeCapsRef.current : await getNativePlaybackCaps();
      nativeCapsRef.current = caps;
      setNativeCaps(caps);
      if (!caps.available) return false;

      const gen = loadGenRef.current;
      const meta = episodeMetaRef.current;
      const hasExternalSub = Boolean(meta?.fileId === targetFileId && meta.subtitleFileId);
      const allowAutoEmbeddedSub = !hasExternalSub && !isLikelyHardsubVideo(fileName);
      const safeStart = Math.max(0, Number.isFinite(resumeAt) ? resumeAt : 0);

      if (opts?.reasonToast) {
        showToast(opts.reasonToast);
      }

      if (caps.engine === 'media3-ffmpeg') {
        if (videoRef.current) {
          try {
            videoRef.current.pause();
          } catch {
            // ignore
          }
        }
        setStreamUrl('');
        playbackBackendRef.current = 'android-native';
        setPlaybackBackend('android-native');
        nativeCurrentTimeRef.current = safeStart;
        nativePausedRef.current = false;
        nativeVideoDimsRef.current = { w: 0, h: 0 };
        nativeFirstFrameRenderedRef.current = false;
        nativePlayStartMsRef.current = 0;
        nativeNoVideoWarnedRef.current = false;
        setCurrentTime(safeStart);
        setLoading(true);
        setFirstFrameReady(false);
        setError('');
        try {
          // 确保 NativePlayer 事件监听器已挂载后再调用 load()，彻底杜绝首帧/元数据事件丢包
          await nativeListenerReadyRef.current;
          if (gen !== loadGenRef.current) return true;
          await NativePlayer.load({
            url: proxyUrl,
            startPosition: safeStart,
            playbackRate: SPEEDS[speedIdx] || 1,
            volume: 1,
            muted: false,
            preferEmbeddedSubtitles: allowAutoEmbeddedSub,
          });
          if (gen !== loadGenRef.current) return true;
          nativeLoadedFileIdRef.current = targetFileId;
          if (safeStart > 5 && !castDeviceRef.current) {
            flashHint(`已续播 ${formatDuration(safeStart)}`);
          }
          return true;
        } catch (err) {
          if (gen === loadGenRef.current) {
            setError(err instanceof Error ? err.message : '原生杜比解码加载失败');
            setLoading(false);
          }
          return false;
        }
      }

      if (caps.engine === 'win-ffmpeg-proxy') {
        const parsed = extractProxyBaseAndKey(proxyUrl);
        if (!parsed) return false;

        playbackBackendRef.current = 'win-transcode';
        setPlaybackBackend('win-transcode');
        const audioIdx = opts?.audioTrackIdx ?? 0;
        transcodeAudioTrackRef.current = audioIdx;
        setSelectedAudioIdx(audioIdx);
        transcodeBaseTimeRef.current = safeStart;
        setCurrentTime(safeStart);
        setLoading(true);
        setFirstFrameReady(false);
        setError('');

        const probe = await probeWindowsStream(parsed.baseUrl, parsed.key);
        if (gen !== loadGenRef.current) return true;

        let vmode: 'auto' | 'copy' | 'h264' = 'auto';
        if (probe) {
          if (probe.duration > 0) {
            probedDurationRef.current = probe.duration;
            setDuration(probe.duration);
            saveEpisodeDuration(targetFileId, probe.duration);
          }
          const mappedAudio: UnifiedAudioTrack[] = probe.audioTracks.map((t, i) => ({
            key: `win-a-${t.index}`,
            groupIndex: 0,
            trackIndex: t.index,
            language: t.lang || '',
            label: formatTrackDisplayName(
              { label: t.title, language: t.lang, codec: t.codec, channels: t.channels },
              i,
              '音轨'
            ),
            codec: t.codec || '',
            channels: t.channels || 2,
            selected: t.index === audioIdx,
          }));
          setAudioTracks(mappedAudio);

          const mappedSubs: UnifiedSubtitleTrack[] = probe.subtitleTracks.map((t, i) => ({
            key: `win-s-${t.index}`,
            groupIndex: 0,
            trackIndex: t.index,
            language: t.lang || '',
            label: formatTrackDisplayName(
              { label: t.title, language: t.lang, codec: t.codec },
              i,
              '内封字幕'
            ),
            codec: t.codec || '',
            isText: Boolean(t.isText),
            selected: false,
          }));
          setEmbeddedSubTracks(mappedSubs);

          const is10Bit = /10/.test(probe.pixFmt || '');
          if (probe.videoCodec === 'h264' && !is10Bit) {
            vmode = 'copy';
          } else if (probe.videoCodec === 'hevc' && !is10Bit && canBrowserPlayHevc8Bit()) {
            vmode = 'copy';
          } else {
            vmode = 'h264';
          }

          if (allowAutoEmbeddedSub) {
            const firstTextSub = mappedSubs.find((s) => s.isText);
            if (firstTextSub) {
              void fetchWindowsEmbeddedSub(parsed.baseUrl, parsed.key, firstTextSub.trackIndex)
                .then((srt) => {
                  if (gen !== loadGenRef.current || !srt.trim()) return;
                  const parsedCues = parseSubtitleCues(srt);
                  if (parsedCues.length > 0) {
                    setSubCues(parsedCues);
                    setSubLoadedFileId(`embedded:${targetFileId}:${firstTextSub.trackIndex}`);
                    setUsingEmbeddedSub(true);
                    setSelectedEmbeddedSubIdx(firstTextSub.trackIndex);
                    setSubEnabled(true);
                    flashHint('已自动加载 MKV 内封字幕');
                  }
                })
                .catch(() => {});
            }
          }
        }
        transcodeVmodeRef.current = vmode;
        const transcodeUrl = buildWindowsTranscodeUrl(parsed.baseUrl, parsed.key, {
          start: safeStart,
          vmode,
          audioTrack: audioIdx,
          session: transcodeSessionRef.current,
          nonce: Date.now(),
        });
        setStreamUrl(transcodeUrl);
        if (safeStart > 5 && !castDeviceRef.current) {
          flashHint(`杜比增强解码 · 续播 ${formatDuration(safeStart)}`);
        }
        return true;
      }

      return false;
    },
    [flashHint, showToast, speedIdx]
  );

  const fetchStream = useCallback(
    async (
      targetFileId: string,
      resumeAt: number,
      forceRefresh = false,
      overrideBackend?: 'auto' | 'enhanced' | 'html5'
    ) => {
      const gen = ++loadGenRef.current;
      stopEnhancedBackends();
      setLoading(true);
      setFirstFrameReady(false);
      setBufferedEnd(0);
      setError('');
      setAudioTracks([]);
      setSelectedAudioIdx(0);
      setEmbeddedSubTracks([]);
      setSelectedEmbeddedSubIdx(-1);
      setUsingEmbeddedSub(false);
      setNativeCueText('');
      probedDurationRef.current = 0;
      transcodeBaseTimeRef.current = 0;
      transcodeAudioTrackRef.current = 0;
      html5PlaySinceMsRef.current = 0;
      enhancedFallbackEpisodeRef.current = '';
      resumePosRef.current = resumeAt;

      try {
        const meta = episodeMetaRef.current;
        const epFileName = meta && meta.fileId === targetFileId ? meta.fileName : '';
        const resumeRatio =
          meta && meta.fileId === targetFileId ? estimateResumeRatio(resumeAt, meta.duration) : 0;
        const resumeOffsetBytes =
          meta && meta.fileId === targetFileId
            ? estimateResumeByteOffset(meta.size, resumeAt, meta.duration)
            : 0;
        const res = await getPlayableUrl(targetFileId, forceRefresh, {
          fileName: epFileName,
          ...(resumeRatio > 0.002 || resumeOffsetBytes > 1024 * 1024
            ? { resumeOffsetBytes, resumeRatio }
            : {}),
        });
        if (gen !== loadGenRef.current) return;

        rawProxyUrlRef.current = res.url;
        const caps = nativeCapsRef.current.available ? nativeCapsRef.current : await getNativePlaybackCaps();
        if (gen !== loadGenRef.current) return;
        nativeCapsRef.current = caps;
        setNativeCaps(caps);

        const wantEnhanced =
          overrideBackend === 'html5'
            ? false
            : caps.available &&
              (overrideBackend === 'enhanced' ||
                (overrideBackend !== 'auto' && decodeMode === 'enhanced') ||
                shouldAutoUseEnhancedDecode(epFileName));

        if (wantEnhanced) {
          enhancedFallbackEpisodeRef.current = targetFileId;
          const ok = await activateEnhancedPlayback(res.url, targetFileId, epFileName, resumeAt);
          if (ok) return;
        }

        if (overrideBackend === 'html5') {
          enhancedFallbackEpisodeRef.current = targetFileId;
        }
        playbackBackendRef.current = 'html5';
        setPlaybackBackend('html5');
        setStreamUrl(res.url);
      } catch (err) {
        if (gen !== loadGenRef.current) return;
        setError(err instanceof Error ? err.message : '获取播放地址失败');
        setLoading(false);
      }
    },
    [activateEnhancedPlayback, decodeMode, stopEnhancedBackends]
  );

  fetchStreamRef.current = fetchStream;

  // Android NativePlayer 事件处理函数：每次渲染同步更新 ref，避免拆装原生监听器导致事件丢失
  nativeEventHandlerRef.current = (ev: NativePlayerEventPayload) => {
    if (playbackBackendRef.current !== 'android-native') return;
    const meta = episodeMetaRef.current;

    if (ev.type === 'loadedmetadata') {
      const dur = Number(ev.duration) || 0;
      if (dur > 0) {
        nativeDurationRef.current = dur;
        setDuration(dur);
        if (meta?.fileId) saveEpisodeDuration(meta.fileId, dur);
      }
      if (ev.videoWidth && ev.videoHeight) {
        nativeVideoDimsRef.current = { w: ev.videoWidth, h: ev.videoHeight };
      }
      if (Array.isArray(ev.audioTracks)) {
        const mapped: UnifiedAudioTrack[] = ev.audioTracks.map((t, i) => ({
          key: `and-a-${t.groupIndex}-${t.trackIndex}`,
          groupIndex: t.groupIndex,
          trackIndex: t.trackIndex,
          language: t.language || '',
          label: formatTrackDisplayName(t, i, '音轨'),
          codec: t.codec || '',
          channels: t.channels || 2,
          selected: Boolean(t.selected),
        }));
        setAudioTracks(mapped);
        const selIdx = mapped.findIndex((x) => x.selected);
        if (selIdx >= 0) setSelectedAudioIdx(selIdx);
      }
      if (Array.isArray(ev.subtitleTracks)) {
        const mappedSubs: UnifiedSubtitleTrack[] = ev.subtitleTracks.map((t, i) => ({
          key: `and-s-${t.groupIndex}-${t.trackIndex}`,
          groupIndex: t.groupIndex,
          trackIndex: t.trackIndex,
          language: t.language || '',
          label: formatTrackDisplayName(t, i, '内封字幕'),
          codec: t.codec || '',
          isText: t.isText !== false,
          selected: Boolean(t.selected),
        }));
        setEmbeddedSubTracks(mappedSubs);
        const selSub = mappedSubs.findIndex((x) => x.selected);
        if (selSub >= 0 && !meta?.subtitleFileId) {
          setSelectedEmbeddedSubIdx(selSub);
          setUsingEmbeddedSub(true);
          setSubEnabled(true);
        }
      }
    } else if (ev.type === 'tracks') {
      if (Array.isArray(ev.audioTracks)) {
        const mapped: UnifiedAudioTrack[] = ev.audioTracks.map((t, i) => ({
          key: `and-a-${t.groupIndex}-${t.trackIndex}`,
          groupIndex: t.groupIndex,
          trackIndex: t.trackIndex,
          language: t.language || '',
          label: formatTrackDisplayName(t, i, '音轨'),
          codec: t.codec || '',
          channels: t.channels || 2,
          selected: Boolean(t.selected),
        }));
        setAudioTracks(mapped);
        const selIdx = mapped.findIndex((x) => x.selected);
        if (selIdx >= 0) setSelectedAudioIdx(selIdx);
      }
      if (Array.isArray(ev.subtitleTracks)) {
        const mappedSubs: UnifiedSubtitleTrack[] = ev.subtitleTracks.map((t, i) => ({
          key: `and-s-${t.groupIndex}-${t.trackIndex}`,
          groupIndex: t.groupIndex,
          trackIndex: t.trackIndex,
          language: t.language || '',
          label: formatTrackDisplayName(t, i, '内封字幕'),
          codec: t.codec || '',
          isText: t.isText !== false,
          selected: Boolean(t.selected),
        }));
        setEmbeddedSubTracks(mappedSubs);
        const selSub = mappedSubs.findIndex((x) => x.selected);
        if (selSub >= 0 && !meta?.subtitleFileId) {
          setSelectedEmbeddedSubIdx(selSub);
          setUsingEmbeddedSub(true);
          setSubEnabled(true);
        }
      }
    } else if (ev.type === 'videosize') {
      if (ev.videoWidth && ev.videoHeight) {
        nativeVideoDimsRef.current = { w: ev.videoWidth, h: ev.videoHeight };
      }
    } else if (ev.type === 'renderedFirstFrame') {
      nativeFirstFrameRenderedRef.current = true;
      if (ev.videoWidth && ev.videoHeight) {
        nativeVideoDimsRef.current = { w: ev.videoWidth, h: ev.videoHeight };
      }
      setFirstFrameReady(true);
      setLoading(false);
    } else if (ev.type === 'timeupdate') {
      const cur = Number(ev.currentTime) || 0;
      const dur = Number(ev.duration) || nativeDurationRef.current || 0;
      nativeCurrentTimeRef.current = cur;
      if (!nativePausedRef.current) {
        if (nativePlayStartMsRef.current === 0) nativePlayStartMsRef.current = Date.now();
        if (
          !nativeNoVideoWarnedRef.current &&
          !nativeFirstFrameRenderedRef.current &&
          nativeVideoDimsRef.current.w === 0 &&
          Date.now() - nativePlayStartMsRef.current >= 4500
        ) {
          nativeNoVideoWarnedRef.current = true;
          showToast('视频画面未输出（当前设备解码器可能暂不支持此超高分辨率/10-bit 轨道）');
        }
      }
      if (dur > 0) {
        nativeDurationRef.current = dur;
        setDuration(dur);
      }
      if (typeof ev.bufferedEnd === 'number' && ev.bufferedEnd > 0) {
        setBufferedEnd(ev.bufferedEnd);
      }
      if (cur > 0 && meta?.fileId && loc) {
        latestPlaybackRef.current = {
          fileId: meta.fileId,
          rootId: curRootId,
          seasonKey: loc.season.key,
          position: cur,
          duration: dur,
        };
      }
      if (scrubTimeRef.current === null) {
        setCurrentTime(cur);
      }
      if (Date.now() - lastSavedRef.current >= 10_000) {
        persistProgressRef.current(false, cur);
      }
    } else if (ev.type === 'playing') {
      nativePausedRef.current = false;
      setPlaying(true);
      setFirstFrameReady(true);
      setLoading(false);
      retryCountRef.current = 0;
    } else if (ev.type === 'pause') {
      nativePausedRef.current = true;
      setPlaying(false);
    } else if (ev.type === 'waiting') {
      setLoading(true);
    } else if (ev.type === 'canplay') {
      setFirstFrameReady(true);
      setLoading(false);
    } else if (ev.type === 'cue') {
      setNativeCueText(typeof ev.text === 'string' ? ev.text : '');
    } else if (ev.type === 'ended') {
      nativePausedRef.current = true;
      setPlaying(false);
      handlePlaybackEndedRef.current();
    } else if (ev.type === 'error') {
      if (retryCountRef.current < 1 && meta?.fileId) {
        retryCountRef.current += 1;
        flashHint('原生播放器连接波动，正在刷新流重试…');
        void fetchStreamRef.current(meta.fileId, nativeCurrentTimeRef.current || resumePosRef.current || 0, true);
      } else {
        setLoading(false);
        setError(`原生杜比播放异常：${ev.message || ev.code || '无法解码当前流'}`);
      }
    }
  };

  // 仅在 PlayerPage 挂载时一次性注册 NativePlayer 事件监听（卸载时移除），杜绝因 duration/decodeMode 变化反复拆装丢事件
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('NativePlayer')) return;
    let disposed = false;
    let listenerHandle: { remove: () => Promise<void> } | null = null;

    const regPromise = NativePlayer.addListener('nativePlayerEvent', (ev: NativePlayerEventPayload) => {
      if (!disposed) nativeEventHandlerRef.current(ev);
    })
      .then((h) => {
        if (disposed) {
          void h.remove();
        } else {
          listenerHandle = h;
        }
      })
      .catch(() => {});

    nativeListenerReadyRef.current = regPromise;

    return () => {
      disposed = true;
      if (listenerHandle) void listenerHandle.remove();
    };
  }, []);

  // 当前集首帧稳态播放 6 秒后，后台低优先级将下一集开头 15～20 秒（8 MB）落盘缓存，实现切集秒播且不抢当前带宽
  const nextEpisodeFileId = nextTarget?.episode.fileId || '';
  const nextEpisodeFileName = nextTarget?.episode.fileName || '';
  useEffect(() => {
    if (!firstFrameReady || !nextEpisodeFileId) return;
    const t = window.setTimeout(() => {
      void prefetchEpisodeStream(nextEpisodeFileId, {
        fileName: nextEpisodeFileName,
        warmupHeadChunks: 16,
        backgroundPriority: true,
        skipIfDiskCached: true,
      });
    }, 6000);
    return () => window.clearTimeout(t);
  }, [firstFrameReady, nextEpisodeFileId, nextEpisodeFileName]);

  const updateBufferedEnd = useCallback((v: HTMLVideoElement) => {
    try {
      const b = v.buffered;
      if (!b || b.length === 0) return;
      const cur = v.currentTime || 0;
      let best = 0;
      for (let i = 0; i < b.length; i++) {
        const s = b.start(i);
        const e = b.end(i);
        if (cur >= s - 1 && cur <= e + 1) {
          best = Math.max(best, e);
        }
      }
      if (best === 0 && b.length > 0) {
        best = b.end(b.length - 1);
      }
      setBufferedEnd(best);
    } catch {
      // ignore
    }
  }, []);

  const clearPendingSeek = useCallback(() => {
    if (pendingSeekTimerRef.current !== null) {
      window.clearTimeout(pendingSeekTimerRef.current);
      pendingSeekTimerRef.current = null;
    }
    pendingSeekTargetRef.current = null;
    pendingSeekDeltaRef.current = 0;
  }, []);

  const commitScrub = useCallback(() => {
    clearPendingSeek();
    const t = scrubTimeRef.current;
    if (t === null) return;
    scrubTimeRef.current = null;
    setScrubTime(null);
    setCurrentTime(t);
    if (Number.isFinite(t)) {
      doSeek(t);
      if (isEffectivePaused()) {
        doPlay();
      }
      persistProgress(true, t);
    }
    bumpHud();
  }, [bumpHud, clearPendingSeek, doPlay, doSeek, isEffectivePaused, persistProgress]);

  const scanCastDevices = useCallback(async () => {
    setCastScanning(true);
    setCastError('');
    try {
      const res = await Cloud189.dlnaDiscover?.({ timeoutMs: 2400 });
      const list = Array.isArray(res?.devices) ? res.devices : [];
      setCastDevices(list);
      if (res?.lanIp) setCastLanIp(res.lanIp);
    } catch (err) {
      setCastError(err instanceof Error ? err.message : '搜索局域网投屏设备失败');
    } finally {
      setCastScanning(false);
    }
  }, []);

  const openCastModal = useCallback(() => {
    setDrawerOpen(false);
    setCastModalOpen(true);
    void scanCastDevices();
  }, [scanCastDevices]);

  const startCastToDevice = useCallback(
    async (
      device: DlnaDevice,
      targetFileId: string,
      targetTitle: string,
      startPos: number,
      overrideMode?: 'proxy' | 'direct',
      opts?: { subtitleFileId?: string; fileName?: string; includeSubtitle?: boolean }
    ) => {
      const mode = overrideMode ?? castModeRef.current;
      setCastBusy(true);
      setCastError('');
      try {
        let castUrl = '';
        if (!isDesktop && mode === 'proxy') {
          let lanRes = await Cloud189.getLanStreamUrl?.({ key: targetFileId });
          if (!lanRes?.url) {
            await getPlayableUrl(targetFileId, false);
            lanRes = await Cloud189.getLanStreamUrl?.({ key: targetFileId });
          }
          if (lanRes?.url) {
            castUrl = lanRes.url;
            if (lanRes.lanIp) setCastLanIp(lanRes.lanIp);
          }
        }
        if (!castUrl) {
          castUrl = await getDirectPlayableUrl(targetFileId, false);
        }

        // 准备外挂字幕：统一标准化为 UTF-8 .srt，安卓端走本机局域网 HTTP 托管并附加 CaptionInfo.sec 响应头，
        // Windows 端退回直链 CDN，并通过 DIDL-Lite 4 种主流协议标签一并下发给电视/投影仪
        const subId = opts?.subtitleFileId ?? episode?.subtitleFileId ?? '';
        const epFileName = opts?.fileName ?? episode?.fileName ?? '';
        const wantSub =
          typeof opts?.includeSubtitle === 'boolean'
            ? opts.includeSubtitle && Boolean(subId)
            : Boolean(subId) && (subEnabled || shouldAutoEnableSubtitle(epFileName, subId));

        let subtitleUrl = '';
        if (wantSub && subId) {
          try {
            let cuesToPush = subLoadedFileId === subId && subCues.length > 0 ? subCues : [];
            if (cuesToPush.length === 0) {
              const rawTxt = await getFileText(subId);
              const parsed = parseSubtitleCues(rawTxt);
              if (parsed.length > 0) {
                cuesToPush = parsed;
                setSubCues(parsed);
                setSubLoadedFileId(subId);
              }
            }
            if (cuesToPush.length > 0) {
              const srtText = cuesToSrt(cuesToPush);
              const reg = await Cloud189.registerCastSubtitle?.({ key: targetFileId, content: srtText });
              if (reg?.url) {
                subtitleUrl = reg.url;
                if (reg.lanIp) setCastLanIp(reg.lanIp);
              }
            }
            if (!subtitleUrl) {
              subtitleUrl = await getFileUrl(subId).catch(() => '');
            }
          } catch {
            // 字幕准备失败不阻断视频投屏
            subtitleUrl = '';
          }
        } else {
          void Cloud189.registerCastSubtitle?.({ key: targetFileId, content: '' }).catch(() => {});
        }

        if (!isEffectivePaused()) {
          doPause();
        }
        if (isDesktop && inPipMode) {
          void Cloud189.setMiniWindow?.({ on: false }).catch(() => {});
          setInPipMode(false);
        }

        const safeStart = Math.max(0, Math.floor(startPos));
        const res = await Cloud189.dlnaCast?.({
          deviceId: device.id,
          url: castUrl,
          title: targetTitle,
          startPosition: safeStart,
          subtitleUrl,
        });
        if (!res?.ok) {
          throw new Error('电视未接受投屏指令，请确认电视支持 DLNA 或切到另一投屏模式重试');
        }
        castEpisodeIdRef.current = targetFileId;
        setCastingDevice(device);
        setCastModalOpen(false);
        setCastState('PLAYING');
        setCastPos(safeStart);
        setCastDur(duration > 0 ? Math.floor(duration) : 0);
        setCastSubEnabled(wantSub);
        setCastSubSent(Boolean(subtitleUrl));
        setCastScrubTime(null);
        castScrubRef.current = null;
        flashHint(subtitleUrl ? `已投屏至 ${device.name}（含外挂字幕）` : `已投屏至 ${device.name}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '投屏推送失败';
        setCastError(msg);
        showToast(msg);
      } finally {
        setCastBusy(false);
      }
    },
    [duration, episode?.fileName, episode?.subtitleFileId, flashHint, inPipMode, isDesktop, showToast, subCues, subEnabled, subLoadedFileId]
  );

  const sendCastControl = useCallback(
    async (action: DlnaControlAction, value = 0) => {
      const dev = castDeviceRef.current;
      if (!dev) return;
      try {
        if (action === 'play') setCastState('PLAYING');
        else if (action === 'pause') setCastState('PAUSED_PLAYBACK');
        else if (action === 'seek') setCastPos(Math.max(0, Math.floor(value)));
        else if (action === 'volume') setCastVol(Math.max(0, Math.min(100, Math.round(value))));
        await Cloud189.dlnaControl?.({ deviceId: dev.id, action, value: Math.round(value) });
        if (action === 'pause' || action === 'seek') {
          persistProgress(true, action === 'seek' ? value : castPosRef.current);
        }
      } catch {
        showToast('发送遥控指令失败，请检查与电视的网络连接');
      }
    },
    [persistProgress, showToast]
  );

  const stopCasting = useCallback(
    async (resumeLocal = true) => {
      const dev = castDeviceRef.current;
      const handoffPos = castPosRef.current;
      if (dev) {
        persistProgress(true, handoffPos);
        void Cloud189.dlnaControl?.({ deviceId: dev.id, action: 'stop' }).catch(() => {});
      }
      castEpisodeIdRef.current = '';
      setCastingDevice(null);
      setCastScrubTime(null);
      castScrubRef.current = null;
      if (resumeLocal) {
        const effDur = getEffectiveDuration();
        if (handoffPos > 2 && (!effDur || handoffPos < effDur - 4)) {
          doSeek(handoffPos);
          setCurrentTime(handoffPos);
        }
        doPlay();
        flashHint('已退出投屏，切回本机续播');
      }
    },
    [flashHint, persistProgress]
  );

  const commitCastScrub = useCallback(() => {
    const t = castScrubRef.current;
    if (t === null) return;
    castScrubRef.current = null;
    setCastScrubTime(null);
    void sendCastControl('seek', t);
  }, [sendCastControl]);

  // 投屏中每 2 秒轮询电视播放进度、状态与音量，并定期保存观看进度同步至云端
  useEffect(() => {
    if (!castingDevice || !episode || !loc) return;
    let alive = true;
    const poll = async () => {
      try {
        const st = await Cloud189.dlnaStatus?.({ deviceId: castingDevice.id });
        if (!alive || !st) return;
        if (st.state) setCastState(st.state);
        if (castScrubRef.current === null && typeof st.position === 'number' && st.position >= 0) {
          setCastPos(st.position);
        }
        if (typeof st.duration === 'number' && st.duration > 0) {
          setCastDur(st.duration);
          saveEpisodeDuration(episode.fileId, st.duration);
        }
        if (typeof st.volume === 'number' && st.volume >= 0) {
          setCastVol(st.volume);
        }
        if (st.position > 0) {
          latestPlaybackRef.current = {
            fileId: episode.fileId,
            rootId: curRootId,
            seasonKey: loc.season.key,
            position: st.position,
            duration: st.duration || castDurRef.current || duration || 0,
          };
          if (Date.now() - lastSavedRef.current >= 10_000) {
            persistProgress(false, st.position);
          }
        }
      } catch {
        // 单次轮询抖动忽略
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [castingDevice, curRootId, duration, episode, loc, persistProgress]);

  // 切集逻辑：正常模式加载本地流；若当前正在投屏，则自动将新选集推送到电视
  useEffect(() => {
    if (!episode) return;
    let cancelled = false;
    clearPendingSeek();
    scrubTimeRef.current = null;
    setScrubTime(null);
    retryCountRef.current = 0;
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    setSubEnabled(false);
    setSubCues([]);
    setSubLoadedFileId('');

    // 生肉/未压制视频 + 同目录存在外挂字幕 -> 自动加载并开启高清软字幕；
    // 已压制硬字幕（文件名含 中文字幕/硬字幕/熟肉 等）-> 默认关闭避免双层重影，保留手动开关。
    const subId = episode.subtitleFileId;
    if (subId && shouldAutoEnableSubtitle(episode.fileName, subId)) {
      void getFileText(subId)
        .then((txt) => {
          if (cancelled) return;
          const parsed = parseSubtitleCues(txt);
          if (parsed.length > 0) {
            setSubCues(parsed);
            setSubLoadedFileId(subId);
            setSubEnabled(true);
            flashHint('生肉视频 · 已自动加载外挂字幕');
            if (show && loc) {
              void recordEpisodeSubtitlesToIndex({
                fileId: episode.fileId,
                rootId: curRootId,
                seasonKey: loc.season.key,
                subtitleFileId: subId,
                showTitle: showDisplayTitle || show.root.name,
                seasonLabel: loc.season.label,
                episodeTitle: episode.title,
                date: episode.date,
                cues: parsed,
              });
            }
          }
        })
        .catch(() => {
          // 静默兜底，用户仍可手动点击字幕按钮重试
        });
    }

    const saved = progressMap[episode.fileId];
    let startPos = saved && !saved.finished && saved.position >= 5 ? saved.position : 0;
    if (
      !initialStartAtConsumedRef.current &&
      episode.fileId === fileId &&
      typeof startAt === 'number' &&
      startAt >= 0
    ) {
      initialStartAtConsumedRef.current = true;
      startPos = Math.floor(startAt);
    }
    setEndedOverlayOpen(false);
    void fetchStream(episode.fileId, startPos);

    if (castDeviceRef.current && castEpisodeIdRef.current !== episode.fileId && show) {
      const title = `${showDisplayTitle || show.root.name} · ${episode.title}`;
      void startCastToDevice(castDeviceRef.current, episode.fileId, title, startPos, undefined, {
        subtitleFileId: episode.subtitleFileId,
        fileName: episode.fileName,
        includeSubtitle: Boolean(episode.subtitleFileId) && shouldAutoEnableSubtitle(episode.fileName, episode.subtitleFileId),
      });
    }

    bumpHud();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episode?.fileId]);

  // 严格仅在 PlayerPage 真正卸载时清理定时器、保存最终进度并停止原生/转码后端（绝不随 duration 变化误触发 stop()！）
  useEffect(() => {
    const flushOnHide = () => {
      if (document.visibilityState === 'hidden') {
        persistProgressRef.current(true);
      }
    };
    const flushOnPageHide = () => persistProgressRef.current(true);
    document.addEventListener('visibilitychange', flushOnHide);
    window.addEventListener('pagehide', flushOnPageHide);
    return () => {
      document.removeEventListener('visibilitychange', flushOnHide);
      window.removeEventListener('pagehide', flushOnPageHide);
      if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current);
      if (tapTimerRef.current !== null) window.clearTimeout(tapTimerRef.current);
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      clearPendingSeek();
      persistProgressRef.current(true);
      stopEnhancedBackendsRef.current();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const togglePlay = useCallback(() => {
    if (isEffectivePaused()) {
      doPlay();
      flashHint('继续播放');
      if (isTv && hudFocusActiveRef.current) {
        clearHudFocus();
      }
      bumpHud(false);
    } else {
      doPause();
      persistProgress(true);
      flashHint('已暂停');
      bumpHud(isTv);
    }
  }, [bumpHud, clearHudFocus, doPause, doPlay, flashHint, isEffectivePaused, isTv, persistProgress]);

  const seekBy = useCallback(
    (delta: number) => {
      const effDur = getEffectiveDuration();
      if (!Number.isFinite(effDur) || effDur <= 0) return;
      const base = pendingSeekTargetRef.current ?? getEffectiveTime();
      const next = Math.max(0, Math.min(effDur - 1, base + delta));
      pendingSeekTargetRef.current = next;
      pendingSeekDeltaRef.current += delta;
      scrubTimeRef.current = next;
      setScrubTime(next);
      setCurrentTime(next);
      const totalDelta = pendingSeekDeltaRef.current;
      flashHint(`${totalDelta > 0 ? '+' : ''}${totalDelta}秒 · ${formatDuration(next)}`);
      bumpHud();

      if (pendingSeekTimerRef.current !== null) {
        window.clearTimeout(pendingSeekTimerRef.current);
      }
      // 320ms 防抖合并：遥控器/键盘连按多次 ±15s 只向本地代理与天翼 CDN 发 1 次 Range Seek 请求
      pendingSeekTimerRef.current = window.setTimeout(() => {
        pendingSeekTimerRef.current = null;
        const target = pendingSeekTargetRef.current;
        pendingSeekTargetRef.current = null;
        pendingSeekDeltaRef.current = 0;
        scrubTimeRef.current = null;
        setScrubTime(null);
        if (target !== null && Number.isFinite(target)) {
          doSeek(target);
          persistProgress(false, target);
        }
      }, 320);
    },
    [bumpHud, doSeek, flashHint, getEffectiveDuration, getEffectiveTime, persistProgress]
  );

  const toggleDecodeMode = useCallback(() => {
    if (!nativeCapsRef.current.available || !episode) return;
    const currentlyEnhanced = playbackBackendRef.current !== 'html5';
    const nextMode: DecodeMode = currentlyEnhanced ? 'auto' : 'enhanced';
    const overrideBackend: 'html5' | 'enhanced' = currentlyEnhanced ? 'html5' : 'enhanced';
    updatePrefs({ decodeMode: nextMode });
    const curPos = getEffectiveTime();
    flashHint(currentlyEnhanced ? '已切至标准解码模式' : '已切至杜比/增强解码');
    void fetchStream(episode.fileId, curPos, false, overrideBackend);
    bumpHud();
  }, [bumpHud, episode, fetchStream, flashHint, getEffectiveTime, updatePrefs]);

  const cycleAudioTrack = useCallback(() => {
    if (audioTracks.length < 2) return;
    const nextIdx = (selectedAudioIdx + 1) % audioTracks.length;
    const chosen = audioTracks[nextIdx];
    if (!chosen) return;

    setSelectedAudioIdx(nextIdx);
    setAudioTracks((prev) => prev.map((t, i) => ({ ...t, selected: i === nextIdx })));

    if (playbackBackendRef.current === 'android-native') {
      void NativePlayer.selectAudioTrack({
        groupIndex: chosen.groupIndex,
        trackIndex: chosen.trackIndex,
      }).catch(() => {});
      flashHint(`音轨：${chosen.label}`);
      bumpHud();
      return;
    }

    if (playbackBackendRef.current === 'win-transcode') {
      const parsed = extractProxyBaseAndKey(rawProxyUrlRef.current);
      if (parsed) {
        const curPos = getEffectiveTime();
        transcodeAudioTrackRef.current = chosen.trackIndex;
        transcodeBaseTimeRef.current = curPos;
        setLoading(true);
        const nextUrl = buildWindowsTranscodeUrl(parsed.baseUrl, parsed.key, {
          start: curPos,
          vmode: transcodeVmodeRef.current,
          audioTrack: chosen.trackIndex,
          session: transcodeSessionRef.current,
          nonce: Date.now(),
        });
        setStreamUrl(nextUrl);
      }
      flashHint(`音轨：${chosen.label}`);
      bumpHud();
    }
  }, [audioTracks, bumpHud, flashHint, getEffectiveTime, selectedAudioIdx]);

  const toggleSubtitle = useCallback(async () => {
    const subId = episode?.subtitleFileId;
    const hasEmbedded = embeddedSubTracks.some((s) => s.isText);

    if (!subId && !hasEmbedded && subCues.length === 0) {
      showToast('本集目录未找到外挂或内封字幕（视频可能已内嵌硬字幕）');
      return;
    }

    if (subEnabled) {
      setSubEnabled(false);
      if (usingEmbeddedSub && playbackBackendRef.current === 'android-native') {
        void NativePlayer.selectSubtitleTrack({ groupIndex: -1, trackIndex: -1 }).catch(() => {});
        setNativeCueText('');
      }
      flashHint(usingEmbeddedSub ? '内封字幕：关' : '外挂字幕：关');
      bumpHud();
      return;
    }

    if (subId) {
      if (subLoadedFileId !== subId || subCues.length === 0) {
        try {
          const txt = await getFileText(subId);
          const parsed = parseSubtitleCues(txt);
          if (parsed.length === 0) {
            showToast('外挂字幕文件为空或格式无法识别');
            return;
          }
          setSubCues(parsed);
          setSubLoadedFileId(subId);
        } catch {
          showToast('加载外挂字幕失败');
          return;
        }
      }
      if (playbackBackendRef.current === 'android-native') {
        void NativePlayer.selectSubtitleTrack({ groupIndex: -1, trackIndex: -1 }).catch(() => {});
        setNativeCueText('');
      }
      setUsingEmbeddedSub(false);
      setSubEnabled(true);
      flashHint(`外挂字幕：开（字号${SUBTITLE_SIZE_LABELS[subtitleSize]}）`);
      bumpHud();
      return;
    }

    // 无外挂 .srt 时切换内封软字幕（MKV / MP4 轨道）
    const textTracks = embeddedSubTracks.filter((s) => s.isText);
    const chosen = textTracks[selectedEmbeddedSubIdx >= 0 ? Math.min(selectedEmbeddedSubIdx, textTracks.length - 1) : 0] || textTracks[0];
    if (!chosen) {
      if (subCues.length > 0) {
        setUsingEmbeddedSub(true);
        setSubEnabled(true);
        flashHint(`内封字幕：开（字号${SUBTITLE_SIZE_LABELS[subtitleSize]}）`);
        bumpHud();
      } else {
        showToast('本集内封字幕为图形格式，暂不支持软渲染');
      }
      return;
    }

    if (playbackBackendRef.current === 'android-native') {
      void NativePlayer.selectSubtitleTrack({
        groupIndex: chosen.groupIndex,
        trackIndex: chosen.trackIndex,
      }).catch(() => {});
      setSelectedEmbeddedSubIdx(chosen.trackIndex);
      setUsingEmbeddedSub(true);
      setSubEnabled(true);
      flashHint(`内封字幕：${chosen.label}`);
      bumpHud();
      return;
    }

    if (playbackBackendRef.current === 'win-transcode' && episode) {
      const cacheTag = `embedded:${episode.fileId}:${chosen.trackIndex}`;
      if (subLoadedFileId !== cacheTag || subCues.length === 0) {
        const parsedProxy = extractProxyBaseAndKey(rawProxyUrlRef.current);
        if (!parsedProxy) return;
        flashHint('正在提取内封字幕…');
        const srt = await fetchWindowsEmbeddedSub(parsedProxy.baseUrl, parsedProxy.key, chosen.trackIndex);
        const cues = parseSubtitleCues(srt);
        if (cues.length === 0) {
          showToast('提取内封字幕失败或轨道为空');
          return;
        }
        setSubCues(cues);
        setSubLoadedFileId(cacheTag);
      }
      setSelectedEmbeddedSubIdx(chosen.trackIndex);
      setUsingEmbeddedSub(true);
      setSubEnabled(true);
      flashHint(`内封字幕：${chosen.label}`);
      bumpHud();
    }
  }, [
    bumpHud,
    embeddedSubTracks,
    episode,
    flashHint,
    selectedEmbeddedSubIdx,
    showToast,
    subCues.length,
    subEnabled,
    subLoadedFileId,
    subtitleSize,
    usingEmbeddedSub,
  ]);

  const setSubtitleSize = useCallback(
    (next: SubtitleSize) => {
      updatePrefs({ subtitleSize: next });
      flashHint(`字幕字号：${SUBTITLE_SIZE_LABELS[next]}`);
      bumpHud(isTv);
    },
    [bumpHud, flashHint, isTv, updatePrefs]
  );

  const cycleSubtitleSize = useCallback(() => {
    const order: SubtitleSize[] = ['small', 'medium', 'large'];
    const next = order[(order.indexOf(subtitleSize) + 1) % order.length];
    setSubtitleSize(next);
  }, [setSubtitleSize, subtitleSize]);

  const activeSubtitleText = useMemo(() => {
    if (!subEnabled) return '';
    if (subCues.length > 0) {
      return findActiveSubtitleText(subCues, scrubTime !== null ? scrubTime : currentTime);
    }
    if (usingEmbeddedSub && playbackBackend === 'android-native') {
      return nativeCueText;
    }
    return '';
  }, [currentTime, nativeCueText, playbackBackend, scrubTime, subCues, subEnabled, usingEmbeddedSub]);

  const castActiveSubtitleText = useMemo(() => {
    if (!castingDevice || !castSubEnabled || subCues.length === 0) return '';
    return findActiveSubtitleText(subCues, castScrubTime !== null ? castScrubTime : castPos);
  }, [castPos, castScrubTime, castSubEnabled, castingDevice, subCues]);

  // 纯 JS 计算绝对像素字号（彻底告别 CSS clamp()/min()，100% 兼容老旧投影仪 WebView < Chrome 79）
  const subtitleFontPx = useMemo(() => {
    const vw = Math.max(200, viewport.w || 1280);
    const vh = Math.max(120, viewport.h || 720);
    if (inPipMode) {
      if (subtitleSize === 'small') return Math.round(Math.max(10, Math.min(22, Math.min(vh * 0.054, vw * 0.044))));
      if (subtitleSize === 'large') return Math.round(Math.max(15, Math.min(32, Math.min(vh * 0.08, vw * 0.064))));
      return Math.round(Math.max(12, Math.min(26, Math.min(vh * 0.065, vw * 0.052))));
    }
    if (subtitleSize === 'small') return Math.round(Math.max(14, Math.min(34, Math.min(vh * 0.036, vw * 0.04))));
    if (subtitleSize === 'large') return Math.round(Math.max(24, Math.min(68, Math.min(vh * 0.068, vw * 0.074))));
    return Math.round(Math.max(18, Math.min(48, Math.min(vh * 0.05, vw * 0.054))));
  }, [subtitleSize, inPipMode, viewport.h, viewport.w]);

  const subtitleFontSize = `${subtitleFontPx}px`;
  const subtitleStrokeWidth = `${Math.max(2.5, Math.round(subtitleFontPx * 0.24 * 10) / 10)}px`;

  // 同步 Android 返回桌面自动进入画中画（PiP）状态：播放中自动开启，暂停/投屏/异常时关闭自动切小窗
  useEffect(() => {
    if (isTv || isDesktop || !isNativeCloud()) return;
    const v = videoRef.current;
    const w =
      playbackBackend === 'android-native'
        ? nativeVideoDimsRef.current.w || 16
        : v?.videoWidth || 16;
    const h =
      playbackBackend === 'android-native'
        ? nativeVideoDimsRef.current.h || 9
        : v?.videoHeight || 9;
    const activeLocalPlay = playing && !error && !castingDevice;
    void Cloud189.setPipState?.({
      enabled: activeLocalPlay,
      playing: activeLocalPlay,
      width: w,
      height: h,
    }).catch(() => {});
  }, [isTv, isDesktop, playing, error, firstFrameReady, castingDevice, playbackBackend]);

  // 监听原生 Android 画中画与 Windows 桌面小窗状态切换事件，以及 Android PiP 悬浮暂停/播放控制
  useEffect(() => {
    const onPipChange = (rawEvent: Event) => {
      const ev = rawEvent as CustomEvent<{ active?: boolean; closed?: boolean; mode?: string }> & {
        active?: boolean;
        closed?: boolean;
      };
      const detail = ev.detail && typeof ev.detail === 'object' ? ev.detail : ev;
      const active = Boolean(detail?.active);
      const closed = Boolean(detail?.closed);
      setInPipMode(active);
      if (active) {
        setDrawerOpen(false);
        setHudVisible(false);
        setDesktopFullscreen(false);
      } else if (closed) {
        if (!isEffectivePaused()) doPause();
        persistProgress(true);
      } else if (!isDesktop && !isTv && isNativeCloud()) {
        void Cloud189.setImmersive({ on: true }).catch(() => {});
      }
    };

    const onPipTogglePlay = () => {
      if (isEffectivePaused()) {
        doPlay();
      } else {
        doPause();
        persistProgress(true);
      }
    };

    window.addEventListener('jyc-pip-change', onPipChange);
    window.addEventListener('jyc-pip-toggle-play', onPipTogglePlay);
    return () => {
      window.removeEventListener('jyc-pip-change', onPipChange);
      window.removeEventListener('jyc-pip-toggle-play', onPipTogglePlay);
    };
  }, [doPause, doPlay, isDesktop, isEffectivePaused, isTv, persistProgress]);

  const togglePipMode = useCallback(async () => {
    const v = videoRef.current;
    const w =
      playbackBackendRef.current === 'android-native'
        ? nativeVideoDimsRef.current.w || 16
        : v?.videoWidth || 16;
    const h =
      playbackBackendRef.current === 'android-native'
        ? nativeVideoDimsRef.current.h || 9
        : v?.videoHeight || 9;
    if (isDesktop) {
      const next = !inPipMode;
      setDrawerOpen(false);
      setDesktopFullscreen(false);
      try {
        const res = await Cloud189.setMiniWindow?.({ on: next, width: w, height: h });
        const active = typeof res?.active === 'boolean' ? res.active : next;
        setInPipMode(active);
        if (!active) {
          bumpHud();
          flashHint('已还原大窗');
        }
      } catch {
        showToast('切换小窗失败');
      }
      return;
    }
    if (!isTv && isNativeCloud()) {
      setDrawerOpen(false);
      setHudVisible(false);
      try {
        const res = await Cloud189.enterPip?.({ width: w, height: h });
        if (!res?.entered) {
          showToast('请先在手机系统设置中开启「四宝影院」画中画权限');
        }
      } catch {
        showToast('当前设备暂不支持系统小窗画中画');
      }
      return;
    }
    // 普通网页浏览器降级使用标准 HTML5 Picture-in-Picture
    try {
      const doc = document as Document & {
        pictureInPictureElement?: Element | null;
        exitPictureInPicture?: () => Promise<void>;
      };
      const vid = v as (HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> }) | null;
      if (doc.pictureInPictureElement && doc.exitPictureInPicture) {
        await doc.exitPictureInPicture();
      } else if (vid && typeof vid.requestPictureInPicture === 'function') {
        await vid.requestPictureInPicture();
      } else {
        showToast('当前浏览器不支持画中画小窗');
      }
    } catch {
      showToast('无法开启浏览器画中画');
    }
  }, [bumpHud, flashHint, inPipMode, isDesktop, isTv, showToast]);

  const cycleSpeed = useCallback(() => {
    const nextIdx = (speedIdx + 1) % SPEEDS.length;
    setSpeedIdx(nextIdx);
    const rate = SPEEDS[nextIdx];
    doSetRate(rate);
    flashHint(`倍速 ${rate}x`);
    bumpHud();
  }, [bumpHud, doSetRate, flashHint, speedIdx]);

  const toggleOrientation = useCallback(() => {
    if (!isNativeCloud()) return;
    if (isDesktop) {
      const next = !desktopFullscreen;
      setDesktopFullscreen(next);
      void Cloud189.setImmersive({ on: next }).catch(() => {});
      flashHint(next ? '全屏播放（Esc / F 退出）' : '退出全屏');
      bumpHud();
      return;
    }
    const next = !landscape;
    setLandscape(next);
    void Cloud189.setOrientation({ mode: next ? 'landscape' : 'portrait' }).catch(() => {});
    flashHint(next ? '横屏播放' : '竖屏播放');
    bumpHud();
  }, [bumpHud, desktopFullscreen, flashHint, isDesktop, landscape]);

  // ---------------- 触摸手势：长按 2x、左右滑进度（快进/快退）、左侧滑亮度、右侧滑音量、任意位置双击暂停/播放 ----------------

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const end2xBoost = useCallback(() => {
    setBoost2x(false);
    doSetRate(SPEEDS[speedIdx]);
  }, [doSetRate, speedIdx]);

  // 当前集高能名场面、神回评分与播放中实时飘过的私人弹幕
  const episodeMoments = useMemo(
    () => (episode ? getEpisodeMoments(familySocial, episode.fileId) : []),
    [episode, familySocial]
  );

  const episodeReviews = useMemo(
    () => (episode ? getEpisodeReviews(familySocial, episode.fileId) : []),
    [episode, familySocial]
  );

  const episodeTopRating = useMemo(
    () => episodeReviews.reduce((m, r) => Math.max(m, r.rating || 0), 0),
    [episodeReviews]
  );

  const launchDanmakuBullets = useCallback((items: EpisodeMoment[], isOwnFresh = false) => {
    if (!items.length) return;
    setFlyingDanmaku((prev) => {
      const added: FlyingDanmaku[] = items.map((m) => {
        const lane = danmakuLaneRef.current % DANMAKU_LANE_TOPS.length;
        danmakuLaneRef.current += 1;
        danmakuSeqRef.current += 1;
        const durationSec = Math.max(7.4, Math.min(11.8, 8.0 + m.text.length * 0.12));
        return {
          instanceKey: `${m.id}_${danmakuSeqRef.current}`,
          moment: m,
          lane,
          durationSec,
          isOwnFresh,
        };
      });
      return [...prev, ...added].slice(-24);
    });
  }, []);

  const switchTvChannel = useCallback(
    (nextChId: TvChannelId) => {
      const q = buildTvChannelQueue(nextChId, shows, familySocial, progressMap);
      if (!q.length) {
        showToast('该频道暂无可播节目');
        return;
      }
      persistProgress(true);
      const meta = getTvChannelMeta(nextChId);
      const first = q[0];
      setActiveTvChannelId(nextChId);
      setQueueTitle(`${meta.badge} ${meta.name}`);
      setQueueItems(q);
      setCurRootId(first.rootId);
      setCurSeasonKey(first.seasonKey);
      setCurFileId(first.fileId);
      showToast(`已切至 ${meta.badge} ${meta.shortName}`);
    },
    [familySocial, persistProgress, progressMap, showToast, shows]
  );

  const stepTvChannel = useCallback(
    (step: 1 | -1) => {
      const curIdx = activeTvChannelId
        ? TV_CHANNELS.findIndex((c) => c.id === activeTvChannelId)
        : 0;
      const nextIdx = (curIdx + step + TV_CHANNELS.length) % TV_CHANNELS.length;
      switchTvChannel(TV_CHANNELS[nextIdx].id);
    },
    [activeTvChannelId, switchTvChannel]
  );

  const jumpNextQueueEpisode = useCallback(() => {
    if (!nextTarget) return;
    persistProgress(true);
    setCurRootId(nextTarget.rootId);
    setCurSeasonKey(nextTarget.seasonKey);
    setCurFileId(nextTarget.episode.fileId);
  }, [nextTarget, persistProgress]);

  // 投影仪端每 2 秒向局域网遥控服务同步实时播放状态，并响应手机发来的遥控控制与弹幕
  useEffect(() => {
    if (!isTv || !isNativeCloud()) return;
    const syncNow = () => {
      void Cloud189.updateRemoteState?.({
        stateJson: JSON.stringify({
          route: 'player',
          playing: !isEffectivePaused(),
          title: episode?.title || '',
          showTitle: showDisplayTitle || show?.root.name || '',
          seasonLabel: loc?.season.label || '',
          position: Math.floor(getEffectiveTime() || currentTime || 0),
          duration: Math.floor(getEffectiveDuration() || duration || 0),
          speed: SPEEDS[speedIdx] || 1,
          rootId: curRootId,
          seasonKey: curSeasonKey,
          fileId: curFileId,
          tvChannelId: activeTvChannelId,
          tvChannelName: activeChannelMeta ? `${activeChannelMeta.badge} ${activeChannelMeta.name}` : queueTitle,
          updatedAt: Date.now(),
        }),
      }).catch(() => {});
    };
    syncNow();
    const t = window.setInterval(syncNow, 2000);
    return () => window.clearInterval(t);
  }, [
    activeChannelMeta,
    activeTvChannelId,
    curFileId,
    curRootId,
    curSeasonKey,
    currentTime,
    duration,
    episode?.title,
    isTv,
    loc?.season.label,
    playing,
    queueTitle,
    show?.root.name,
    showDisplayTitle,
    speedIdx,
  ]);

  useEffect(() => {
    const onPlayerRemote = (ev: Event) => {
      const cmd = (ev as CustomEvent<RemoteCommandPayload>).detail;
      if (!cmd || !cmd.action) return;
      if (cmd.action === 'toggle_play') {
        togglePlay();
      } else if (cmd.action === 'play') {
        if (isEffectivePaused()) doPlay();
      } else if (cmd.action === 'pause') {
        if (!isEffectivePaused()) {
          doPause();
          persistProgress(true);
        }
      } else if (cmd.action === 'seek' && Number.isFinite(cmd.position)) {
        const effDur = getEffectiveDuration();
        const target = Math.max(0, Math.min(effDur || cmd.position, cmd.position));
        doSeek(target);
        flashHint(`📱 手机跳转至 ${formatDuration(target)}`);
      } else if (cmd.action === 'seek_by' && Number.isFinite(cmd.delta)) {
        seekBy(cmd.delta);
      } else if (cmd.action === 'cycle_speed') {
        cycleSpeed();
      } else if (cmd.action === 'channel_step') {
        stepTvChannel(cmd.step);
      } else if (cmd.action === 'channel_next_ep') {
        jumpNextQueueEpisode();
      } else if (cmd.action === 'send_danmaku' && episode && loc) {
        const clean = (cmd.text || '').trim();
        if (!clean) return;
        const created = addEpisodeMoment({
          fileId: episode.fileId,
          rootId: curRootId,
          seasonKey: loc.season.key,
          timeSec: Math.floor(getEffectiveTime() || currentTime || 0),
          text: clean,
          tag: '手机弹幕',
        });
        if (created) {
          launchDanmakuBullets([created], true);
          flashHint(`💬 ${cmd.author || created.author}：${clean}`);
        }
      }
    };
    window.addEventListener('jyc-player-remote-cmd', onPlayerRemote);
    return () => window.removeEventListener('jyc-player-remote-cmd', onPlayerRemote);
  }, [
    addEpisodeMoment,
    curRootId,
    currentTime,
    cycleSpeed,
    episode,
    flashHint,
    jumpNextQueueEpisode,
    launchDanmakuBullets,
    loc,
    persistProgress,
    seekBy,
    stepTvChannel,
    togglePlay,
  ]);

  // 切集或关闭弹幕时重置已发射队列
  useEffect(() => {
    firedDanmakuRef.current.clear();
    lastDanmakuSecRef.current = -1;
    setFlyingDanmaku([]);
  }, [episode?.fileId, danmakuEnabled]);

  // 随视频播放时间触发从右往左滚屏弹幕（快进/快退自动重置可再次观看）
  useEffect(() => {
    if (!danmakuEnabled || inPipMode || castingDevice || scrubTime !== null || episodeMoments.length === 0) {
      return;
    }
    const prev = lastDanmakuSecRef.current;
    const jumped = prev >= 0 && (currentTime < prev - 1.2 || currentTime - prev > 3.5);
    if (jumped) {
      firedDanmakuRef.current.clear();
      setFlyingDanmaku([]);
    }
    lastDanmakuSecRef.current = currentTime;

    const windowStart =
      !jumped && prev >= 0 && currentTime >= prev ? Math.max(0, prev - 0.15) : Math.max(0, currentTime - 0.6);
    const windowEnd = currentTime + 0.35;

    const toFire: EpisodeMoment[] = [];
    for (const m of episodeMoments) {
      if (firedDanmakuRef.current.has(m.id)) continue;
      if (m.timeSec >= windowStart && m.timeSec <= windowEnd) {
        firedDanmakuRef.current.add(m.id);
        toFire.push(m);
      }
    }
    if (toFire.length > 0) {
      launchDanmakuBullets(toFire, false);
    }
  }, [castingDevice, currentTime, danmakuEnabled, episodeMoments, inPipMode, launchDanmakuBullets, scrubTime]);

  const danmakuRunning =
    playing && !momentsModalOpen && !reviewModalOpen && !sleepModalOpen && !exitConfirmOpen && !sleepTriggeredMsg;

  const openMomentsModal = useCallback(() => {
    clearHudFocus();
    const isPlayingNow = !isEffectivePaused();
    momentsWasPlayingRef.current = isPlayingNow;
    const nowPos = castDeviceRef.current ? castPosRef.current : getEffectiveTime();
    setMomentDraftTime(Math.max(0, Math.floor(nowPos)));
    setMomentDraftText('');
    if (isPlayingNow) doPause();
    setMomentsModalOpen(true);
  }, [clearHudFocus, doPause, getEffectiveTime, isEffectivePaused]);

  const closeMomentsModal = useCallback(
    (resumeIfWasPlaying = true) => {
      setMomentsModalOpen(false);
      if (resumeIfWasPlaying && momentsWasPlayingRef.current && isEffectivePaused()) {
        doPlay();
      }
      momentsWasPlayingRef.current = false;
    },
    [doPlay, isEffectivePaused]
  );

  const submitMoment = useCallback(
    (text: string, tag?: string) => {
      if (!episode || !loc) return;
      const added = addEpisodeMoment({
        fileId: episode.fileId,
        rootId: curRootId,
        seasonKey: loc.season.key,
        timeSec: momentDraftTime,
        text,
        tag,
      });
      if (added) {
        setMomentDraftText('');
        setDanmakuEnabled(true);
        firedDanmakuRef.current.add(added.id);
        launchDanmakuBullets([added], true);
        closeMomentsModal(true);
        flashHint(`💬 已发送滚动弹幕 · ${formatDuration(added.timeSec)}`);
      }
    },
    [addEpisodeMoment, closeMomentsModal, curRootId, episode, flashHint, launchDanmakuBullets, loc, momentDraftTime]
  );

  const jumpToMoment = useCallback(
    (moment: EpisodeMoment) => {
      const { timeSec, text } = moment;
      setMomentsModalOpen(false);
      momentsWasPlayingRef.current = false;
      firedDanmakuRef.current.clear();
      firedDanmakuRef.current.add(moment.id);
      lastDanmakuSecRef.current = timeSec;
      setFlyingDanmaku([]);
      if (danmakuEnabled) {
        launchDanmakuBullets([moment], false);
      }
      if (castDeviceRef.current) {
        void sendCastControl('seek', timeSec);
      } else {
        doSeek(timeSec);
        doPlay();
        persistProgress(true, timeSec);
      }
      flashHint(`▶ 空降 ${formatDuration(timeSec)} · ${text.slice(0, 12)}`);
      bumpHud();
    },
    [bumpHud, danmakuEnabled, flashHint, launchDanmakuBullets, persistProgress, sendCastControl]
  );

  // 🌙 睡眠定时倒计时器（每 1 秒刷新，到点自动暂停、保存进度并释放屏幕常亮）
  useEffect(() => {
    if (sleepMode !== 'countdown' || !sleepEndsAt) {
      setSleepRemainSec(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((sleepEndsAt - Date.now()) / 1000));
      setSleepRemainSec(rem);
      if (rem <= 0) {
        if (castDeviceRef.current) {
          void sendCastControl('pause');
        } else if (!isEffectivePaused()) {
          doPause();
        }
        persistProgress(true);
        if (isNativeCloud()) {
          void Cloud189.setKeepScreenOn({ on: false }).catch(() => {});
        }
        setSleepMode('off');
        setSleepEndsAt(null);
        setSleepTriggeredMsg('睡眠定时已到，已自动暂停并保存播放进度，晚安 🌙');
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [persistProgress, sendCastControl, sleepEndsAt, sleepMode]);

  const applySleepTimer = useCallback(
    (next: 'off' | 'episode_end' | number) => {
      setSleepModalOpen(false);
      if (next === 'off') {
        setSleepMode('off');
        setSleepEndsAt(null);
        setSleepRemainSec(0);
        flashHint('睡眠定时已关闭');
        return;
      }
      if (next === 'episode_end') {
        setSleepMode('episode_end');
        setSleepEndsAt(null);
        setSleepRemainSec(0);
        flashHint('🌙 已设：播完本集自动停止');
        return;
      }
      const endsAt = Date.now() + next * 60 * 1000;
      setSleepMode('countdown');
      setSleepEndsAt(endsAt);
      setSleepRemainSec(next * 60);
      flashHint(`🌙 已设：${next} 分钟后自动暂停`);
    },
    [flashHint]
  );

  const handleSurfacePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (
      drawerOpen ||
      castModalOpen ||
      castingDevice ||
      momentsModalOpen ||
      reviewModalOpen ||
      sleepModalOpen ||
      Boolean(sleepTriggeredMsg) ||
      endedOverlayOpen ||
      error
    ) {
      return;
    }
    if (inPipMode) {
      if (isDesktop && e.button === 0) {
        miniDragRef.current = { down: true, startX: e.clientX, startY: e.clientY, dragged: false };
      }
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    const v = videoRef.current;
    const g = gestureRef.current;
    g.active = true;
    g.mode = 'none';
    g.startX = e.clientX;
    g.startY = e.clientY;
    g.startTime = getEffectiveTime();
    g.startVolume = hasNativeVolumeRef.current && !isDesktop ? systemVolumeRef.current : (v ? v.volume : 1);
    g.startBrightness = brightnessRef.current;
    g.targetTime = g.startTime;
    g.pointerId = e.pointerId;
    g.moved = false;

    // 每次落指立即同步一次系统实时媒体音量（兼容刚刚按过手机物理音量键的情况）
    if (isNativeCloud() && !isDesktop) {
      void Cloud189.getVolume?.()
        .then((res) => {
          if (res && typeof res.level === 'number' && res.level >= 0) {
            hasNativeVolumeRef.current = true;
            const lv = Math.max(0, Math.min(1, res.level));
            systemVolumeRef.current = lv;
            if (res.max && res.max > 0) systemVolumeMaxRef.current = res.max;
            if (typeof res.index === 'number') lastVolIndexRef.current = res.index;
            if (gestureRef.current.active && gestureRef.current.mode === 'none') {
              gestureRef.current.startVolume = lv;
            }
          }
        })
        .catch(() => {});
    }

    if (locked) return;

    cancelLongPress();
    // 长按屏幕任意位置超过 0.7 秒（按住超过 1 秒持续生效）-> 2.0x 倍速播放，松手恢复
    longPressTimerRef.current = window.setTimeout(() => {
      if (!gestureRef.current.active || gestureRef.current.moved) return;
      gestureRef.current.mode = 'longpress';
      if (isEffectivePaused()) doPlay();
      doSetRate(2.0);
      setBoost2x(true);
    }, 650);
  };

  const handleSurfacePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (inPipMode) {
      if (isDesktop && miniDragRef.current.down) {
        const dx = Math.abs(e.clientX - miniDragRef.current.startX);
        const dy = Math.abs(e.clientY - miniDragRef.current.startY);
        if (dx > 5 || dy > 5) {
          miniDragRef.current.dragged = true;
          miniDragRef.current.down = false;
          void Cloud189.startWindowDrag?.().catch(() => {});
        }
      }
      return;
    }
    const g = gestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId || locked) return;

    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    if (g.mode === 'longpress') return;

    if (g.mode === 'none') {
      if (absX < 14 && absY < 14) return;
      g.moved = true;
      cancelLongPress();
      if (absX >= absY * 1.15) {
        g.mode = 'seek';
      } else {
        const vw = window.innerWidth || 800;
        g.mode = g.startX < vw / 2 ? 'brightness' : 'volume';
      }
    }

    if (g.mode === 'seek') {
      const vw = Math.max(320, window.innerWidth || 800);
      const dur = getEffectiveDuration();
      if (dur <= 0) return;
      // 滑满一整屏约对应 3 分钟（短片按总时长比例），微调丝滑不漂移
      const span = Math.min(240, Math.max(90, dur * 0.12));
      const delta = Math.round((dx / vw) * span);
      const target = Math.max(0, Math.min(dur - 1, g.startTime + delta));
      g.targetTime = target;
      setSeekPreview({ target, delta: Math.round(target - g.startTime) });
    } else if (g.mode === 'volume') {
      const vh = Math.max(240, window.innerHeight || 400);
      const nextVol = Math.max(0, Math.min(1, g.startVolume - dy / (vh * 0.65)));
      if (hasNativeVolumeRef.current && !isDesktop) {
        if (videoRef.current && videoRef.current.volume !== 1) videoRef.current.volume = 1;
        systemVolumeRef.current = nextVol;
        const maxSteps = Math.max(1, systemVolumeMaxRef.current || 15);
        const targetIdx = Math.max(0, Math.min(maxSteps, Math.round(nextVol * maxSteps)));
        const alignedPct = Math.round((targetIdx / maxSteps) * 100);
        if (targetIdx !== lastVolIndexRef.current) {
          lastVolIndexRef.current = targetIdx;
          void Cloud189.setVolume?.({ level: targetIdx / maxSteps }).catch(() => {});
        }
        setMeterHud({ kind: 'volume', pct: alignedPct });
      } else {
        doSetVolume(nextVol);
        setMeterHud({ kind: 'volume', pct: Math.round(nextVol * 100) });
      }
    } else if (g.mode === 'brightness') {
      const vh = Math.max(240, window.innerHeight || 400);
      const nextBri = Math.max(0.08, Math.min(1, g.startBrightness - dy / (vh * 0.65)));
      brightnessRef.current = nextBri;
      if (isNativeCloud()) {
        void Cloud189.setBrightness({ level: nextBri }).catch(() => {});
      }
      setMeterHud({ kind: 'brightness', pct: Math.round(nextBri * 100) });
    }
  };

  const handleSurfacePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (inPipMode) {
      if (isDesktop && miniDragRef.current.down) {
        const wasDragged = miniDragRef.current.dragged;
        miniDragRef.current.down = false;
        miniDragRef.current.dragged = false;
        if (!wasDragged) {
          const now = Date.now();
          const prev = lastTapRef.current;
          if (now - prev.time < 260 && Math.abs(e.clientX - prev.x) < 40) {
            if (tapTimerRef.current !== null) {
              window.clearTimeout(tapTimerRef.current);
              tapTimerRef.current = null;
            }
            lastTapRef.current = { time: 0, x: 0 };
            void togglePipMode();
          } else {
            lastTapRef.current = { time: now, x: e.clientX };
            tapTimerRef.current = window.setTimeout(() => {
              tapTimerRef.current = null;
              togglePlay();
            }, 220);
          }
        }
      }
      return;
    }
    const g = gestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;
    g.active = false;
    cancelLongPress();

    if (g.mode === 'longpress') {
      end2xBoost();
      g.mode = 'none';
      return;
    }

    if (g.mode === 'seek') {
      if (Number.isFinite(g.targetTime)) {
        doSeek(g.targetTime);
        persistProgress(true, g.targetTime);
      }
      setSeekPreview(null);
      g.mode = 'none';
      return;
    }

    if (g.mode === 'volume' || g.mode === 'brightness') {
      setMeterHud(null);
      g.mode = 'none';
      return;
    }

    // 单击 / 双击判定
    if (drawerOpen) {
      setDrawerOpen(false);
      return;
    }
    if (locked) {
      bumpHud();
      return;
    }

    const now = Date.now();
    const prev = lastTapRef.current;
    if (now - prev.time < 260 && Math.abs(e.clientX - prev.x) < 80) {
      if (tapTimerRef.current !== null) {
        window.clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      lastTapRef.current = { time: 0, x: 0 };
      togglePlay();
    } else {
      lastTapRef.current = { time: now, x: e.clientX };
      tapTimerRef.current = window.setTimeout(() => {
        tapTimerRef.current = null;
        setHudVisible((v) => {
          const next = !v;
          if (next) bumpHud();
          return next;
        });
      }, 240);
    }
  };

  const handleSurfacePointerCancel = () => {
    miniDragRef.current.down = false;
    miniDragRef.current.dragged = false;
    gestureRef.current.active = false;
    cancelLongPress();
    if (boost2x) end2xBoost();
    setSeekPreview(null);
    setMeterHud(null);
  };

  // 退出确认框、名场面、睡眠定时、晚安/播完弹窗弹出时，TV 端自动将光标定位到弹窗内第一个按钮
  useEffect(() => {
    if (!exitConfirmOpen) return;
    const t = window.setTimeout(() => {
      confirmExitBtnRef.current?.focus({ preventScroll: true });
    }, 40);
    return () => window.clearTimeout(t);
  }, [exitConfirmOpen]);

  useEffect(() => {
    if (!isTv) return;
    if (!momentsModalOpen && !sleepModalOpen && !sleepTriggeredMsg && !endedOverlayOpen) return;
    const t = window.setTimeout(() => {
      const modals = document.querySelectorAll<HTMLElement>('[data-tv-modal="true"]');
      const topModal = modals[modals.length - 1];
      const first = topModal?.querySelector<HTMLElement>('[data-tv-focusable="true"]');
      first?.focus({ preventScroll: true });
    }, 50);
    return () => window.clearTimeout(t);
  }, [endedOverlayOpen, isTv, momentsModalOpen, sleepModalOpen, sleepTriggeredMsg]);

  const forceExitPlayer = useCallback(() => {
    delete (window as unknown as { __jycPlayerBack?: () => boolean }).__jycPlayerBack;
    if (castDeviceRef.current) {
      void Cloud189.dlnaControl?.({ deviceId: castDeviceRef.current.id, action: 'stop' }).catch(() => {});
      castEpisodeIdRef.current = '';
      setCastingDevice(null);
    }
    if (isDesktop && inPipMode) {
      void Cloud189.setMiniWindow?.({ on: false }).catch(() => {});
      setInPipMode(false);
    }
    if (!isDesktop && !isTv && isNativeCloud()) {
      void Cloud189.setPipState?.({ enabled: false, playing: false }).catch(() => {});
    }
    persistProgress(true);
    stopEnhancedBackends();
    setExitConfirmOpen(false);
    goBack();
  }, [goBack, inPipMode, isDesktop, isTv, persistProgress, stopEnhancedBackends]);

  // 统一接管系统返回键与遥控器返回键：
  // 1. 退出确认框 / 投屏设备选择框已打开 -> 关闭弹窗继续播放
  // 2. 选集抽屉打开 -> 关闭选集并收起控制栏，回到全屏播放（不直接退出视频）
  // 3. 投影仪下控制栏显示中 -> 先收起控制栏回到纯净全屏
  // 4. 投影仪下纯净全屏再次按返回 -> 弹出「确定/取消」退出确认框（默认焦点在「确定」）
  useEffect(() => {
    const win = window as unknown as { __jycPlayerBack?: () => boolean };
    win.__jycPlayerBack = () => {
      if (exitConfirmOpen) {
        setExitConfirmOpen(false);
        return true;
      }
      if (momentsModalOpen) {
        closeMomentsModal(true);
        return true;
      }
      if (reviewModalOpen) {
        setReviewModalOpen(false);
        return true;
      }
      if (sleepModalOpen) {
        setSleepModalOpen(false);
        return true;
      }
      if (sleepTriggeredMsg) {
        setSleepTriggeredMsg('');
        return true;
      }
      if (endedOverlayOpen) {
        setEndedOverlayOpen(false);
        return true;
      }
      if (castModalOpen) {
        setCastModalOpen(false);
        return true;
      }
      if (isDesktop && inPipMode) {
        void togglePipMode();
        return true;
      }
      if (isDesktop && desktopFullscreen) {
        setDesktopFullscreen(false);
        void Cloud189.setImmersive({ on: false }).catch(() => {});
        flashHint('退出全屏');
        return true;
      }
      if (drawerOpen) {
        setDrawerOpen(false);
        clearHudFocus();
        setHudVisible(false);
        return true;
      }
      if (isTv && (hudFocusActiveRef.current || hudVisible)) {
        clearHudFocus();
        setHudVisible(false);
        return true;
      }
      if (isTv) {
        setExitConfirmOpen(true);
        return true;
      }
      if (castDeviceRef.current) {
        void Cloud189.dlnaControl?.({ deviceId: castDeviceRef.current.id, action: 'stop' }).catch(() => {});
        castEpisodeIdRef.current = '';
        setCastingDevice(null);
      }
      persistProgress(true);
      return false;
    };
    return () => {
      delete win.__jycPlayerBack;
    };
  }, [castModalOpen, clearHudFocus, closeMomentsModal, desktopFullscreen, drawerOpen, endedOverlayOpen, exitConfirmOpen, flashHint, hudVisible, inPipMode, isDesktop, isTv, momentsModalOpen, persistProgress, reviewModalOpen, sleepModalOpen, sleepTriggeredMsg, togglePipMode]);

  // ---------------- 遥控器按键接管（短按快进退 15s、长按右键 2x 倍速、OK 暂停、↑/↓ 切换顶部与底部功能按钮行） ----------------
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // 选集抽屉、投屏选择弹窗、名场面/打分/定时或退出确认框打开时，方向键与确认键交给对应弹窗处理
      if (
        drawerOpen ||
        exitConfirmOpen ||
        castModalOpen ||
        momentsModalOpen ||
        reviewModalOpen ||
        sleepModalOpen ||
        Boolean(sleepTriggeredMsg) ||
        endedOverlayOpen
      ) {
        return;
      }
      if (castDeviceRef.current) {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          const cap = castDurRef.current || duration || castPosRef.current + 3600;
          void sendCastControl('seek', Math.min(cap, castPosRef.current + 15));
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          void sendCastControl('seek', Math.max(0, castPosRef.current - 15));
        } else if (e.key === 'Enter' || e.key === ' ' || e.key === 'MediaPlayPause') {
          e.preventDefault();
          void sendCastControl(castState === 'PLAYING' ? 'pause' : 'play');
        } else if (isDesktop && e.key === 'Escape') {
          e.preventDefault();
          void stopCasting(true);
        }
        return;
      }

      // TV 模式下光标已落在下侧功能栏：←/→ 选按钮，↑ 退出菜单焦点（多行时切行），OK 触发当前高亮按钮
      if (isTv && hudFocusActiveRef.current) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          moveHudFocus('left');
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          moveHudFocus('right');
          return;
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          moveHudFocus('down');
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          moveHudFocus('up');
          return;
        }
        const isOkKey =
          e.key === 'Enter' ||
          e.key === ' ' ||
          e.key === 'Select' ||
          e.key === 'MediaPlayPause' ||
          e.keyCode === 13 ||
          e.keyCode === 23 ||
          e.keyCode === 66;
        if (isOkKey) {
          e.preventDefault();
          const active = document.activeElement as HTMLButtonElement | null;
          if (active && active.dataset.tvHudBtn === 'true') {
            active.click();
          } else {
            togglePlay();
          }
          return;
        }
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.repeat) {
          if (!keyRightHoldRef.current) {
            keyRightHoldRef.current = true;
            doSetRate(2.0);
            setBoost2x(true);
          }
        } else {
          seekBy(15);
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seekBy(-15);
      } else if (
        e.key === 'Enter' ||
        e.key === ' ' ||
        e.key === 'Select' ||
        e.key === 'MediaPlayPause' ||
        e.keyCode === 13 ||
        e.keyCode === 23 ||
        e.keyCode === 66
      ) {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (isDesktop && videoRef.current) {
          bumpHud();
          const delta = e.key === 'ArrowUp' ? 0.1 : -0.1;
          const nextVol = Math.max(0, Math.min(1, videoRef.current.volume + delta));
          videoRef.current.volume = nextVol;
          flashHint(`音量 ${Math.round(nextVol * 100)}%`);
        } else if (isTv) {
          focusHudBar(e.key === 'ArrowUp' ? 'subtitle' : 'play');
        } else {
          bumpHud();
          if (e.key === 'ArrowDown') {
            setDrawerOpen(true);
          }
        }
      } else if (isDesktop && (e.key === 'f' || e.key === 'F' || e.key === 'F11')) {
        e.preventDefault();
        toggleOrientation();
      } else if (isDesktop && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        void togglePipMode();
      } else if (isDesktop && e.key === 'Escape') {
        e.preventDefault();
        if (inPipMode) {
          void togglePipMode();
        } else if (desktopFullscreen) {
          setDesktopFullscreen(false);
          void Cloud189.setImmersive({ on: false }).catch(() => {});
          flashHint('退出全屏');
        } else {
          forceExitPlayer();
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight' && keyRightHoldRef.current) {
        keyRightHoldRef.current = false;
        end2xBoost();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [bumpHud, castModalOpen, castState, desktopFullscreen, drawerOpen, duration, end2xBoost, endedOverlayOpen, exitConfirmOpen, flashHint, focusHudBar, forceExitPlayer, inPipMode, isDesktop, isTv, momentsModalOpen, moveHudFocus, reviewModalOpen, seekBy, sendCastControl, sleepModalOpen, sleepTriggeredMsg, stopCasting, toggleOrientation, togglePipMode, togglePlay]);

  const handlePlaybackEnded = useCallback(() => {
    persistProgress(true);
    if (sleepMode === 'episode_end') {
      setSleepMode('off');
      if (isNativeCloud()) {
        void Cloud189.setKeepScreenOn({ on: false }).catch(() => {});
      }
      setSleepTriggeredMsg('本集已播完，已为你自动停止播放 · 晚安 🌙');
      return;
    }
    if ((prefs.autoNext || Boolean(activeTvChannelId)) && nextTarget) {
      showToast(
        activeChannelMeta
          ? `${activeChannelMeta.badge} 连播下一期：${nextTarget.episode.title}`
          : `即将连播下一集：${nextTarget.index + 1}、${nextTarget.episode.title}`
      );
      setCurRootId(nextTarget.rootId);
      setCurSeasonKey(nextTarget.seasonKey);
      setCurFileId(nextTarget.episode.fileId);
    } else {
      setEndedOverlayOpen(true);
      setHudVisible(true);
    }
  }, [activeChannelMeta, activeTvChannelId, nextTarget, persistProgress, prefs.autoNext, showToast, sleepMode]);

  handlePlaybackEndedRef.current = handlePlaybackEnded;

  if (!show || !loc || !episode) {
    return (
      <div className="fixed inset-0 z-50 bg-black text-white flex flex-col items-center justify-center gap-3">
        <div className="text-sm font-bold">未找到该集信息</div>
        <button
          type="button"
          onClick={forceExitPlayer}
          className="rounded-full bg-white text-[#18222F] px-5 py-2 text-xs font-extrabold cursor-pointer"
        >
          返回
        </button>
      </div>
    );
  }

  return (
    <div
      className={`player-root-container fixed inset-0 z-50 ${
        playbackBackend === 'android-native' ? 'bg-transparent' : 'bg-black'
      } select-none overflow-hidden touch-none ${
        inPipMode && isDesktop ? 'ring-1 ring-inset ring-white/25' : ''
      }`}
      onPointerDown={handleSurfacePointerDown}
      onPointerMove={handleSurfacePointerMove}
      onPointerUp={handleSurfacePointerUp}
      onPointerCancel={handleSurfacePointerCancel}
      onMouseEnter={isDesktop ? () => { if (inPipMode) setMiniHovered(true); } : undefined}
      onMouseLeave={isDesktop ? () => setMiniHovered(false) : undefined}
      onMouseMove={isDesktop ? () => { if (inPipMode) setMiniHovered(true); else bumpHud(); } : undefined}
      onContextMenu={(e) => e.preventDefault()}
    >
      <video
        ref={videoRef}
        src={playbackBackend === 'android-native' ? undefined : streamUrl || undefined}
        poster={TRANSPARENT_POSTER}
        preload="auto"
        playsInline
        autoPlay
        style={playbackBackend === 'android-native' ? { display: 'none' } : undefined}
        className={`h-full w-full bg-black object-contain ${
          playbackBackend === 'android-native' ? 'hidden' : ''
        }`}
        onLoadedMetadata={(e) => {
          if (playbackBackendRef.current === 'android-native') return;
          const v = e.currentTarget;
          const isWinTranscode = playbackBackendRef.current === 'win-transcode';
          if (isWinTranscode) {
            const effDur = probedDurationRef.current || episode.duration || (Number.isFinite(v.duration) ? v.duration : 0);
            if (effDur > 0) setDuration(effDur);
          } else {
            setDuration(v.duration || 0);
            if (Number.isFinite(v.duration) && v.duration > 0) {
              saveEpisodeDuration(episode.fileId, v.duration);
            }
          }
          v.playbackRate = SPEEDS[speedIdx];
          if (!isWinTranscode && resumePosRef.current > 0 && resumePosRef.current < (v.duration || 0) - 5) {
            v.currentTime = resumePosRef.current;
            if (!castDeviceRef.current) {
              flashHint(`已续播 ${formatDuration(resumePosRef.current)}`);
            }
          }
          updateBufferedEnd(v);
          if (castDeviceRef.current) {
            v.pause();
          } else {
            void v.play().catch(() => {});
          }
        }}
        onLoadedData={(e) => {
          if (playbackBackendRef.current === 'android-native') return;
          const v = e.currentTarget;
          if (v.readyState >= 2) {
            setFirstFrameReady(true);
            setLoading(false);
          }
          updateBufferedEnd(v);
        }}
        onCanPlay={(e) => {
          if (playbackBackendRef.current === 'android-native') return;
          const v = e.currentTarget;
          if (v.readyState >= 2) {
            setFirstFrameReady(true);
            setLoading(false);
          }
          updateBufferedEnd(v);
        }}
        onProgress={(e) => {
          if (playbackBackendRef.current === 'android-native') return;
          updateBufferedEnd(e.currentTarget);
        }}
        onPlaying={(e) => {
          if (playbackBackendRef.current === 'android-native') return;
          setPlaying(true);
          setFirstFrameReady(true);
          setLoading(false);
          retryCountRef.current = 0;
          updateBufferedEnd(e.currentTarget);
        }}
        onPause={() => {
          if (playbackBackendRef.current === 'android-native') return;
          setPlaying(false);
          html5PlaySinceMsRef.current = 0;
        }}
        onWaiting={() => {
          if (playbackBackendRef.current === 'android-native') return;
          setLoading(true);
        }}
        onTimeUpdate={(e) => {
          if (playbackBackendRef.current === 'android-native') return;
          const v = e.currentTarget;
          const isWinTranscode = playbackBackendRef.current === 'win-transcode';
          const rawCur = v.currentTime || 0;
          const cur = isWinTranscode ? transcodeBaseTimeRef.current + rawCur : rawCur;
          const dur = isWinTranscode
            ? probedDurationRef.current || episode.duration || duration
            : Number.isFinite(v.duration)
              ? v.duration
              : duration;
          if (cur > 0 && episode && loc) {
            latestPlaybackRef.current = {
              fileId: episode.fileId,
              rootId: curRootId,
              seasonKey: loc.season.key,
              position: cur,
              duration: dur || 0,
            };
          }
          if (scrubTimeRef.current === null) {
            setCurrentTime(cur);
          }
          if (!firstFrameReady && rawCur > 0 && v.readyState >= 2) {
            setFirstFrameReady(true);
            setLoading(false);
          }
          updateBufferedEnd(v);

          // 杜比 AC-3 / E-AC-3 静音自动侦测：HTML5 正常播画但无音频解码字节 -> 无缝切至增强解码
          if (
            playbackBackendRef.current === 'html5' &&
            nativeCapsRef.current.available &&
            episode &&
            enhancedFallbackEpisodeRef.current !== episode.fileId &&
            rawProxyUrlRef.current
          ) {
            if (!v.paused && !v.muted && v.volume > 0) {
              if (html5PlaySinceMsRef.current === 0) {
                html5PlaySinceMsRef.current = Date.now();
              } else if (rawCur > 1.8 && Date.now() - html5PlaySinceMsRef.current >= 2000) {
                const anyV = v as unknown as {
                  webkitAudioDecodedByteCount?: number;
                  audioTracks?: { length?: number };
                };
                const decodedZero =
                  typeof anyV.webkitAudioDecodedByteCount === 'number' &&
                  anyV.webkitAudioDecodedByteCount === 0;
                const noAudioTracks =
                  anyV.audioTracks !== undefined &&
                  typeof anyV.audioTracks.length === 'number' &&
                  anyV.audioTracks.length === 0;
                if (decodedZero || noAudioTracks) {
                  enhancedFallbackEpisodeRef.current = episode.fileId;
                  void activateEnhancedPlayback(
                    rawProxyUrlRef.current,
                    episode.fileId,
                    episode.fileName,
                    rawCur,
                    { reasonToast: '检测到杜比/特殊音轨，已自动切换增强解码' }
                  );
                  return;
                }
              }
            } else {
              html5PlaySinceMsRef.current = 0;
            }
          }

          if (Date.now() - lastSavedRef.current >= 10_000) {
            persistProgress(false, cur);
          }
        }}
        onEnded={() => {
          if (playbackBackendRef.current === 'android-native') return;
          handlePlaybackEnded();
        }}
        onError={(e) => {
          if (playbackBackendRef.current === 'android-native') return;
          const mediaErrCode = e.currentTarget.error?.code;
          // 遇到 MEDIA_ERR_DECODE(3) 或 MEDIA_ERR_SRC_NOT_SUPPORTED(4)：优先无缝切增强解码而非网络报错
          if (
            playbackBackendRef.current === 'html5' &&
            (mediaErrCode === 3 || mediaErrCode === 4) &&
            nativeCapsRef.current.available &&
            episode &&
            enhancedFallbackEpisodeRef.current !== episode.fileId &&
            rawProxyUrlRef.current
          ) {
            enhancedFallbackEpisodeRef.current = episode.fileId;
            const at = getEffectiveTime() || resumePosRef.current || 0;
            void activateEnhancedPlayback(
              rawProxyUrlRef.current,
              episode.fileId,
              episode.fileName,
              at,
              { reasonToast: '检测到杜比/MKV/HEVC 编码，已自动切换增强解码' }
            );
            return;
          }
          if (retryCountRef.current < 2 && episode) {
            retryCountRef.current += 1;
            const attempt = retryCountRef.current;
            const at = getEffectiveTime() || resumePosRef.current || 0;
            const targetId = episode.fileId;
            if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
            if (attempt === 1) {
              flashHint('播放地址已刷新，正在换节点续播…');
              void fetchStream(targetId, at, true);
            } else {
              setLoading(true);
              flashHint('云盘节点临时繁忙，正在第 2 次重试…');
              retryTimerRef.current = window.setTimeout(() => {
                retryTimerRef.current = null;
                void fetchStream(targetId, at, true);
              }, 1200);
            }
          } else {
            setLoading(false);
            setError('视频加载失败（可能是天翼云盘节点临时繁忙 503、网络抖动或登录过期）');
          }
        }}
      />

      {/* 📺 四宝电视台常驻复古台标角标（轻量半透明，绝不遮挡字幕） */}
      {activeChannelMeta && !inPipMode && !error && (
        <div className="pointer-events-none absolute right-4 top-4 z-[17] flex items-center gap-1.5 rounded-full border border-white/25 px-2.5 py-1 text-[10.5px] font-extrabold text-white shadow-lg backdrop-blur-md" style={{ backgroundColor: 'rgba(12, 18, 28, 0.52)' }}>
          <span className="h-2 w-2 rounded-full animate-pulse" style={{ backgroundColor: activeChannelMeta.accent }} />
          <span>{activeChannelMeta.badge}</span>
          <span className="opacity-85">{activeChannelMeta.shortName}</span>
        </div>
      )}

      {/* 💬 家庭专属滚动弹幕层：从屏幕最右侧匀速向左滚屏飘过，暂停时定格、绝不遮挡底部字幕 */}
      {danmakuEnabled && flyingDanmaku.length > 0 && !error && !castingDevice && !inPipMode && (
        <div className="pointer-events-none absolute inset-0 z-[16] overflow-hidden">
          {flyingDanmaku.map((item) => (
            <div
              key={item.instanceKey}
              onAnimationEnd={() =>
                setFlyingDanmaku((prev) => prev.filter((x) => x.instanceKey !== item.instanceKey))
              }
              className="danmaku-bullet inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-white shadow-md"
              style={{
                top: DANMAKU_LANE_TOPS[item.lane] || '9%',
                animationDuration: `${item.durationSec}s`,
                animationPlayState: danmakuRunning ? 'running' : 'paused',
                backgroundColor: item.isOwnFresh ? 'rgba(20, 28, 42, 0.72)' : 'rgba(12, 18, 28, 0.56)',
                border: item.isOwnFresh
                  ? '1.5px solid rgba(253, 224, 71, 0.85)'
                  : '1px solid rgba(255, 255, 255, 0.24)',
                textShadow: '0 1px 4px rgba(0, 0, 0, 0.92)',
              }}
            >
              <span className="inline-flex h-4.5 px-1.5 items-center justify-center rounded-full bg-amber-400/90 text-[10px] font-extrabold text-[#18222F] leading-none">
                {item.moment.author}
              </span>
              <span className={isTv ? 'text-base font-extrabold tracking-wide' : 'text-xs sm:text-sm font-extrabold'}>
                {item.moment.text}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* 自定义高清外挂字幕层（1:1 复刻综艺蓝边白字：无黑底、深蓝实描边 #16468C、固定贴底 2.2vh 不随进度条移动） */}
      {subEnabled && activeSubtitleText && (
        <div
          data-testid="custom-subtitle-overlay"
          data-sub-size={subtitleSize}
          className="pointer-events-none absolute inset-x-0 z-[15] flex flex-col items-center px-3 sm:px-6 md:px-10"
          style={{ bottom: '2.2vh' }}
        >
          {activeSubtitleText.split('\n').map((line, idx) => (
            <div
              key={idx}
              className="relative max-w-[96%] text-center font-extrabold tracking-[0.02em]"
              style={{
                fontSize: subtitleFontSize,
                lineHeight: 1.4,
                fontFamily:
                  '"PingFang SC", "Noto Sans SC", "Microsoft YaHei", "Source Han Sans SC", sans-serif',
              }}
            >
              <span
                aria-hidden="true"
                className="select-none"
                style={{
                  color: '#16468C',
                  WebkitTextStroke: `${subtitleStrokeWidth} #16468C`,
                  paintOrder: 'stroke fill',
                  textShadow: '0 2px 5px rgba(6, 18, 42, 0.78)',
                }}
              >
                {line}
              </span>
              <span className="absolute inset-0 text-white">{line}</span>
            </div>
          ))}
        </div>
      )}

      {/* 首帧出画前的全屏剧集封面背景（首帧解码后直接卸载，彻底释放合成层绝不遮挡原生视频画面） */}
      {!error && !firstFrameReady && (
        <div
          className="pointer-events-none absolute inset-0 z-10 overflow-hidden bg-black"
        >
          <CloudImage
            fileId={episode.coverFileId || show.fanartFileId || show.posterFileId}
            directUrl={episode.thumbUrl}
            fallbackUrl={show.fallbackImage}
            alt={episode.title}
            className="h-full w-full object-cover scale-[1.02] brightness-[0.65]"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/30 to-black/45" />
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 px-6 text-center text-white">
            <Loader2 className="h-10 w-10 animate-spin text-white drop-shadow" />
            <div className="text-sm md:text-base font-extrabold text-white drop-shadow line-clamp-1 max-w-xl">
              {loc.index + 1}、{episode.title}
            </div>
            <span className="text-xs font-bold text-white/85 drop-shadow">正在多线程加速缓冲原画…</span>
          </div>
        </div>
      )}

      {/* 长按 2.0x 倍速顶部胶囊 */}
      {boost2x && (
        <div className="pointer-events-none absolute inset-x-0 top-6 flex justify-center z-30">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-black/75 border border-white/25 px-4 py-1.5 text-xs font-extrabold text-white shadow-lg backdrop-blur-md">
            <Zap className="h-3.5 w-3.5 text-white fill-current animate-pulse" />
            <span>2.0x 倍速播放中</span>
          </div>
        </div>
      )}

      {/* 左右滑快进/快退实时预览卡片 */}
      {seekPreview && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-30">
          <div className="w-60 rounded-2xl bg-black/80 border border-white/20 px-5 py-3.5 text-center text-white backdrop-blur-md space-y-2 tabular-nums">
            <div className="text-base font-extrabold text-white">
              {seekPreview.delta >= 0 ? `快进 +${formatDuration(seekPreview.delta)}` : `快退 -${formatDuration(-seekPreview.delta)}`}
            </div>
            <div className="text-xs font-bold text-white/85">
              {formatDuration(seekPreview.target)} / {formatDuration(duration)}
            </div>
            <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'rgba(255, 255, 255, 0.25)' }}>
              <div
                className="h-full rounded-full"
                style={{
                  width: `${duration > 0 ? Math.min(100, (seekPreview.target / duration) * 100) : 0}%`,
                  backgroundColor: 'rgba(226, 229, 234, 0.92)',
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* 音量 / 亮度调节卡片 */}
      {meterHud && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-30">
          <div className="w-48 rounded-2xl bg-black/80 border border-white/20 px-4 py-3 text-white backdrop-blur-md space-y-2 tabular-nums">
            <div className="flex items-center justify-center gap-2 text-xs font-extrabold">
              {meterHud.kind === 'volume' ? <Volume2 className="h-4 w-4 text-white" /> : <Sun className="h-4 w-4 text-white" />}
              <span>{meterHud.kind === 'volume' ? `音量 ${meterHud.pct}%` : `亮度 ${meterHud.pct}%`}</span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-white/25 overflow-hidden">
              <div className="h-full bg-white/90" style={{ width: `${meterHud.pct}%` }} />
            </div>
          </div>
        </div>
      )}

      {/* 播中拖动/缓冲加载提示（首帧未就绪时由上方封面层承接，不重复叠两层转圈） */}
      {loading && firstFrameReady && !error && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/25 text-white">
          <Loader2 className="h-9 w-9 animate-spin text-white drop-shadow" />
          <span className="text-xs font-bold drop-shadow">正在极速缓冲…</span>
        </div>
      )}

      {/* 错误提示 */}
      {error && (
        <div
          className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/80 px-6 text-center text-white"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="text-sm font-extrabold text-white">{error}</div>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => void fetchStream(episode.fileId, currentTime)}
              className="rounded-full bg-white text-[#18222F] inline-flex items-center gap-1.5 px-5 py-2.5 text-xs font-extrabold cursor-pointer"
            >
              <RefreshCw className="h-4 w-4" />
              重试
            </button>
            <button
              type="button"
              onClick={forceExitPlayer}
              className="rounded-full bg-white/15 border border-white/25 px-5 py-2.5 text-xs font-extrabold text-white cursor-pointer"
            >
              返回
            </button>
          </div>
        </div>
      )}

      {/* 轻提示 */}
      {seekHint && !seekPreview && !boost2x && (
        <div className="pointer-events-none absolute inset-x-0 top-1/4 z-30 flex justify-center">
          <div className="rounded-2xl bg-black/75 px-4 py-2 text-sm font-extrabold text-white backdrop-blur-md tabular-nums">
            {seekHint}
          </div>
        </div>
      )}

      {/* 锁屏浮钮（锁屏时仅显示解锁按钮） */}
      {!inPipMode && hudVisible && locked && !error && (
        <div
          className="absolute left-5 top-1/2 -translate-y-1/2 z-20"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              setLocked(false);
              bumpHud();
              flashHint('已解锁屏幕');
            }}
            className="flex h-12 w-12 items-center justify-center rounded-full bg-black/70 border border-white/25 text-white shadow-lg cursor-pointer"
            aria-label="解锁屏幕"
          >
            <Lock className="h-5 w-5 text-white" />
          </button>
        </div>
      )}

      {/* Windows 桌面小窗专属控制层：悬停显现顶栏（拖拽/还原大窗/关闭）与底栏（播停/进度/字幕），四周支持原生拖边缩放 */}
      {inPipMode && isDesktop && !error && (
        <>
          {/* 四边与四角透明原生缩放热区 */}
          {(
            [
              { edge: 'n', cls: 'inset-x-3 top-0 h-1.5 cursor-ns-resize' },
              { edge: 's', cls: 'inset-x-3 bottom-0 h-1.5 cursor-ns-resize' },
              { edge: 'w', cls: 'inset-y-3 left-0 w-1.5 cursor-ew-resize' },
              { edge: 'e', cls: 'inset-y-3 right-0 w-1.5 cursor-ew-resize' },
              { edge: 'nw', cls: 'top-0 left-0 h-3 w-3 cursor-nwse-resize' },
              { edge: 'ne', cls: 'top-0 right-0 h-3 w-3 cursor-nesw-resize' },
              { edge: 'sw', cls: 'bottom-0 left-0 h-3 w-3 cursor-nesw-resize' },
              { edge: 'se', cls: 'bottom-0 right-0 h-3 w-3 cursor-nwse-resize' },
            ] as const
          ).map((h) => (
            <div
              key={h.edge}
              className={`absolute z-40 ${h.cls}`}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                void Cloud189.startWindowResize?.({ edge: h.edge }).catch(() => {});
              }}
            />
          ))}

          {/* 悬停轻控制层（移出鼠标后完全隐藏，上侧栏仅作标题与拖拽区，全部按钮统一放在下侧栏） */}
          <div
            data-testid="desktop-mini-hud"
            className={`absolute inset-0 z-30 flex flex-col justify-between transition-opacity duration-150 pointer-events-none ${
              miniHovered ? 'opacity-100' : 'opacity-0'
            }`}
          >
            <div
              className="pointer-events-auto flex items-center bg-gradient-to-b from-black/80 via-black/45 to-transparent px-2.5 pt-2 pb-4 text-white cursor-move"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                void Cloud189.startWindowDrag?.().catch(() => {});
              }}
            >
              <div className="min-w-0 text-[11px] font-extrabold truncate drop-shadow">
                {loc.index + 1}、{episode.title}
              </div>
            </div>

            <div
              className="pointer-events-auto bg-gradient-to-t from-black/80 via-black/45 to-transparent px-2.5 pt-4 pb-2 space-y-1 text-white"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={togglePlay}
                  className="flex h-6 w-6 items-center justify-center rounded-full bg-white/20 hover:bg-white/35 cursor-pointer shrink-0"
                  aria-label={playing ? '暂停' : '播放'}
                >
                  {playing ? <Pause className="h-3 w-3 fill-current" /> : <Play className="h-3 w-3 fill-current ml-0.5" />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={duration > 0 ? duration : 100}
                  step={0.5}
                  value={scrubTime !== null ? scrubTime : currentTime}
                  onChange={(e) => {
                    const next = parseFloat(e.target.value);
                    scrubTimeRef.current = next;
                    setScrubTime(next);
                    if (playbackBackendRef.current === 'html5' && videoRef.current && Number.isFinite(next)) {
                      videoRef.current.currentTime = next;
                      setCurrentTime(next);
                    }
                  }}
                  onMouseUp={() => {
                    commitScrub();
                  }}
                  className="flex-1 h-1 accent-white cursor-pointer"
                  aria-label="小窗播放进度"
                />
                <span className="text-[10px] font-bold tabular-nums text-white/85 shrink-0">
                  {formatDuration(scrubTime !== null ? scrubTime : currentTime)}
                </span>
                {(episode.subtitleFileId || embeddedSubTracks.some((s) => s.isText) || subCues.length > 0) && (
                  <button
                    type="button"
                    onClick={() => void toggleSubtitle()}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold cursor-pointer shrink-0 ${
                      subEnabled ? 'bg-white text-[#18222F]' : 'bg-white/20 text-white/90 hover:bg-white/30'
                    }`}
                    aria-label="小窗字幕开关"
                  >
                    字
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void togglePipMode()}
                  className="rounded-md bg-white/20 hover:bg-white/35 px-1.5 py-1 text-[10px] font-extrabold text-white inline-flex items-center gap-0.5 cursor-pointer shrink-0"
                  aria-label="还原大窗"
                  title="还原大窗 (P / Esc)"
                >
                  <Maximize2 className="h-3 w-3" />
                  <span>还原</span>
                </button>
                <button
                  type="button"
                  onClick={forceExitPlayer}
                  className="rounded-md bg-white/20 hover:bg-[#E85D55]/85 p-1 text-white cursor-pointer shrink-0"
                  aria-label="退出播放"
                  title="退出播放"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* 顶底控制层：上侧栏展示标题 + 右上角「投屏 / 小窗」，下侧栏精简为清爽单行控制条 */}
      {!inPipMode && hudVisible && !locked && !error && (
        <div className="absolute inset-0 z-20 flex flex-col justify-between bg-gradient-to-b from-black/60 via-transparent to-black/80 pointer-events-none">
          {/* 上侧栏：左上角向左退出箭头 + 剧集标题，右上角放置「投屏」与「小窗」（Windows 端同步带全屏） */}
          <div className="pointer-events-none flex items-start justify-between gap-3 px-3 md:px-6 pt-2.5 pb-1 safe-top text-white">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  forceExitPlayer();
                }}
                className="pointer-events-auto flex h-9 w-9 md:h-8 md:w-8 items-center justify-center rounded-full bg-black/45 hover:bg-black/65 active:scale-95 border border-white/20 text-white backdrop-blur-xs cursor-pointer shrink-0 transition-transform"
                aria-label="退出播放"
                title={isDesktop ? '退出播放 (Esc)' : '退出播放'}
              >
                <ArrowLeft className="h-4.5 w-4.5 md:h-4 md:w-4" />
              </button>
              <div className="min-w-0">
                <div className="text-xs md:text-sm font-extrabold truncate drop-shadow">
                  {loc.index + 1}、{episode.title}
                </div>
                <div className="text-[10px] font-bold text-white/75 truncate drop-shadow">
                  {showDisplayTitle || show.root.name} · {loc.season.label}
                  {episode.date ? ` · ${episode.date}` : ''}
                </div>
              </div>
            </div>

            {isTv ? (
              <span className="hidden lg:inline text-[10px] font-bold text-white/60 shrink-0 pt-0.5 drop-shadow">
                {hudFocusActive
                  ? '←/→ 切换按钮 · OK 确认 · ↑/返回 退出菜单'
                  : '←/→ 快进 · 长按→ 2倍速 · OK 暂停 · ↓/↑ 选底部功能按钮'}
              </span>
            ) : (
              <div
                className="pointer-events-auto flex items-center gap-1.5 shrink-0"
                onPointerDown={(e) => e.stopPropagation()}
              >
                {isNativeCloud() && (
                  <button
                    type="button"
                    onClick={openCastModal}
                    className="flex h-8 items-center gap-1 rounded-full bg-black/45 hover:bg-black/65 border border-white/20 px-2.5 text-[11px] font-extrabold text-white cursor-pointer backdrop-blur-xs whitespace-nowrap"
                    aria-label="投屏到电视或投影仪"
                    title="DLNA 投屏到电视/投影仪"
                  >
                    <Cast className="h-3.5 w-3.5 shrink-0" />
                    <span>投屏</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void togglePipMode()}
                  className="flex h-8 items-center gap-1 rounded-full bg-black/45 hover:bg-black/65 border border-white/20 px-2.5 text-[11px] font-extrabold text-white cursor-pointer backdrop-blur-xs whitespace-nowrap"
                  aria-label="小窗播放"
                  title={isDesktop ? '小窗置顶播放 (P)' : '小窗播放'}
                >
                  <PictureInPicture2 className="h-3.5 w-3.5 shrink-0" />
                  <span>小窗</span>
                </button>
                {isDesktop && isNativeCloud() && (
                  <button
                    type="button"
                    onClick={toggleOrientation}
                    className="flex h-8 items-center gap-1 rounded-full bg-black/45 hover:bg-black/65 border border-white/20 px-2.5 text-[11px] font-extrabold text-white cursor-pointer backdrop-blur-xs whitespace-nowrap"
                    aria-label="切换全屏"
                  >
                    {desktopFullscreen ? <Minimize2 className="h-3.5 w-3.5 shrink-0" /> : <Maximize2 className="h-3.5 w-3.5 shrink-0" />}
                    <span>{desktopFullscreen ? '退出全屏' : '全屏'}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* 左侧锁屏按钮（手机端防误触） */}
          {!isTv && !isDesktop && (
            <div
              className="pointer-events-auto self-start pl-3"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => {
                  setLocked(true);
                  flashHint('已锁屏，轻点左侧解锁');
                }}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white/90 hover:bg-black/70 cursor-pointer"
                aria-label="锁屏防误触"
              >
                <Unlock className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* 统一底部控制栏：进度条 + 全部功能按钮 */}
          <div
            className="pointer-events-auto px-3 md:px-6 pb-2.5 pt-0.5 safe-bottom space-y-1.5 text-white"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 text-[11px] font-extrabold tabular-nums">
              {(() => {
                const shownTime = scrubTime !== null ? scrubTime : currentTime;
                const playPct = duration > 0 ? Math.min(100, Math.max(0, (shownTime / duration) * 100)) : 0;
                const bufPct = duration > 0 ? Math.min(100, Math.max(playPct, (bufferedEnd / duration) * 100)) : playPct;
                return (
                  <>
                    <span className="min-w-[38px] text-right">{formatDuration(shownTime)}</span>
                    <div className="relative flex-1 flex items-center h-6">
                      {scrubTime !== null && (
                        <div
                          className="pointer-events-none absolute -top-8 -translate-x-1/2 rounded-full bg-black/80 border border-white/25 px-2.5 py-0.5 text-[11px] font-extrabold text-white shadow-lg backdrop-blur-md tabular-nums"
                          style={{ left: `${Math.min(94, Math.max(6, playPct))}%` }}
                        >
                          {formatDuration(scrubTime)}
                        </div>
                      )}
                      {/* 进度条金色高能名场面小点 */}
                      {duration > 0 && episodeMoments.length > 0 && (
                        <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 h-2">
                          {episodeMoments.map((m) => {
                            const leftPct = Math.min(99, Math.max(1, (m.timeSec / duration) * 100));
                            return (
                              <span
                                key={m.id}
                                className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 h-2 w-2 rounded-full bg-amber-300 ring-1 ring-black/60"
                                style={{
                                  left: `${leftPct}%`,
                                  boxShadow: '0 0 6px rgba(253, 224, 71, 0.95)',
                                }}
                              />
                            );
                          })}
                        </div>
                      )}
                      <input
                        type="range"
                        min={0}
                        max={duration || 1}
                        step={1}
                        value={Math.min(shownTime, duration || 1)}
                        onChange={(e) => {
                          const t = Number(e.target.value);
                          scrubTimeRef.current = t;
                          setScrubTime(t);
                          bumpHud();
                        }}
                        onPointerUp={commitScrub}
                        onTouchEnd={commitScrub}
                        onMouseUp={commitScrub}
                        onKeyUp={(e) => {
                          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Enter') {
                            commitScrub();
                          }
                        }}
                        className="cinema-seek-range w-full cursor-pointer"
                        style={{
                          background: `linear-gradient(to right, rgba(226, 229, 234, 0.94) 0%, rgba(226, 229, 234, 0.94) ${playPct}%, rgba(255, 255, 255, 0.42) ${playPct}%, rgba(255, 255, 255, 0.42) ${bufPct}%, rgba(255, 255, 255, 0.22) ${bufPct}%, rgba(255, 255, 255, 0.22) 100%)`,
                        }}
                      />
                    </div>
                    <span className="min-w-[38px]">{formatDuration(duration)}</span>
                  </>
                );
              })()}
            </div>

            <div
              ref={hudBottomBarRef}
              className="flex flex-nowrap items-center justify-between gap-2 overflow-x-auto no-scrollbar"
            >
              {/* 左侧精简主控：播放暂停 / 下一集 */}
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  data-tv-focusable="true"
                  data-tv-hud-btn="true"
                  data-tv-hud-role="play-toggle"
                  onClick={togglePlay}
                  className={`flex h-8 w-8 items-center justify-center rounded-full cursor-pointer shadow shrink-0 ${
                    isTv ? 'bg-white/25 text-white border border-white/40' : 'bg-white text-[#18222F]'
                  }`}
                  aria-label={playing ? '暂停' : '播放'}
                >
                  {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 fill-current ml-0.5" />}
                </button>
                {activeChannelMeta && (
                  <>
                    <button
                      type="button"
                      data-tv-focusable="true"
                      data-tv-hud-btn="true"
                      data-tv-hud-role="tv-channel"
                      onClick={() => {
                        clearHudFocus();
                        setTvChannelModalOpen(true);
                      }}
                      className="flex h-7 px-2 items-center gap-1 rounded-lg bg-violet-500/35 border border-violet-300/60 hover:bg-violet-500/50 text-[11px] font-extrabold text-violet-100 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Tv className="h-3.5 w-3.5 shrink-0" />
                      <span>换台</span>
                    </button>
                    <button
                      type="button"
                      data-tv-focusable="true"
                      data-tv-hud-btn="true"
                      data-tv-hud-role="tv-shuffle-next"
                      onClick={() => {
                        clearHudFocus();
                        jumpNextQueueEpisode();
                      }}
                      className="flex h-7 px-2 items-center gap-1 rounded-lg bg-white/15 hover:bg-white/25 text-[11px] font-extrabold cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Shuffle className="h-3.5 w-3.5 shrink-0" />
                      <span>换一集</span>
                    </button>
                  </>
                )}
                {nextTarget && !activeChannelMeta && (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    data-tv-hud-btn="true"
                    data-tv-hud-role="next"
                    onClick={() => {
                      clearHudFocus();
                      jumpNextQueueEpisode();
                    }}
                    className="flex h-7 px-2 items-center gap-1 rounded-lg bg-white/15 hover:bg-white/25 text-[11px] font-extrabold cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <SkipForward className="h-3.5 w-3.5 shrink-0" />
                    <span>下一集</span>
                  </button>
                )}
              </div>

              {/* 右侧单行功能：吐槽 / 神回 / 定时 / 倍速 / 字幕与字号 / 选集 */}
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  data-tv-focusable="true"
                  data-tv-hud-btn="true"
                  data-tv-hud-role="moments"
                  onClick={openMomentsModal}
                  className={`flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-extrabold cursor-pointer border tabular-nums whitespace-nowrap shrink-0 ${
                    episodeMoments.length > 0
                      ? 'bg-amber-400/25 border-amber-300/60 text-amber-100 hover:bg-amber-400/35'
                      : 'bg-white/15 border-transparent hover:bg-white/25 text-white'
                  }`}
                  aria-label="高能名场面与吐槽"
                  title="记录当前高能瞬间或空降名场面"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5 shrink-0" />
                  <span>{episodeMoments.length > 0 ? `高能 ${episodeMoments.length}` : '吐槽'}</span>
                </button>
                <button
                  type="button"
                  data-tv-focusable="true"
                  data-tv-hud-btn="true"
                  data-tv-hud-role="review"
                  onClick={() => {
                    clearHudFocus();
                    setReviewModalOpen(true);
                  }}
                  className={`flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-extrabold cursor-pointer border tabular-nums whitespace-nowrap shrink-0 ${
                    episodeTopRating > 0 || episodeReviews.length > 0
                      ? 'bg-amber-400/25 border-amber-300/60 text-amber-200 hover:bg-amber-400/35'
                      : 'bg-white/15 border-transparent hover:bg-white/25 text-white'
                  }`}
                  aria-label="神回打分收藏"
                  title="给本集打分或加入神回精选"
                >
                  <Star className={`h-3.5 w-3.5 shrink-0 ${episodeTopRating > 0 ? 'fill-current text-amber-300' : ''}`} />
                  <span>{episodeTopRating > 0 ? `${episodeTopRating}星` : '神回'}</span>
                </button>
                <button
                  type="button"
                  data-tv-focusable="true"
                  data-tv-hud-btn="true"
                  data-tv-hud-role="sleep"
                  onClick={() => {
                    clearHudFocus();
                    setSleepModalOpen(true);
                  }}
                  className={`flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-extrabold cursor-pointer border tabular-nums whitespace-nowrap shrink-0 ${
                    sleepMode !== 'off'
                      ? 'bg-indigo-400/35 border-indigo-300/75 text-indigo-100 hover:bg-indigo-400/45'
                      : 'bg-white/15 border-transparent hover:bg-white/25 text-white'
                  }`}
                  aria-label="睡眠定时"
                  title="睡前定时暂停 / 播完本集自动停"
                >
                  <Moon className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {sleepMode === 'episode_end'
                      ? '播完停'
                      : sleepMode === 'countdown'
                        ? formatDuration(sleepRemainSec)
                        : '定时'}
                  </span>
                </button>
                <button
                  type="button"
                  data-tv-focusable="true"
                  data-tv-hud-btn="true"
                  data-tv-hud-role="speed"
                  onClick={cycleSpeed}
                  className="flex h-7 items-center rounded-lg bg-white/15 hover:bg-white/25 px-2 text-[11px] font-extrabold tabular-nums cursor-pointer whitespace-nowrap shrink-0"
                  aria-label="切换倍速"
                >
                  {SPEEDS[speedIdx]}x
                </button>
                {nativeCaps.available && (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    data-tv-hud-btn="true"
                    data-tv-hud-role="decode-mode"
                    onClick={toggleDecodeMode}
                    className={`flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-extrabold cursor-pointer border whitespace-nowrap shrink-0 ${
                      playbackBackend !== 'html5'
                        ? 'bg-sky-400/30 border-sky-300/75 text-sky-100 hover:bg-sky-400/40'
                        : 'bg-white/15 border-transparent hover:bg-white/25 text-white'
                    }`}
                    aria-label="切换解码模式"
                    title="在自动模式与杜比/MKV/HEVC 增强解码间切换"
                  >
                    <Cpu className="h-3.5 w-3.5 shrink-0" />
                    <span>{playbackBackend !== 'html5' ? '杜比增强' : '自动解码'}</span>
                  </button>
                )}
                {audioTracks.length > 1 && (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    data-tv-hud-btn="true"
                    data-tv-hud-role="audio-track"
                    onClick={cycleAudioTrack}
                    className="flex h-7 items-center gap-1 rounded-lg bg-amber-400/25 border border-amber-300/60 hover:bg-amber-400/35 px-2 text-[11px] font-extrabold text-amber-100 cursor-pointer whitespace-nowrap shrink-0"
                    aria-label="切换音轨"
                    title={audioTracks[selectedAudioIdx]?.label || '切换音轨'}
                  >
                    <AudioLines className="h-3.5 w-3.5 shrink-0" />
                    <span>音轨 {selectedAudioIdx + 1}/{audioTracks.length}</span>
                  </button>
                )}
                {(episode.subtitleFileId || embeddedSubTracks.some((s) => s.isText) || subCues.length > 0) && (
                  <>
                    <button
                      type="button"
                      data-tv-focusable="true"
                      data-tv-hud-btn="true"
                      data-tv-hud-role="subtitle"
                      onClick={() => void toggleSubtitle()}
                      className={`flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-extrabold cursor-pointer border whitespace-nowrap shrink-0 ${
                        subEnabled
                          ? isTv
                            ? 'bg-sky-400/35 border-sky-300/80 text-white'
                            : 'bg-white border-white text-[#18222F]'
                          : 'bg-white/15 border-transparent hover:bg-white/25 text-white'
                      }`}
                    >
                      <Subtitles className="h-3.5 w-3.5 shrink-0" />
                      <span>字幕</span>
                    </button>
                    {subEnabled && (
                      <>
                        {/* 手机竖屏超窄底栏：单按钮循环切 小/中/大（TV 端始终展示下方三档直选） */}
                        {!isTv && (
                          <button
                            type="button"
                            data-tv-focusable="true"
                            data-tv-hud-btn="true"
                            data-tv-hud-role="sub-size-cycle"
                            onClick={cycleSubtitleSize}
                            className="sm:hidden flex h-7 items-center rounded-lg bg-white/18 hover:bg-white/28 px-2 text-[11px] font-extrabold text-white cursor-pointer whitespace-nowrap shrink-0"
                            aria-label="切换字幕字号"
                          >
                            字·{SUBTITLE_SIZE_LABELS[subtitleSize]}
                          </button>
                        )}
                        {/* 横屏手机 / Windows / 投影仪 TV：三档直选胶囊（小 | 中 | 大） */}
                        <div
                          className={`${isTv ? 'inline-flex' : 'hidden sm:inline-flex'} h-7 items-center rounded-lg bg-white/15 p-0.5 gap-0.5 shrink-0`}
                          role="group"
                          aria-label="字幕字号"
                        >
                          {SUBTITLE_SIZE_OPTIONS.map((opt) => {
                            const active = subtitleSize === opt.key;
                            return (
                              <button
                                key={opt.key}
                                type="button"
                                data-tv-focusable="true"
                                data-tv-hud-btn="true"
                                data-tv-hud-role={`sub-size-${opt.key}`}
                                onClick={() => setSubtitleSize(opt.key)}
                                className={`rounded-md px-2 py-0.5 text-[11px] font-extrabold transition-colors cursor-pointer border whitespace-nowrap ${
                                  active
                                    ? isTv
                                      ? 'bg-sky-400/40 border-sky-300/85 text-white'
                                      : 'bg-white border-white text-[#18222F]'
                                    : 'border-transparent text-white/85 hover:bg-white/15'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </>
                )}
                <button
                  type="button"
                  data-tv-focusable="true"
                  data-tv-hud-btn="true"
                  data-tv-hud-role="drawer"
                  onClick={() => {
                    clearHudFocus();
                    setDrawerOpen((v) => !v);
                  }}
                  className="flex h-7 px-2.5 items-center gap-1 rounded-lg bg-white/15 hover:bg-white/25 text-[11px] font-extrabold cursor-pointer whitespace-nowrap shrink-0"
                >
                  <ListVideo className="h-3.5 w-3.5 text-white/90 shrink-0" />
                  <span className="hidden sm:inline">
                    {loc.season.label} · 第{loc.index + 1}集
                  </span>
                  <span className="sm:hidden">选集</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* DLNA 投屏遥控界面（投屏中覆盖在视频上，完整接管播放/暂停/进度/音量/选集/换设备/退出投屏） */}
      {castingDevice && (
        <div
          className="absolute inset-0 z-30 flex flex-col justify-between bg-[#0B121D] text-white overflow-hidden"
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
        >
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            <CloudImage
              fileId={episode.coverFileId || show.fanartFileId || show.posterFileId}
              directUrl={episode.thumbUrl}
              fallbackUrl={show.fallbackImage}
              alt={episode.title}
              className="h-full w-full object-cover scale-105 blur-md opacity-30"
            />
            <div className="absolute inset-0 bg-gradient-to-b from-[#0B121D]/85 via-[#0B121D]/75 to-[#0B121D]/95" />
          </div>

          {/* 顶部栏 */}
          <div className="relative z-10 flex items-center justify-between gap-2 px-4 md:px-6 pt-3 pb-2 safe-top">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={forceExitPlayer}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 hover:bg-white/25 cursor-pointer shrink-0"
                aria-label="返回"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
              <div className="min-w-0">
                <div className="text-xs md:text-sm font-extrabold truncate">
                  {loc.index + 1}、{episode.title}
                </div>
                <div className="text-[10px] font-bold text-white/70 truncate">
                  {showDisplayTitle || show.root.name} · {loc.season.label}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {episode.subtitleFileId && (
                <button
                  type="button"
                  disabled={castBusy}
                  onClick={() => {
                    const nextSub = !castSubEnabled;
                    setCastSubEnabled(nextSub);
                    void startCastToDevice(
                      castingDevice,
                      episode.fileId,
                      `${show.root.name} · ${episode.title}`,
                      castPosRef.current,
                      undefined,
                      {
                        subtitleFileId: episode.subtitleFileId,
                        fileName: episode.fileName,
                        includeSubtitle: nextSub,
                      }
                    );
                  }}
                  className={`rounded-lg px-2.5 py-1.5 text-[11px] font-extrabold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                    castSubEnabled ? 'bg-white text-[#18222F]' : 'bg-white/15 hover:bg-white/25 text-white'
                  }`}
                >
                  <Subtitles className="h-3.5 w-3.5" />
                  <span>{castSubEnabled ? '字幕已推送' : '推送字幕'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={openCastModal}
                className="rounded-lg bg-white/15 hover:bg-white/25 px-2.5 py-1.5 text-[11px] font-extrabold inline-flex items-center gap-1 cursor-pointer"
              >
                <Tv className="h-3.5 w-3.5" />
                <span>换设备</span>
              </button>
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                className="rounded-lg bg-white/15 hover:bg-white/25 px-2.5 py-1.5 text-[11px] font-extrabold inline-flex items-center gap-1 cursor-pointer"
              >
                <ListVideo className="h-3.5 w-3.5" />
                <span>选集</span>
              </button>
              <button
                type="button"
                onClick={() => void stopCasting(true)}
                className="rounded-lg bg-[#E85D55]/85 hover:bg-[#E85D55] px-2.5 py-1.5 text-[11px] font-extrabold text-white cursor-pointer"
              >
                退出投屏
              </button>
            </div>
          </div>

          {/* 中央状态卡 */}
          <div className="relative z-10 flex-1 flex flex-col items-center justify-center px-6 text-center gap-3 min-h-0">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-3.5 py-1 text-xs font-extrabold text-emerald-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>
                {castBusy
                  ? '正在推送视频到设备…'
                  : castState === 'PAUSED_PLAYBACK'
                    ? '电视已暂停'
                    : castState === 'TRANSITIONING'
                      ? '电视缓冲中…'
                      : castState === 'STOPPED'
                        ? '电视已停止'
                        : '正在电视端播放'}
              </span>
            </div>

            <div className="flex items-center gap-2 text-base md:text-lg font-extrabold text-white">
              <Tv className="h-5 w-5 text-sky-300 shrink-0" />
              <span className="truncate max-w-[75vw]">{castingDevice.name}</span>
            </div>

            <div className="text-[11px] font-bold text-white/65 max-w-lg leading-relaxed">
              {!isDesktop && castMode === 'proxy'
                ? '手机 6 线程加速中转中 · 请勿关闭四宝影院'
                : '电视直连天翼原画 CDN · 手机息屏也可继续播放'}
              {castSubSent && (
                <div className="mt-0.5 text-[10px] text-sky-300/90">
                  已按 DLNA 标准推送外挂 SRT 字幕（部分电视自带投屏不支持外挂字幕，可看下方同步提词或安装「四宝影院 TV 版」）
                </div>
              )}
            </div>

            {castActiveSubtitleText && (
              <div className="max-w-xl rounded-2xl border border-white/15 bg-black/50 px-4 py-2 text-sm md:text-base font-extrabold text-white leading-snug shadow-lg backdrop-blur-md">
                {castActiveSubtitleText.split('\n').map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            )}

            {/* 遥控主按钮组 */}
            <div className="flex items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => void sendCastControl('seek', Math.max(0, castPosRef.current - 15))}
                className="flex h-10 px-3.5 items-center gap-1 rounded-full bg-white/15 hover:bg-white/25 text-xs font-extrabold cursor-pointer"
              >
                <Rewind className="h-4 w-4" />
                <span>15s</span>
              </button>
              <button
                type="button"
                onClick={() => void sendCastControl(castState === 'PLAYING' ? 'pause' : 'play')}
                className="flex h-12 w-12 items-center justify-center rounded-full bg-white text-[#18222F] shadow-xl cursor-pointer hover:scale-105 transition-transform"
                aria-label={castState === 'PLAYING' ? '暂停电视' : '继续电视播放'}
              >
                {castState === 'PLAYING' ? (
                  <Pause className="h-5 w-5" />
                ) : (
                  <Play className="h-5 w-5 fill-current ml-0.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  const cap = castDurRef.current || duration || castPosRef.current + 3600;
                  void sendCastControl('seek', Math.min(cap, castPosRef.current + 15));
                }}
                className="flex h-10 px-3.5 items-center gap-1 rounded-full bg-white/15 hover:bg-white/25 text-xs font-extrabold cursor-pointer"
              >
                <span>15s</span>
                <FastForward className="h-4 w-4" />
              </button>
              {nextTarget && (
                <button
                  type="button"
                  onClick={() => {
                    persistProgress(true, castPosRef.current);
                    setCurSeasonKey(nextTarget.seasonKey);
                    setCurFileId(nextTarget.episode.fileId);
                  }}
                  className="flex h-10 px-3.5 items-center gap-1 rounded-full bg-white/15 hover:bg-white/25 text-xs font-extrabold cursor-pointer"
                >
                  <SkipForward className="h-4 w-4" />
                  <span>下一集</span>
                </button>
              )}
            </div>
          </div>

          {/* 底部进度条与电视音量控制 */}
          <div className="relative z-10 px-4 md:px-8 pb-4 pt-2 safe-bottom space-y-2">
            {(() => {
              const total = castDur > 0 ? castDur : duration > 0 ? Math.floor(duration) : 0;
              const shown = castScrubTime !== null ? castScrubTime : castPos;
              const pct = total > 0 ? Math.min(100, Math.max(0, (shown / total) * 100)) : 0;
              return (
                <div className="flex items-center gap-2.5 text-xs font-extrabold tabular-nums">
                  <span className="min-w-[42px] text-right">{formatDuration(shown)}</span>
                  <input
                    type="range"
                    min={0}
                    max={total || 1}
                    step={1}
                    value={Math.min(shown, total || 1)}
                    onChange={(e) => {
                      const t = Number(e.target.value);
                      castScrubRef.current = t;
                      setCastScrubTime(t);
                    }}
                    onPointerUp={commitCastScrub}
                    onTouchEnd={commitCastScrub}
                    onMouseUp={commitCastScrub}
                    className="cinema-seek-range flex-1 cursor-pointer"
                    style={{
                      background: `linear-gradient(to right, rgba(125, 211, 252, 0.95) 0%, rgba(125, 211, 252, 0.95) ${pct}%, rgba(255, 255, 255, 0.25) ${pct}%, rgba(255, 255, 255, 0.25) 100%)`,
                    }}
                  />
                  <span className="min-w-[42px]">{formatDuration(total)}</span>
                </div>
              );
            })()}

            <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-white/80">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void sendCastControl('volume', Math.max(0, (castVol >= 0 ? castVol : 50) - 5))}
                  className="inline-flex items-center gap-1 rounded-lg bg-white/15 hover:bg-white/25 px-2.5 py-1 text-white cursor-pointer"
                >
                  <Volume1 className="h-3.5 w-3.5" />
                  <span>音量 -</span>
                </button>
                <span className="min-w-[42px] text-center tabular-nums text-white/90">
                  {castVol >= 0 ? `${castVol}%` : '--'}
                </span>
                <button
                  type="button"
                  onClick={() => void sendCastControl('volume', Math.min(100, (castVol >= 0 ? castVol : 50) + 5))}
                  className="inline-flex items-center gap-1 rounded-lg bg-white/15 hover:bg-white/25 px-2.5 py-1 text-white cursor-pointer"
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  <span>音量 +</span>
                </button>
              </div>
              {!isDesktop && (
                <button
                  type="button"
                  onClick={() => {
                    const nextMode = castMode === 'proxy' ? 'direct' : 'proxy';
                    setCastMode(nextMode);
                    void startCastToDevice(
                      castingDevice,
                      episode.fileId,
                      `${show.root.name} · ${episode.title}`,
                      castPosRef.current,
                      nextMode,
                      {
                        subtitleFileId: episode.subtitleFileId,
                        fileName: episode.fileName,
                        includeSubtitle: castSubEnabled,
                      }
                    );
                  }}
                  className="rounded-lg bg-white/15 hover:bg-white/25 px-2.5 py-1 text-white cursor-pointer"
                >
                  切到{castMode === 'proxy' ? '电视直连' : '手机加速中转'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* DLNA 投屏设备选择弹窗 */}
      {castModalOpen && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.65)' }}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) setCastModalOpen(false);
          }}
        >
          <div
            className="w-full max-w-md max-h-[85vh] flex flex-col rounded-[24px] border border-white/20 p-4 md:p-5 text-white shadow-2xl backdrop-blur-xl gap-3"
            style={{ backgroundColor: 'rgba(15, 24, 38, 0.96)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 flex items-center justify-between gap-2 pb-1 border-b border-white/10">
              <div className="flex items-center gap-2">
                <Cast className="h-4 w-4 text-sky-300" />
                <span className="text-sm font-extrabold">投屏到局域网电视 / 投影仪</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={castScanning}
                  onClick={() => void scanCastDevices()}
                  className="rounded-lg bg-white/15 hover:bg-white/25 px-2.5 py-1 text-[11px] font-extrabold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${castScanning ? 'animate-spin' : ''}`} />
                  <span>{castScanning ? '搜索中' : '重新搜索'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCastModalOpen(false)}
                  className="rounded-lg bg-white/15 hover:bg-white/25 p-1 text-white cursor-pointer"
                  aria-label="关闭投屏列表"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {!isDesktop && (
              <div className="flex items-center justify-between gap-2 rounded-xl bg-white/8 border border-white/10 px-3 py-2 text-[11px]">
                <span className="font-bold text-white/80">推送方式</span>
                <div className="inline-flex rounded-lg bg-black/35 p-0.5 gap-0.5">
                  <button
                    type="button"
                    onClick={() => setCastMode('proxy')}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-extrabold cursor-pointer ${
                      castMode === 'proxy' ? 'bg-white text-[#18222F]' : 'text-white/80 hover:bg-white/10'
                    }`}
                  >
                    手机加速中转
                  </button>
                  <button
                    type="button"
                    onClick={() => setCastMode('direct')}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-extrabold cursor-pointer ${
                      castMode === 'direct' ? 'bg-white text-[#18222F]' : 'text-white/80 hover:bg-white/10'
                    }`}
                  >
                    电视直连
                  </button>
                </div>
              </div>
            )}

            {castError && (
              <div className="rounded-xl border border-red-400/35 bg-red-500/15 px-3 py-2 text-xs font-bold text-red-200">
                {castError}
              </div>
            )}

            <div className="flex-1 overflow-y-auto overscroll-contain space-y-2 min-h-[120px] max-h-[45vh] pr-0.5">
              {castScanning && castDevices.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 gap-2 text-white/75">
                  <Loader2 className="h-6 w-6 animate-spin text-sky-300" />
                  <span className="text-xs font-bold">正在扫描同一 Wi-Fi 下的 DLNA 电视/投影仪…</span>
                </div>
              ) : castDevices.length === 0 ? (
                <div className="rounded-2xl border border-white/10 bg-white/5 p-4 text-center space-y-1.5">
                  <div className="text-xs font-extrabold text-white/90">暂未发现可投屏设备</div>
                  <div className="text-[11px] leading-relaxed text-white/65">
                    请确认本机{castLanIp ? `（${castLanIp}）` : ''}与电视/投影仪连接在同一 Wi-Fi，并在电视端打开「DLNA 投屏 / 无线投屏 / 乐播投屏」后点击右上角「重新搜索」。
                  </div>
                </div>
              ) : (
                castDevices.map((dev) => {
                  const active = castingDevice?.id === dev.id;
                  return (
                    <button
                      key={dev.id}
                      type="button"
                      disabled={castBusy}
                      onClick={() => {
                        const startAt = castingDevice ? castPosRef.current : getEffectiveTime() || currentTime;
                        void startCastToDevice(
                          dev,
                          episode.fileId,
                          `${show.root.name} · ${episode.title}`,
                          startAt
                        );
                      }}
                      className={`w-full flex items-center justify-between gap-3 rounded-2xl border px-3.5 py-3 text-left transition-all cursor-pointer disabled:opacity-60 ${
                        active
                          ? 'border-sky-400 bg-sky-500/20'
                          : 'border-white/15 bg-white/8 hover:bg-white/15'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/12 text-sky-300">
                          <Tv className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-white truncate">{dev.name}</div>
                          <div className="text-[10px] font-bold text-white/60 truncate">
                            {dev.manufacturer ? `${dev.manufacturer} · ` : ''}
                            {dev.host}
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 rounded-full bg-white/15 px-2.5 py-1 text-[10px] font-extrabold text-white">
                        {castBusy ? '连接中…' : active ? '重推' : '投屏'}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="text-[10px] font-bold text-white/55 leading-relaxed">
              支持小米、当贝、极米、坚果、海信、TCL、索尼、乐播投屏等主流 DLNA 接收端。
            </div>
          </div>
        </div>
      )}

      {/* 右侧分季选集抽屉（80% 透明背景，点击非选集区域即关闭） */}
      {drawerOpen && drawerSeason && (
        <div
          className="absolute inset-0 z-40 bg-transparent"
          onPointerDown={(e) => {
            e.stopPropagation();
          }}
          onPointerUp={(e) => {
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) {
              setDrawerOpen(false);
            }
          }}
        >
          <div
            data-tv-modal="true"
            className="absolute inset-y-0 right-0 w-80 md:w-96 max-w-[88vw] border-l border-white/20 p-3.5 flex flex-col gap-2.5 text-white"
            style={{
              backgroundColor: 'rgba(18, 12, 10, 0.20)',
              textShadow: '0 1px 3px rgba(0, 0, 0, 0.85)',
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 flex items-center justify-between gap-2 pb-1 border-b border-white/10">
              <div className="min-w-0">
                <div className="text-xs font-extrabold truncate">
                  {showDisplayTitle || show.root.name} · 选集
                </div>
                <div className="text-[10px] font-bold text-white/85">
                  当前：{loc.season.label} 第 {loc.index + 1} 集（共 {show.episodeCount} 集）
                </div>
              </div>
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => setDrawerOpen(false)}
                className="rounded-lg border border-white/20 px-2.5 py-1 text-xs font-bold shrink-0 cursor-pointer"
                style={{ backgroundColor: 'rgba(0, 0, 0, 0.30)' }}
              >
                关闭
              </button>
            </div>

            {/* 季分类切换栏（多季支持横向拖拽、滚轮、左右翻页箭头与触摸滑动） */}
            {show.seasons.length > 1 && (
              <HorizontalScrollRow
                isTv={isTv}
                compactArrows
                className="relative flex items-center gap-1.5 overflow-x-auto pb-1.5 no-scrollbar shrink-0 touch-pan-x"
              >
                {show.seasons.map((s) => {
                  const selected = s.key === drawerSeason.key;
                  const isPlayingSeason = s.key === loc.season.key;
                  return (
                    <button
                      key={s.key}
                      ref={selected ? activeSeasonTabRef : undefined}
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => setDrawerSeasonKey(s.key)}
                      className={`shrink-0 inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-extrabold transition-all cursor-pointer border ${
                        selected
                          ? 'border-white text-[#18222F] shadow-sm'
                          : 'border-white/20 text-white/90'
                      }`}
                      style={{
                        backgroundColor: selected ? 'rgba(255, 255, 255, 0.92)' : 'rgba(0, 0, 0, 0.28)',
                        textShadow: selected ? 'none' : undefined,
                      }}
                    >
                      {isPlayingSeason && (
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${selected ? 'bg-[#18222F]' : 'bg-white'}`}
                        />
                      )}
                      <span>{s.label}</span>
                      <span className="text-[10px] opacity-85 tabular-nums">{s.episodes.length}</span>
                    </button>
                  );
                })}
              </HorizontalScrollRow>
            )}

            {/* 该季剧集列表 */}
            <div className="flex-1 overflow-y-auto overscroll-contain space-y-1.5 pr-1 touch-pan-y">
              {drawerSeason.episodes.map((ep, idx) => {
                const active = ep.fileId === episode.fileId;
                const prog = progressMap[ep.fileId];
                const otherFam =
                  familyMembers.length > 0 ? getOtherFamilyStatusForEpisode(familyMembers, ep.fileId) : null;
                const epRevs = getEpisodeReviews(familySocial, ep.fileId);
                const epStar = epRevs.reduce((m, r) => Math.max(m, r.rating || 0), 0);
                return (
                  <button
                    key={ep.fileId}
                    ref={active ? activeEpBtnRef : undefined}
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => {
                      persistProgress(true);
                      setCurSeasonKey(drawerSeason.key);
                      setCurFileId(ep.fileId);
                      setDrawerOpen(false);
                    }}
                    className={`w-full rounded-xl px-3 py-2 text-left transition-all cursor-pointer border ${
                      active
                        ? 'border-white text-white font-extrabold'
                        : 'border-white/15 text-white/95 font-bold'
                    }`}
                    style={{
                      backgroundColor: active ? 'rgba(255, 255, 255, 0.28)' : 'rgba(0, 0, 0, 0.28)',
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs line-clamp-2 leading-snug">
                        {idx + 1}、{ep.title}
                      </div>
                      {active && (
                        <span
                          className="shrink-0 rounded-md px-1.5 py-0.5 text-[9px] font-extrabold text-[#18222F]"
                          style={{ backgroundColor: 'rgba(255, 255, 255, 0.90)', textShadow: 'none' }}
                        >
                          播放中
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] opacity-90 tabular-nums">
                      {ep.date && <span>{ep.date}</span>}
                      {prog?.finished ? (
                        <span className="text-[#8CE6B4]">已看完</span>
                      ) : prog && prog.position >= 5 ? (
                        <span className="text-white/85">看到 {formatDuration(prog.position)}</span>
                      ) : null}
                      {otherFam && otherFam.watchedBy.length > 0 && (
                        <span className="inline-flex items-center gap-0.5 text-indigo-200">
                          <Eye className="h-2.5 w-2.5" />
                          {otherFam.watchedBy[0]}已看
                        </span>
                      )}
                      {epStar > 0 && (
                        <span className="inline-flex items-center gap-0.5 text-amber-300">
                          <Star className="h-2.5 w-2.5 fill-current" />
                          {epStar}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 💬 高能名场面 & 私人弹幕弹窗（遥控器一键打卡 + 手机/桌面打字吐槽 + 一键空降名场面） */}
      {momentsModalOpen && (
        <div
          data-tv-modal="true"
          className="absolute inset-0 z-50 flex items-center justify-center p-3 sm:p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.68)' }}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) closeMomentsModal(true);
          }}
        >
          <div
            className="w-full max-w-lg max-h-[86vh] flex flex-col rounded-[26px] border border-white/25 p-4 sm:p-5 text-white shadow-2xl backdrop-blur-xl gap-3.5 overflow-hidden"
            style={{ backgroundColor: 'rgba(15, 24, 38, 0.96)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 flex items-center justify-between gap-2 pb-1 border-b border-white/10">
              <div className="flex items-center gap-2 min-w-0">
                <MessageSquarePlus className="h-4 w-4 text-amber-300 shrink-0" />
                <div className="min-w-0">
                  <div className="text-sm sm:text-base font-extrabold truncate">
                    高能名场面 &amp; 私人弹幕
                  </div>
                  <div className="text-[11px] font-bold text-amber-200 tabular-nums">
                    当前时间点：{formatDuration(momentDraftTime)}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => setDanmakuEnabled((v) => !v)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-extrabold border cursor-pointer ${
                    danmakuEnabled
                      ? 'bg-emerald-500/25 border-emerald-400/50 text-emerald-200'
                      : 'bg-white/10 border-white/15 text-white/65'
                  }`}
                >
                  弹幕：{danmakuEnabled ? '开' : '关'}
                </button>
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => closeMomentsModal(true)}
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-white/12 hover:bg-white/22 text-white cursor-pointer"
                  aria-label="关闭"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain space-y-3.5 pr-0.5">
              {/* 一键快捷高能打卡（遥控器点一下即可发弹幕） */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-white/70">
                  一键在 {formatDuration(momentDraftTime)} 留一条高能吐槽：
                </div>
                <div data-tv-row="true" className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {PRESET_MOMENT_STAMPS.map((s) => (
                    <button
                      key={s.label}
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => submitMoment(s.text, s.tag)}
                      className="rounded-xl border border-amber-300/30 bg-amber-400/12 hover:bg-amber-400/25 px-2.5 py-2 text-[11px] font-extrabold text-amber-100 text-center cursor-pointer transition-colors truncate"
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* 自定义短吐槽输入框 */}
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  maxLength={60}
                  value={momentDraftText}
                  onChange={(e) => setMomentDraftText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && momentDraftText.trim()) {
                      e.preventDefault();
                      submitMoment(momentDraftText, '吐槽');
                    }
                  }}
                  placeholder="或者写一句专属吐槽（家人看到这秒就会飘过）…"
                  className="flex-1 min-w-0 rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-xs font-medium text-white placeholder:text-white/45 outline-none focus:border-white"
                />
                <button
                  type="button"
                  data-tv-focusable="true"
                  disabled={!momentDraftText.trim()}
                  onClick={() => submitMoment(momentDraftText, '吐槽')}
                  className="bistro-btn-primary shrink-0 px-3.5 py-2 text-xs font-extrabold inline-flex items-center gap-1 disabled:opacity-45"
                >
                  <Send className="h-3.5 w-3.5" />
                  发送
                </button>
              </div>

              {/* 本集名场面空降列表 */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-bold text-white/70">
                  <span>本集名场面空降（共 {episodeMoments.length} 条）</span>
                  {episodeMoments.length > 0 && <span>点击直接跳到那一秒</span>}
                </div>
                {episodeMoments.length === 0 ? (
                  <div className="rounded-2xl border border-white/10 bg-white/5 p-4 text-center text-xs font-bold text-white/60">
                    本集还没有名场面标记，快做第一个发高能弹幕的人吧！
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {episodeMoments.map((m) => {
                      const isMine = m.authorKey === accountSession?.usernameKey;
                      return (
                        <div
                          key={m.id}
                          className="flex items-center gap-2 rounded-xl border border-white/12 bg-white/7 px-3 py-2"
                        >
                          <button
                            type="button"
                            data-tv-focusable="true"
                            onClick={() => jumpToMoment(m)}
                            className="flex-1 min-w-0 text-left cursor-pointer space-y-0.5"
                          >
                            <div className="flex items-center gap-1.5 text-[11px] font-extrabold">
                              <span className="rounded bg-amber-400/25 px-1.5 py-0.5 text-amber-200 tabular-nums">
                                ▶ {formatDuration(m.timeSec)}
                              </span>
                              <span className="text-white/80">{m.author}</span>
                              {m.tag && (
                                <span className="rounded bg-white/12 px-1.5 py-0.5 text-[10px] text-white/80">
                                  {m.tag}
                                </span>
                              )}
                            </div>
                            <div className="text-xs font-bold text-white truncate">{m.text}</div>
                          </button>
                          {isMine && (
                            <button
                              type="button"
                              data-tv-focusable="true"
                              onClick={() => deleteEpisodeMoment(m.id)}
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/10 hover:bg-rose-500/35 text-white/75 hover:text-rose-100 cursor-pointer"
                              aria-label="删除这条吐槽"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 🏆 神回收藏与打分弹窗 */}
      <EpisodeReviewModal
        open={reviewModalOpen}
        onClose={() => setReviewModalOpen(false)}
        fileId={episode.fileId}
        rootId={curRootId}
        seasonKey={loc.season.key}
        episodeTitle={`${loc.index + 1}、${episode.title}`}
        showTitle={showDisplayTitle || show.root.name}
      />

      {/* 🌙 睡前神器：睡眠定时设置弹窗 */}
      {sleepModalOpen && (
        <div
          data-tv-modal="true"
          className="absolute inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.65)' }}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) setSleepModalOpen(false);
          }}
        >
          <div
            className="w-full max-w-sm rounded-[26px] border border-white/25 p-5 text-white shadow-2xl space-y-3.5 backdrop-blur-xl"
            style={{ backgroundColor: 'rgba(16, 26, 40, 0.96)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 flex items-center justify-between gap-2 pb-1 border-b border-white/10">
              <div className="flex items-center gap-2">
                <Moon className="h-4 w-4 text-indigo-300" />
                <span className="text-base font-extrabold">睡前定时停止</span>
              </div>
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => setSleepModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white/12 hover:bg-white/22 text-white cursor-pointer"
                aria-label="关闭"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="text-[11px] font-bold text-white/65 leading-relaxed">
              到点自动暂停、保存进度并允许息屏，睡着了也不怕通宵连播刷乱进度条。
            </div>

            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => applySleepTimer('episode_end')}
              className={`w-full rounded-2xl border px-4 py-3 text-sm font-extrabold cursor-pointer transition-colors ${
                sleepMode === 'episode_end'
                  ? 'bg-indigo-400 text-[#121C29] border-indigo-200'
                  : 'bg-white/10 text-white border-white/18 hover:bg-white/18'
              }`}
            >
              🌙 播完本集自动停止
            </button>

            <div data-tv-row="true" className="grid grid-cols-3 gap-2">
              {SLEEP_PRESETS.map((mins) => (
                <button
                  key={mins}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => applySleepTimer(mins)}
                  className="rounded-xl border border-white/18 bg-white/10 hover:bg-white/20 py-2.5 text-xs font-extrabold text-white cursor-pointer tabular-nums"
                >
                  {mins} 分钟
                </button>
              ))}
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => applySleepTimer('off')}
                className={`rounded-xl border py-2.5 text-xs font-extrabold cursor-pointer ${
                  sleepMode === 'off'
                    ? 'border-white/40 bg-white/20 text-white'
                    : 'border-rose-300/35 bg-rose-500/15 text-rose-100 hover:bg-rose-500/25'
                }`}
              >
                关闭定时
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 🌙 睡眠定时到点触发后的晚安安眠遮罩 */}
      {sleepTriggeredMsg && (
        <div
          data-tv-modal="true"
          className="absolute inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(6, 10, 18, 0.86)' }}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
        >
          <div
            className="w-full max-w-sm rounded-[26px] border border-indigo-300/35 p-6 text-center text-white shadow-2xl space-y-4 backdrop-blur-xl"
            style={{ backgroundColor: 'rgba(14, 22, 36, 0.96)' }}
          >
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-indigo-400/20 border border-indigo-300/40 text-indigo-200">
              <Moon className="h-7 w-7" />
            </div>
            <div className="space-y-1.5">
              <div className="text-base font-extrabold text-white">晚安 · 定时暂停</div>
              <div className="text-xs font-bold text-white/75 leading-relaxed">{sleepTriggeredMsg}</div>
            </div>
            <div data-tv-row="true" className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => {
                  setSleepTriggeredMsg('');
                  if (isNativeCloud()) {
                    void Cloud189.setKeepScreenOn({ on: true }).catch(() => {});
                  }
                  doPlay();
                }}
                className="bistro-btn-primary py-2.5 text-xs font-extrabold"
              >
                继续再看一会
              </button>
              <button
                type="button"
                data-tv-focusable="true"
                onClick={forceExitPlayer}
                className="bistro-btn-soft py-2.5 text-xs font-extrabold text-white"
              >
                退出播放
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 本集播完后的快捷评星收藏神回卡片（非自动连播时出现） */}
      {endedOverlayOpen && !sleepTriggeredMsg && (
        <div
          data-tv-modal="true"
          className="absolute inset-0 z-40 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(8, 14, 24, 0.78)' }}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
        >
          <div
            className="w-full max-w-sm rounded-[26px] border border-white/25 p-5 text-center text-white shadow-2xl space-y-4 backdrop-blur-xl"
            style={{ backgroundColor: 'rgba(16, 26, 40, 0.96)' }}
          >
            <div className="space-y-1">
              <div className="text-base font-extrabold text-white">本集已看完！</div>
              <div className="text-xs font-bold text-white/70 truncate">
                {loc.index + 1}、{episode.title}
              </div>
            </div>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => {
                setEndedOverlayOpen(false);
                setReviewModalOpen(true);
              }}
              className="w-full rounded-2xl border border-amber-300/45 bg-amber-400/18 hover:bg-amber-400/28 py-3 text-sm font-extrabold text-amber-100 inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Award className="h-4 w-4 text-amber-300" />
              <span>给本集打分 · 收藏神回</span>
            </button>
            <div data-tv-row="true" className="grid grid-cols-2 gap-2.5">
              {nextTarget ? (
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => {
                    setEndedOverlayOpen(false);
                    setCurRootId(nextTarget.rootId);
                    setCurSeasonKey(nextTarget.seasonKey);
                    setCurFileId(nextTarget.episode.fileId);
                  }}
                  className="bistro-btn-primary py-2.5 text-xs font-extrabold"
                >
                  播放下一集
                </button>
              ) : (
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => {
                    setEndedOverlayOpen(false);
                    doSeek(0);
                    doPlay();
                  }}
                  className="bistro-btn-primary py-2.5 text-xs font-extrabold"
                >
                  重播本集
                </button>
              )}
              <button
                type="button"
                data-tv-focusable="true"
                onClick={forceExitPlayer}
                className="bistro-btn-soft py-2.5 text-xs font-extrabold text-white"
              >
                返回片库
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 📺 四宝电视台选台弹窗 */}
      <TvChannelModal
        open={tvChannelModalOpen}
        onClose={() => setTvChannelModalOpen(false)}
        activeChannelId={activeTvChannelId}
        onSelectChannel={(chId) => switchTvChannel(chId)}
      />

      {/* 投影仪退出播放二次确认弹窗（默认光标停在「确定」） */}
      {exitConfirmOpen && (
        <div
          data-tv-modal="true"
          className="absolute inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.60)' }}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) setExitConfirmOpen(false);
          }}
        >
          <div
            className="w-full max-w-xs rounded-[24px] border border-white/25 p-5 text-center text-white shadow-2xl space-y-4 backdrop-blur-xl"
            style={{ backgroundColor: 'rgba(18, 30, 44, 0.92)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <div className="text-base font-extrabold text-white">退出视频播放？</div>
              <div className="text-xs font-bold text-white/70">当前观看进度已自动保存</div>
            </div>
            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                ref={confirmExitBtnRef}
                type="button"
                data-tv-focusable="true"
                onClick={forceExitPlayer}
                className="rounded-xl bg-white text-[#18222F] py-2.5 text-sm font-extrabold cursor-pointer shadow"
              >
                确定
              </button>
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => setExitConfirmOpen(false)}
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
