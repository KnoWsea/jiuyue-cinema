import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import {
  DEFAULT_SYNC_REPO,
  fetchSharedCloudSession,
  loadAccountSession,
  loadAccountSyncConfig,
  loginCinemaAccount,
  parseAccountSyncInput,
  pushSharedCloudSession,
  registerCinemaAccount,
  saveAccountSession,
  saveAccountSyncConfig,
  syncCinemaUserWithCloud,
  verifyAccountSyncConfig,
} from '../engine/accountSyncService';
import {
  Cloud189,
  SessionExpiredError,
  exportCloudCookies,
  getFileText,
  getUserInfo,
  importCloudCookies,
  isNativeCloud,
  listFolder,
  logout as cloudLogout,
  openLogin as cloudOpenLogin,
  trySilentRenewSession,
  type CloudUser,
} from '../engine/cloud189';
import {
  getCachedEpisodeDuration,
  probeMissingDurationsBatch,
  saveEpisodeDurationsBatch,
} from '../engine/durationCache';
import { idbGet, idbSet } from '../engine/durableStore';
import {
  fetchFamilyMembersProgress,
  generateMomentId,
  loadLocalFamilyProgress,
  loadLocalFamilySocial,
  reviewMapKey,
  saveLocalFamilyProgress,
  saveLocalFamilySocial,
  syncFamilySocialWithCloud,
} from '../engine/familySocialService';
import {
  collectAllLibraryCovers,
  inspectCoversCacheStatus,
  precacheMissingCovers,
  type CoverCacheFailure,
} from '../engine/imageCache';
import { scheduleHotEpisodesWarmup } from '../engine/hotStreamCache';
import {
  DEFAULT_BACKUP_FOLDER_NAME,
  createCachedListFn,
  discoverBackupVideoRoots,
  getShowCategoryLabel,
  scanShow,
  type ListFn,
} from '../engine/library';
import {
  CINEMA_APP_VERSION,
  IS_TV_EDITION,
  applyCinemaUpdate,
  checkCinemaUpdateSilent,
  readClipboardTextSafe,
  type CinemaDownloadProgress,
  type CinemaVersionManifest,
} from '../engine/otaService';
import { loadLocalProgress, mergeProgressMaps, saveLocalProgress } from '../engine/progressService';
import { decodeCinemaInviteCode, extractCinemaInviteFromLocation } from '../engine/shareService';
import { invokeTopModalBackHandler } from '../engine/backHandlerStack';
import { installTvKeyNavigator } from '../engine/tvNavigation';
import {
  buildTvChannelQueue,
  generatePlaylistId,
  getTvChannelMeta,
} from '../engine/discoveryEngine';
import type { RemoteCommandPayload } from '../engine/remoteControlService';
import type {
  CategorySortMode,
  CinemaAuthSession,
  CinemaPrefs,
  CinemaSyncConfig,
  CloudSessionMeta,
  EpisodeMoment,
  EpisodeReview,
  FamilyMemberProgress,
  FamilyPlaylist,
  FamilySocialData,
  LibraryRoot,
  MascotOutfitId,
  PlaybackProgress,
  PlaylistEpisodeRef,
  Route,
  ShowCategory,
  ShowCategoryFilter,
  ShowData,
  TvChannelId,
} from '../types';

const ROOTS_KEY = 'jyc_roots_v1';
const SHOWS_CACHE_KEY = 'jyc_shows_cache_v1';
const LAST_AUTO_SCAN_KEY = 'jyc_last_auto_scan_v1';
const BACKUP_FOLDER_ID_KEY = 'jyc_backup_folder_id_v1';
const PREFS_KEY = 'jyc_prefs_v1';
const CLOUD_SESSION_KEY = 'jyc_cloud_session_v1';
const CLOUD_USER_KEY = 'jyc_cloud_user_v1';
const SHARED_CLOUD_SYNC_STATE_KEY = 'jyc_shared_cloud_sync_v1';
const CLOUD_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 天翼云盘勾选 30 天免登录周期
const AUTO_SCAN_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 冷启动自动全量扫描 6 小时冷却（手动点「刷新」随时立即扫描）
const DURABLE_IDB_KEYS = new Set([ROOTS_KEY, SHOWS_CACHE_KEY]);

interface SharedCloudSyncState {
  lastAppliedAt?: number;
  lastPushedAt?: number;
  lastRejectedAt?: number;
  lastLoggedOutAt?: number;
}

const DEFAULT_PREFS: CinemaPrefs = {
  displayMode: 'auto',
  themeMode: 'system',
  episodeSortDesc: false,
  autoNext: true,
  subtitleSize: 'medium',
  openingSplashEnabled: true,
  openingSplashSound: false,
};

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key: string, value: unknown): void {
  if (DURABLE_IDB_KEYS.has(key)) {
    void idbSet(key, value);
  }
  try {
    if (value === null || value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // localStorage 超过 5 MB 上限时静默降级，由 IndexedDB 永久兜底
  }
}

export interface CoverCacheJobState {
  running: boolean;
  checking: boolean;
  total: number;
  done: number;
  cached: number;
  failed: number;
  failedItems: CoverCacheFailure[];
  allCached: boolean;
}

export type HomeSubTab = 'home' | 'category' | 'series' | 'tv';

export interface HomeReturnModalSnapshot {
  kind: 'universe' | 'playlist' | 'subtitle';
  id?: string;
  query?: string;
  scrollTop?: number;
  focusItemKey?: string;
}

export interface HomeReturnSnapshot {
  scrollY: number;
  searchQuery: string;
  focusKey: string;
  subTab?: HomeSubTab;
  categoryFilter?: ShowCategoryFilter;
  categorySort?: CategorySortMode;
  categoryOnlyUnwatched?: boolean;
  modal?: HomeReturnModalSnapshot | null;
  pendingRestore: boolean;
}

export interface ShowReturnSnapshot {
  rootId: string;
  scrollY: number;
  seasonKey: string;
  epFilter: 'all' | 'unwatched' | 'both_unwatched' | 'god';
  epSearchQuery: string;
  focusFileId?: string;
  momentsOpen?: boolean;
  momentsScrollTop?: number;
  pendingRestore: boolean;
}

interface CinemaContextValue {
  // 环境与路由
  isTv: boolean;
  resolvedTheme: 'light' | 'dark';
  deviceModel: string;
  route: Route;
  navigate: (next: Route) => void;
  goBack: () => boolean;
  switchTab: (tab: 'home' | 'library' | 'mine') => void;
  saveHomeReturnState: (patch: {
    scrollY?: number;
    searchQuery?: string;
    focusKey?: string;
    subTab?: HomeSubTab;
    categoryFilter?: ShowCategoryFilter;
    categorySort?: CategorySortMode;
    categoryOnlyUnwatched?: boolean;
    modal?: HomeReturnModalSnapshot | null;
  }) => void;
  peekHomeReturnState: () => HomeReturnSnapshot | null;
  consumeHomeReturnState: () => void;
  saveShowReturnState: (patch: Omit<ShowReturnSnapshot, 'pendingRestore'>) => void;
  peekShowReturnState: (rootId: string) => ShowReturnSnapshot | null;
  consumeShowReturnState: (rootId: string) => void;

  // 天翼云盘会话与 30 天有效期追踪（支持家庭私有仓加密共享登录态）
  authStatus: 'checking' | 'logged_in' | 'logged_out';
  user: CloudUser | null;
  cloudSession: CloudSessionMeta | null;
  syncingCloudSession: boolean;
  loginCloud: () => Promise<boolean>;
  logoutCloud: () => Promise<void>;
  refreshAuth: (manual?: boolean) => Promise<boolean>;
  pullSharedCloudSessionNow: (manual?: boolean) => Promise<boolean>;
  pushSharedCloudSessionNow: (manual?: boolean) => Promise<boolean>;

  // 用户账号与云端独立进度同步（与老丢丢背诵同库互通）
  syncConfig: CinemaSyncConfig | null;
  accountSession: CinemaAuthSession | null;
  syncingAccount: boolean;
  accountModalOpen: boolean;
  openAccountModal: () => void;
  closeAccountModal: () => void;
  activateSyncByInput: (raw: string) => Promise<CinemaSyncConfig>;
  disconnectSyncConfig: () => void;
  loginAccount: (username: string, password: string, overrideSyncInput?: string) => Promise<void>;
  registerAccount: (username: string, password: string, overrideSyncInput?: string) => Promise<void>;
  logoutAccount: () => void;
  syncAccountNow: (silent?: boolean) => Promise<void>;

  // 片库与刮削数据（自动发现 /我的备份 下全部包含视频的文件夹）
  roots: LibraryRoot[];
  shows: Record<string, ShowData>;
  scanningIds: Record<string, boolean>;
  durationProbeProgress: Record<string, { done: number; total: number } | undefined>;
  discoveringRoots: boolean;
  addRoot: (root: LibraryRoot) => Promise<void>;
  removeRoot: (rootId: string) => void;
  scanRoot: (rootId: string, silent?: boolean) => Promise<void>;
  scanAllRoots: (silent?: boolean) => Promise<void>;
  discoverAndScanBackupRoots: (silent?: boolean) => Promise<void>;

  // 全片库封面后台缓存（跨页面常驻，不阻塞视频点选与播放）
  coverCacheState: CoverCacheJobState;
  startCacheAllCovers: () => Promise<void>;
  dismissCoverCacheFailures: () => void;

  // 播放进度（按账号完全隔离）
  progressMap: Record<string, PlaybackProgress>;
  recordProgress: (entry: PlaybackProgress, flushCloud?: boolean) => void;

  // 家庭互动：高能名场面弹幕 + 神回收藏打分 + 家人追综进度（私有仓零成本同步）
  familySocial: FamilySocialData;
  familyMembers: FamilyMemberProgress[];
  addEpisodeMoment: (input: {
    fileId: string;
    rootId: string;
    seasonKey: string;
    timeSec: number;
    text: string;
    tag?: string;
  }) => EpisodeMoment | null;
  deleteEpisodeMoment: (momentId: string) => void;
  saveEpisodeReview: (input: {
    fileId: string;
    rootId: string;
    seasonKey: string;
    rating: number;
    tags: string[];
    note?: string;
  }) => void;
  createFamilyPlaylist: (input: { name: string; emoji?: string; description?: string; firstItem?: PlaylistEpisodeRef }) => FamilyPlaylist | null;
  deleteFamilyPlaylist: (playlistId: string) => void;
  toggleEpisodeInPlaylist: (playlistId: string, ref: PlaylistEpisodeRef) => boolean;
  setEquippedMascotOutfit: (outfitId: MascotOutfitId) => void;
  setShowCategoryOverride: (rootId: string, category: ShowCategory | null) => void;
  openTvChannel: (channelId: TvChannelId) => void;
  openPlaylistPlayback: (title: string, items: PlaylistEpisodeRef[], startIndex?: number) => void;
  syncFamilyDataNow: (force?: boolean) => Promise<void>;

  // 偏好与邀请导入
  prefs: CinemaPrefs;
  updatePrefs: (patch: Partial<CinemaPrefs>) => void;
  applyInviteCode: (raw: string) => Promise<boolean>;

  // OTA 热更新（对齐背诵 & 小厨房）
  availableUpdate: CinemaVersionManifest | null;
  updateNeedsApk: boolean;
  showUpdateBanner: boolean;
  checkingUpdate: boolean;
  updatingApp: boolean;
  updateProgress: CinemaDownloadProgress | null;
  checkForUpdate: (manual?: boolean) => Promise<void>;
  applyUpdateNow: () => Promise<void>;
  dismissUpdateBanner: () => void;

  // Toast
  toastMessage: string;
  showToast: (msg: string) => void;
}

const CinemaContext = createContext<CinemaContextValue | null>(null);

export const CinemaProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [detectedTv, setDetectedTv] = useState(false);
  const [deviceModel, setDeviceModel] = useState('');
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return true;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  const [prefs, setPrefs] = useState<CinemaPrefs>(() => ({
    ...DEFAULT_PREFS,
    ...loadJson<Partial<CinemaPrefs>>(PREFS_KEY, {}),
  }));

  const [routeStack, setRouteStack] = useState<Route[]>([{ name: 'home' }]);
  const route = routeStack[routeStack.length - 1];
  const routeStackRef = useRef(routeStack);
  routeStackRef.current = routeStack;
  const homeReturnRef = useRef<HomeReturnSnapshot | null>(null);
  const showReturnMapRef = useRef<Record<string, ShowReturnSnapshot>>({});

  // 天翼云盘状态 + 30天有效期元数据（本地已有未过期 30 天会话时乐观秒显缓存片库，后台静默校验）
  const [authStatus, setAuthStatus] = useState<'checking' | 'logged_in' | 'logged_out'>(() => {
    if (!isNativeCloud()) return 'logged_out';
    const sess = loadJson<CloudSessionMeta | null>(CLOUD_SESSION_KEY, null);
    return sess && sess.expiresAt > Date.now() ? 'logged_in' : 'checking';
  });
  const authStatusRef = useRef(authStatus);
  authStatusRef.current = authStatus;
  const [user, setUser] = useState<CloudUser | null>(() => loadJson<CloudUser | null>(CLOUD_USER_KEY, null));
  const userRef = useRef(user);
  userRef.current = user;
  const [cloudSession, setCloudSession] = useState<CloudSessionMeta | null>(() =>
    loadJson<CloudSessionMeta | null>(CLOUD_SESSION_KEY, null)
  );
  const cloudSessionRef = useRef(cloudSession);
  cloudSessionRef.current = cloudSession;
  const [syncingCloudSession, setSyncingCloudSession] = useState(false);
  const cloudSessionSyncInFlightRef = useRef(false);

  // 用户账号与云同步状态
  const [syncConfig, setSyncConfig] = useState<CinemaSyncConfig | null>(() => loadAccountSyncConfig());
  const syncCfgRef = useRef(syncConfig);
  syncCfgRef.current = syncConfig;

  const [accountSession, setAccountSession] = useState<CinemaAuthSession | null>(() => loadAccountSession());
  const accountSessionRef = useRef(accountSession);
  accountSessionRef.current = accountSession;

  const [syncingAccount, setSyncingAccount] = useState(false);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const syncingAccountRef = useRef(false);
  const pendingResyncRef = useRef(false);
  const lastAccountSyncTriggerRef = useRef(0);
  const syncAccountNowRef = useRef<(silent?: boolean) => Promise<void>>(async () => {});
  const pushTimerRef = useRef<number | null>(null);

  const [roots, setRoots] = useState<LibraryRoot[]>(() => loadJson<LibraryRoot[]>(ROOTS_KEY, []));
  const [shows, setShows] = useState<Record<string, ShowData>>(() => loadJson<Record<string, ShowData>>(SHOWS_CACHE_KEY, {}));
  const showsRef = useRef(shows);
  showsRef.current = shows;
  const [scanningIds, setScanningIds] = useState<Record<string, boolean>>({});
  const [durationProbeProgress, setDurationProbeProgress] = useState<
    Record<string, { done: number; total: number } | undefined>
  >({});
  const [discoveringRoots, setDiscoveringRoots] = useState(false);
  const rootsRef = useRef(roots);
  rootsRef.current = roots;
  const discoverInFlightRef = useRef<Promise<void> | null>(null);
  const showsPersistTimerRef = useRef<number | null>(null);

  const [coverCacheState, setCoverCacheState] = useState<CoverCacheJobState>({
    running: false,
    checking: false,
    total: 0,
    done: 0,
    cached: 0,
    failed: 0,
    failedItems: [],
    allCached: false,
  });
  const coverCacheRunningRef = useRef(false);
  const coverInspectSignalRef = useRef<{ cancelled: boolean } | null>(null);

  // 按当前登录用户加载专属播放进度桶（未登录则用本机访客桶）
  const [progressMap, setProgressMap] = useState<Record<string, PlaybackProgress>>(() =>
    loadLocalProgress(loadAccountSession()?.usernameKey)
  );
  const progressRef = useRef(progressMap);
  progressRef.current = progressMap;

  // 家庭共享互动（高能名场面/私人弹幕 + 神回收藏打分 + 其他家人观影进度）
  const [familySocial, setFamilySocial] = useState<FamilySocialData>(() => loadLocalFamilySocial());
  const familySocialRef = useRef(familySocial);
  familySocialRef.current = familySocial;

  const [familyMembers, setFamilyMembers] = useState<FamilyMemberProgress[]>(() => {
    const selfKey = loadAccountSession()?.usernameKey;
    return loadLocalFamilyProgress().filter((m) => m.usernameKey !== selfKey);
  });
  const familySyncInFlightRef = useRef(false);
  const lastFamilySyncAtRef = useRef(0);

  const [availableUpdate, setAvailableUpdate] = useState<CinemaVersionManifest | null>(null);
  const [updateNeedsApk, setUpdateNeedsApk] = useState(false);
  const [showUpdateBanner, setShowUpdateBanner] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<CinemaDownloadProgress | null>(null);
  const checkingUpdateRef = useRef(false);
  const lastUpdateCheckRef = useRef(0);
  const dismissedUpdateVerRef = useRef('');

  const [toastMessage, setToastMessage] = useState('');
  const toastTimerRef = useRef<number | null>(null);
  const appliedInviteRef = useRef('');
  const manualLogoutThisSessionRef = useRef(false);
  const autoCloudPullAttemptedCfgRef = useRef<string>('');

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMessage(''), 2800);
  }, []);

  const updateCloudSession = useCallback((meta: CloudSessionMeta | null) => {
    setCloudSession(meta);
    cloudSessionRef.current = meta;
    saveJson(CLOUD_SESSION_KEY, meta);
  }, []);

  const pushSharedCloudSessionInternal = useCallback(
    async (
      cfg: CinemaSyncConfig,
      opts: { forceOverwrite?: boolean; manual?: boolean; userHint?: string } = {}
    ): Promise<boolean> => {
      if (!isNativeCloud()) return false;
      const { forceOverwrite = false, manual = false, userHint } = opts;
      if (cloudSessionSyncInFlightRef.current && !forceOverwrite) return false;
      cloudSessionSyncInFlightRef.current = true;
      if (manual) setSyncingCloudSession(true);
      try {
        const cookies = await exportCloudCookies();
        if (!cookies.length) {
          if (manual) showToast('未能读取可共享的云盘凭证，请先升级最新版安装包后重试');
          return false;
        }
        const now = Date.now();
        const cur = cloudSessionRef.current;
        const loggedInAt = cur?.loggedInAt || now;
        const expiresAt = cur?.expiresAt || now + CLOUD_SESSION_TTL_MS;
        const accountHint = userHint || userRef.current?.nickname || userRef.current?.loginName || '';

        const res = await pushSharedCloudSession(cfg, {
          cookies,
          loggedInAt,
          expiresAt,
          accountHint,
          forceOverwrite,
        });
        if (res.ok) {
          const st = loadJson<SharedCloudSyncState>(SHARED_CLOUD_SYNC_STATE_KEY, {});
          saveJson(SHARED_CLOUD_SYNC_STATE_KEY, {
            ...st,
            lastPushedAt: res.updatedAt,
            lastAppliedAt: res.updatedAt,
            lastLoggedOutAt: undefined,
            lastRejectedAt: undefined,
          });
          if (cloudSessionRef.current) {
            updateCloudSession({ ...cloudSessionRef.current, syncedAt: res.updatedAt });
          }
          if (manual) showToast('已加密同步天翼云盘登录态至家庭共享，其余设备打开即可免登');
          return true;
        }
        if (manual) {
          showToast(res.skippedReason === 'remote_newer' ? '云端已有更新的家庭共享登录态' : '暂无需重复上传');
        }
        return false;
      } catch (err) {
        if (manual) showToast(err instanceof Error ? err.message : '上传共享登录态失败');
        return false;
      } finally {
        cloudSessionSyncInFlightRef.current = false;
        if (manual) setSyncingCloudSession(false);
      }
    },
    [showToast, updateCloudSession]
  );

  const tryAdoptSharedCloudSession = useCallback(
    async (cfg: CinemaSyncConfig, opts: { manual?: boolean } = {}): Promise<boolean> => {
      if (!isNativeCloud()) return false;
      const { manual = false } = opts;
      if (cloudSessionSyncInFlightRef.current) return false;
      cloudSessionSyncInFlightRef.current = true;
      setSyncingCloudSession(true);
      try {
        const remote = await fetchSharedCloudSession(cfg);
        if (!remote || !remote.cookies.length) {
          if (manual) showToast('家庭同步库中暂无共享的天翼云盘登录态，请先在任意一端登录');
          return false;
        }
        const st = loadJson<SharedCloudSyncState>(SHARED_CLOUD_SYNC_STATE_KEY, {});
        if (!manual) {
          if (manualLogoutThisSessionRef.current) return false;
          // 仅在 15 分钟内对同一份已确认失效的远端凭证做短退避，绝不永久锁死自动拉取
          const rejectedRecent =
            Boolean(st.lastRejectedAt && remote.updatedAt <= st.lastRejectedAt) &&
            Boolean(st.lastRejectedAt && Date.now() - st.lastRejectedAt < 15 * 60 * 1000);
          if (rejectedRecent) return false;
        }

        const imported = await importCloudCookies(remote.cookies, true);
        if (imported <= 0) {
          if (manual) showToast('当前安装包版本暂不支持导入共享登录态，请先升级最新版');
          return false;
        }

        // 若携带 30 天 SSON，先在后台静默走一次官方 SSO，为当前设备 IP 签发全新的 COOKIE_LOGIN_USER
        if (remote.hasSson) {
          await trySilentRenewSession().catch(() => false);
        }

        const verifyImported = async (): Promise<CloudUser> => {
          try {
            return await getUserInfo();
          } catch (firstErr) {
            // 刚导入 Cookie / App 冷启动网络就绪偶有 300~600ms 延迟，补校验一次
            await new Promise((r) => window.setTimeout(r, 600));
            return getUserInfo().catch(() => {
              throw firstErr;
            });
          }
        };

        try {
          const info = await verifyImported();
          const now = Date.now();
          manualLogoutThisSessionRef.current = false;
          setUser(info);
          saveJson(CLOUD_USER_KEY, info);
          setAuthStatus('logged_in');
          updateCloudSession({
            loggedInAt: remote.loggedInAt || now,
            expiresAt: remote.expiresAt || now + CLOUD_SESSION_TTL_MS,
            lastVerifiedAt: now,
            estimated: false,
            syncedAt: remote.updatedAt,
            syncedFromDevice: remote.sourceDevice,
          });
          saveJson(SHARED_CLOUD_SYNC_STATE_KEY, {
            ...st,
            lastAppliedAt: remote.updatedAt,
            lastRejectedAt: undefined,
            lastLoggedOutAt: undefined,
          });
          showToast(`已自动同步家庭云盘登录态（来自 ${remote.sourceDevice}）`);
          return true;
        } catch (verifyErr) {
          // 仅在明确会话过期时做短退避标记；普通网络抖动不写入 lastRejectedAt，下次启动/切回前台会自动重试
          if (verifyErr instanceof SessionExpiredError) {
            saveJson(SHARED_CLOUD_SYNC_STATE_KEY, {
              ...st,
              lastRejectedAt: Date.now(),
            });
            await cloudLogout().catch(() => {});
          }
          if (manual) {
            showToast(
              verifyErr instanceof SessionExpiredError
                ? '家庭共享的云盘登录态已过期，请在任意一端重新登录天翼云盘'
                : '同步云盘登录态时网络波动，请稍后重试'
            );
          }
          return false;
        }
      } catch (err) {
        if (manual) showToast(err instanceof Error ? err.message : '拉取家庭云盘登录态失败');
        return false;
      } finally {
        cloudSessionSyncInFlightRef.current = false;
        setSyncingCloudSession(false);
      }
    },
    [showToast, updateCloudSession]
  );

  const isTv = useMemo(() => IS_TV_EDITION || detectedTv, [detectedTv]);
  const themeMode = prefs.themeMode || 'system';
  const resolvedTheme: 'light' | 'dark' =
    themeMode === 'light'
      ? 'light'
      : themeMode === 'dark'
        ? 'dark'
        : isTv
          ? 'dark'
          : systemPrefersDark
            ? 'dark'
            : 'light';

  // 实时监听手机/系统深浅色模式切换（含切后台改系统主题再切回 App 的即时同步）
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const syncSystem = () => setSystemPrefersDark(mq.matches);
    syncSystem();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', syncSystem);
    } else if (typeof mq.addListener === 'function') {
      mq.addListener(syncSystem);
    }
    const onResume = () => syncSystem();
    window.addEventListener('jyc-app-resume', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      if (typeof mq.removeEventListener === 'function') {
        mq.removeEventListener('change', syncSystem);
      } else if (typeof mq.removeListener === 'function') {
        mq.removeListener(syncSystem);
      }
      window.removeEventListener('jyc-app-resume', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, []);

  // 应用白天/深夜主题类并同步手机顶部状态栏颜色与图标反色
  useEffect(() => {
    const isLight = resolvedTheme === 'light';
    document.documentElement.classList.toggle('theme-light', isLight);
    document.documentElement.style.colorScheme = resolvedTheme;

    const topIsDark = !isLight || route.name === 'player' || route.name === 'show';
    const barHex = topIsDark ? '#101A26' : '#F5F2EC';
    const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (metaTheme) metaTheme.content = barHex;

    if (Capacitor.isNativePlatform()) {
      StatusBar.setBackgroundColor({ color: barHex }).catch(() => {});
      StatusBar.setStyle({ style: topIsDark ? Style.Dark : Style.Light }).catch(() => {});
    }
  }, [resolvedTheme, route.name]);

  // TV 模式下每次切换路由自动聚焦第一个可聚焦控件（若返回首页且有待恢复的点击卡片，交给 HomePage 精准定位）
  useEffect(() => {
    if (!isTv || route.name === 'player') return;
    if (route.name === 'home' && homeReturnRef.current?.pendingRestore) return;
    const t = window.setTimeout(() => {
      const first = document.querySelector<HTMLElement>('[data-tv-focusable="true"]');
      if (first) first.focus({ preventScroll: true });
    }, 120);
    return () => window.clearTimeout(t);
  }, [isTv, route]);

  useEffect(() => {
    document.documentElement.classList.toggle('tv-mode', isTv);
  }, [isTv]);

  useEffect(() => {
    if (isNativeCloud()) {
      Cloud189.getEnv()
        .then((env) => {
          setDeviceModel(env.model || '');
          const autoTv = !env.isDesktop && (Boolean(env.isTv) || (!env.hasTouch && env.widthPx >= 960));
          setDetectedTv(autoTv);
        })
        .catch(() => {});
    } else if (typeof window !== 'undefined') {
      const coarse = window.matchMedia?.('(pointer: coarse)')?.matches;
      setDetectedTv(!coarse && window.innerWidth >= 1024);
    }
  }, []);

  const saveHomeReturnState = useCallback(
    (patch: {
      scrollY?: number;
      searchQuery?: string;
      focusKey?: string;
      subTab?: HomeSubTab;
      categoryFilter?: ShowCategoryFilter;
      categorySort?: CategorySortMode;
      categoryOnlyUnwatched?: boolean;
      modal?: HomeReturnModalSnapshot | null;
    }) => {
      const sy =
        typeof patch.scrollY === 'number'
          ? patch.scrollY
          : Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0, document.body.scrollTop || 0);
      homeReturnRef.current = {
        scrollY: Math.max(0, sy),
        searchQuery: patch.searchQuery ?? homeReturnRef.current?.searchQuery ?? '',
        focusKey: patch.focusKey ?? homeReturnRef.current?.focusKey ?? '',
        subTab: patch.subTab ?? homeReturnRef.current?.subTab ?? 'home',
        categoryFilter: patch.categoryFilter ?? homeReturnRef.current?.categoryFilter ?? 'all',
        categorySort: patch.categorySort ?? homeReturnRef.current?.categorySort ?? 'recent',
        categoryOnlyUnwatched:
          patch.categoryOnlyUnwatched ?? homeReturnRef.current?.categoryOnlyUnwatched ?? false,
        modal: patch.modal === undefined ? null : patch.modal,
        pendingRestore: true,
      };
    },
    []
  );

  const peekHomeReturnState = useCallback(() => homeReturnRef.current, []);

  const consumeHomeReturnState = useCallback(() => {
    if (homeReturnRef.current) {
      homeReturnRef.current = { ...homeReturnRef.current, modal: null, pendingRestore: false };
    }
  }, []);

  const saveShowReturnState = useCallback((patch: Omit<ShowReturnSnapshot, 'pendingRestore'>) => {
    showReturnMapRef.current[patch.rootId] = {
      ...patch,
      scrollY: Math.max(0, patch.scrollY),
      pendingRestore: true,
    };
  }, []);

  const peekShowReturnState = useCallback((rootId: string): ShowReturnSnapshot | null => {
    return showReturnMapRef.current[rootId] || null;
  }, []);

  const consumeShowReturnState = useCallback((rootId: string) => {
    const existing = showReturnMapRef.current[rootId];
    if (existing) {
      showReturnMapRef.current[rootId] = { ...existing, pendingRestore: false };
    }
  }, []);

  const navigate = useCallback((next: Route) => {
    setRouteStack((prev) => [...prev, next]);
  }, []);

  const switchTab = useCallback((tab: 'home' | 'library' | 'mine') => {
    const cur = routeStackRef.current[routeStackRef.current.length - 1];
    if (tab === 'home' && cur?.name === 'home') {
      // 已在片库首页时再次点击底部「片库」图标：平滑回到顶部
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (tab !== 'home' && cur?.name === 'home') {
      const sy = Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0, document.body.scrollTop || 0);
      if (sy > 0 && !homeReturnRef.current?.pendingRestore) {
        homeReturnRef.current = {
          scrollY: sy,
          searchQuery: homeReturnRef.current?.searchQuery || '',
          focusKey: homeReturnRef.current?.focusKey || '',
          subTab: homeReturnRef.current?.subTab || 'home',
          pendingRestore: true,
        };
      }
    }
    setRouteStack([{ name: tab }]);
  }, []);

  const goBack = useCallback((): boolean => {
    if (accountModalOpen) {
      setAccountModalOpen(false);
      return true;
    }
    const splashHandler = (window as unknown as { __jycSplashBack?: () => boolean }).__jycSplashBack;
    if (typeof splashHandler === 'function' && splashHandler()) {
      return true;
    }
    if (invokeTopModalBackHandler()) {
      return true;
    }
    const modalHandler = (window as unknown as { __jycModalBack?: () => boolean }).__jycModalBack;
    if (typeof modalHandler === 'function' && modalHandler()) {
      return true;
    }
    const stack = routeStackRef.current;
    const currentRoute = stack[stack.length - 1];
    if (currentRoute?.name === 'player') {
      const playerHandler = (window as unknown as { __jycPlayerBack?: () => boolean }).__jycPlayerBack;
      if (typeof playerHandler === 'function' && playerHandler()) {
        return true;
      }
    }
    if (stack.length > 1) {
      setRouteStack((prev) => prev.slice(0, -1));
      return true;
    }
    const top = stack[0];
    if (top && top.name !== 'home') {
      setRouteStack([{ name: 'home' }]);
      return true;
    }
    const homeHandler = (window as unknown as { __jycHomeBack?: () => boolean }).__jycHomeBack;
    if (typeof homeHandler === 'function' && homeHandler()) {
      return true;
    }
    return false;
  }, [accountModalOpen]);

  useEffect(() => {
    const uninstallKeys = installTvKeyNavigator(goBack);
    let capHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      CapApp.addListener('backButton', () => {
        if (!goBack()) {
          void CapApp.minimizeApp().catch(() => CapApp.exitApp());
        }
      })
        .then((h) => {
          capHandle = h;
        })
        .catch(() => {});
    }
    return () => {
      uninstallKeys();
      if (capHandle) void capHandle.remove();
    };
  }, [goBack]);

  const updatePrefs = useCallback((patch: Partial<CinemaPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveJson(PREFS_KEY, next);
      return next;
    });
  }, []);

  // ---------------- 天翼云盘认证、30天有效期维护与片库扫描 ----------------

  const flushShowsPersist = useCallback(() => {
    if (showsPersistTimerRef.current !== null) {
      window.clearTimeout(showsPersistTimerRef.current);
      showsPersistTimerRef.current = null;
    }
    saveJson(SHOWS_CACHE_KEY, showsRef.current);
  }, []);

  const scheduleShowsPersist = useCallback(() => {
    if (showsPersistTimerRef.current !== null) return;
    showsPersistTimerRef.current = window.setTimeout(() => {
      showsPersistTimerRef.current = null;
      saveJson(SHOWS_CACHE_KEY, showsRef.current);
    }, 350);
  }, []);

  const scanRootInternal = useCallback(
    async (
      root: LibraryRoot,
      silent = false,
      opts?: { listFn?: ListFn; forceFull?: boolean; deferPersist?: boolean }
    ) => {
      setScanningIds((prev) => ({ ...prev, [root.id]: true }));
      try {
        const listFn = opts?.listFn || listFolder;
        const data = await scanShow(root, listFn, getFileText, {
          previous: showsRef.current[root.id],
          forceFull: Boolean(opts?.forceFull),
        });
        // 把云盘 durations.json 读到的时长同步写入本地时长缓存
        const knownEntries: Array<[string, number]> = [];
        for (const s of data.seasons) {
          for (const ep of s.episodes) {
            if (ep.duration && ep.duration > 0) knownEntries.push([ep.fileId, ep.duration]);
          }
        }
        if (knownEntries.length) saveEpisodeDurationsBatch(knownEntries);

        let finalEpisodesForProbe: Array<{ fileId: string; size?: number }> = [];
        setShows((prev) => {
          const old = prev[root.id];
          // 若本次网络抖动导致 tvshow.nfo 临时读取为空，保留上次已成功解析的刮削信息不误清空
          let mergedData =
            old &&
            !data.meta.plot &&
            !data.meta.rating &&
            data.meta.actors.every((a) => !a.role && !a.bio) &&
            (old.meta.plot || old.meta.rating || old.meta.actors.some((a) => a.bio || a.role))
              ? { ...data, meta: old.meta }
              : data;
          // 防止瞬时异常把原本正常的剧集/头像覆盖成 0 集或空头像
          if (old && old.episodeCount > 0 && mergedData.episodeCount === 0) {
            mergedData = {
              ...mergedData,
              seasons: old.seasons,
              episodeCount: old.episodeCount,
              fallbackImage: mergedData.fallbackImage || old.fallbackImage,
            };
          }
          // 合并已缓存/旧扫描/已播进度的视频时长，防止重扫丢失已探测的时长
          const oldDurById = new Map<string, number>();
          const oldDurByName = new Map<string, number>();
          if (old) {
            for (const s of old.seasons) {
              for (const ep of s.episodes) {
                if (ep.duration && ep.duration > 0) {
                  oldDurById.set(ep.fileId, ep.duration);
                  oldDurByName.set(ep.fileName, ep.duration);
                }
              }
            }
          }
          mergedData = {
            ...mergedData,
            seasons: mergedData.seasons.map((s) => ({
              ...s,
              episodes: s.episodes.map((ep) => {
                const dur =
                  ep.duration ||
                  oldDurById.get(ep.fileId) ||
                  oldDurByName.get(ep.fileName) ||
                  progressRef.current[ep.fileId]?.duration ||
                  getCachedEpisodeDuration(ep.fileId) ||
                  0;
                return dur > 0 ? { ...ep, duration: dur } : ep;
              }),
            })),
          };
          finalEpisodesForProbe = mergedData.seasons.flatMap((s) =>
            s.episodes
              .filter((ep) => !(ep.duration && ep.duration > 0))
              .map((ep) => ({ fileId: ep.fileId, size: ep.size }))
          );

          if (
            old &&
            old.meta.actors.some((a) => a.thumbFileId) &&
            mergedData.meta.actors.length > 0 &&
            mergedData.meta.actors.every((a) => !a.thumbFileId)
          ) {
            const oldByName = new Map(old.meta.actors.map((a) => [a.name, a.thumbFileId]));
            mergedData = {
              ...mergedData,
              meta: {
                ...mergedData.meta,
                actors: mergedData.meta.actors.map((a) => ({
                  ...a,
                  thumbFileId: a.thumbFileId || oldByName.get(a.name),
                })),
              },
            };
          }
          const next = { ...prev, [root.id]: mergedData };
          showsRef.current = next;
          if (opts?.deferPersist) scheduleShowsPersist();
          else saveJson(SHOWS_CACHE_KEY, next);
          return next;
        });
        if (cloudSessionRef.current) {
          updateCloudSession({ ...cloudSessionRef.current, lastVerifiedAt: Date.now() });
        }
        if (!silent) {
          showToast(`已更新「${data.meta.title || root.name}」，共 ${data.episodeCount} 集`);
        }
        // 自动全量补全所有未知时长的剧集并永久写回 shows 缓存与 localStorage（仅在「重新扫描」按钮展示进度，不弹 Toast 打扰）
        if (finalEpisodesForProbe.length > 0) {
          const targets = finalEpisodesForProbe;
          void probeMissingDurationsBatch(targets, {
            forceRetry: !silent,
            onProgress: (done, total) => {
              setDurationProbeProgress((prev) => ({ ...prev, [root.id]: { done, total } }));
            },
          })
            .then((foundMap) => {
              const foundCount = Object.keys(foundMap).length;
              if (foundCount > 0) {
                setShows((prev) => {
                  const curShow = prev[root.id];
                  if (!curShow) return prev;
                  const updatedShow: ShowData = {
                    ...curShow,
                    seasons: curShow.seasons.map((s) => ({
                      ...s,
                      episodes: s.episodes.map((ep) => {
                        const d = foundMap[ep.fileId];
                        return d && d > 0 ? { ...ep, duration: d } : ep;
                      }),
                    })),
                  };
                  const next = { ...prev, [root.id]: updatedShow };
                  showsRef.current = next;
                  saveJson(SHOWS_CACHE_KEY, next);
                  return next;
                });
              }
            })
            .finally(() => {
              setDurationProbeProgress((prev) => ({ ...prev, [root.id]: undefined }));
            });
        }
      } catch (err) {
        if (err instanceof SessionExpiredError) {
          // 二次复核是否真的会话失效，防止单个并发子请求偶发异常误踢下线并清空有效 Cookie
          const stillValid = await getUserInfo().then(() => true).catch(() => false);
          if (!stillValid) {
            const healed = syncCfgRef.current
              ? await tryAdoptSharedCloudSession(syncCfgRef.current, { manual: false })
              : false;
            if (!healed) {
              setAuthStatus('logged_out');
              setUser(null);
              saveJson(CLOUD_USER_KEY, null);
              updateCloudSession(null);
              void cloudLogout().catch(() => {});
              if (!silent) showToast('天翼云盘登录已失效（可能因网络/IP切换），请重新登录');
            }
          } else if (!silent) {
            showToast('部分目录请求波动，请稍后点击刷新重试');
          }
        } else if (!silent) {
          showToast(err instanceof Error ? err.message : '扫描目录失败');
        }
      } finally {
        setScanningIds((prev) => ({ ...prev, [root.id]: false }));
      }
    },
    [scheduleShowsPersist, showToast, tryAdoptSharedCloudSession, updateCloudSession]
  );

  const scanRoot = useCallback(
    async (rootId: string, silent = false) => {
      if (accountSessionRef.current && syncCfgRef.current) {
        void syncAccountNowRef.current(true);
      }
      const target = rootsRef.current.find((r) => r.id === rootId);
      if (target) {
        // 详情页/目录页手动点「重新扫描」时执行单部完整深度重扫；后台静默补扫走增量加速
        await scanRootInternal(target, silent, { forceFull: !silent });
      }
    },
    [scanRootInternal]
  );

  const scanRootsBatch = useCallback(
    async (targets: LibraryRoot[], listFn: ListFn, silent = false) => {
      if (!targets.length) return;
      const queue = [...targets];
      const concurrency = Math.min(4, queue.length);
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (queue.length) {
            const r = queue.shift()!;
            // 批量刷新时单部不逐条弹 Toast，统一在全部完成后提示一次，并合并落盘减少主线程阻塞
            await scanRootInternal(r, true, { listFn, forceFull: false, deferPersist: true });
          }
        })
      );
      flushShowsPersist();
      if (!silent) {
        showToast(`已刷新 ${targets.length} 个影视目录`);
      }
    },
    [flushShowsPersist, scanRootInternal, showToast]
  );

  const scanAllRoots = useCallback(
    async (silent = false) => {
      const { list: sharedList } = createCachedListFn(listFolder, 6);
      await scanRootsBatch(rootsRef.current, sharedList, silent);
    },
    [scanRootsBatch]
  );

  const discoverAndScanBackupRoots = useCallback(
    async (silent = false) => {
      if (!isNativeCloud()) return;
      if (discoverInFlightRef.current) {
        await discoverInFlightRef.current;
        return;
      }
      if (accountSessionRef.current && syncCfgRef.current) {
        void syncAccountNowRef.current(true);
      }
      const run = (async () => {
        setDiscoveringRoots(true);
        const startedAt = Date.now();
        try {
          // 整个刷新周期共享「6 路并发限流 + 列表内存缓存」，发现阶段读过的目录直接复用给扫描阶段
          const { list: sharedList } = createCachedListFn(listFolder, 6);
          const knownBackupFolderId = loadJson<string>(BACKUP_FOLDER_ID_KEY, '');
          const discovered = await discoverBackupVideoRoots(
            sharedList,
            '-11',
            DEFAULT_BACKUP_FOLDER_NAME,
            {
              knownBackupFolderId,
              onBackupFolderId: (id) => {
                if (id && id !== knownBackupFolderId) saveJson(BACKUP_FOLDER_ID_KEY, id);
              },
              previousShows: showsRef.current,
            }
          );
          if (discovered.length > 0) {
            setRoots(discovered);
            rootsRef.current = discovered;
            saveJson(ROOTS_KEY, discovered);
            await scanRootsBatch(discovered, sharedList, true);
            saveJson(LAST_AUTO_SCAN_KEY, Date.now());
            if (!silent) {
              const sec = Math.max(0.1, (Date.now() - startedAt) / 1000).toFixed(1);
              showToast(`已刷新 ${discovered.length} 个影视目录（${sec} 秒）`);
            }
          } else if (rootsRef.current.length > 0) {
            await scanRootsBatch(rootsRef.current, sharedList, true);
            saveJson(LAST_AUTO_SCAN_KEY, Date.now());
            if (!silent) {
              const sec = Math.max(0.1, (Date.now() - startedAt) / 1000).toFixed(1);
              showToast(`已刷新 ${rootsRef.current.length} 个影视目录（${sec} 秒）`);
            }
          } else if (!silent) {
            showToast('未在 /我的备份 下发现包含视频的文件夹');
          }
        } catch (err) {
          if (err instanceof SessionExpiredError) {
            const stillValid = await getUserInfo().then(() => true).catch(() => false);
            if (!stillValid) {
              const healed = syncCfgRef.current
                ? await tryAdoptSharedCloudSession(syncCfgRef.current, { manual: false })
                : false;
              if (!healed) {
                setAuthStatus('logged_out');
                setUser(null);
                saveJson(CLOUD_USER_KEY, null);
                updateCloudSession(null);
                void cloudLogout().catch(() => {});
                if (!silent) showToast('天翼云盘登录已失效（可能因网络/IP切换），请重新登录');
              }
            } else if (!silent) {
              showToast('目录扫描波动，请稍后重试');
            }
          } else if (!silent) {
            showToast(err instanceof Error ? err.message : '扫描 /我的备份 失败');
          }
        } finally {
          setDiscoveringRoots(false);
          discoverInFlightRef.current = null;
        }
      })();
      discoverInFlightRef.current = run;
      await run;
    },
    [scanRootsBatch, showToast, tryAdoptSharedCloudSession, updateCloudSession]
  );

  const refreshAuth = useCallback(
    async (manual = false): Promise<boolean> => {
      if (!isNativeCloud()) {
        setAuthStatus('logged_out');
        setUser(null);
        return false;
      }
      // 本地已有未过期会话时保持已登录界面不闪烁，仅在未登录状态时显示检查中
      if (authStatusRef.current !== 'logged_in') {
        setAuthStatus('checking');
      }
      try {
        const info = await getUserInfo();
        const now = Date.now();
        setUser(info);
        saveJson(CLOUD_USER_KEY, info);
        setAuthStatus('logged_in');
        const cur = cloudSessionRef.current;
        if (cur && cur.loggedInAt > 0) {
          updateCloudSession({ ...cur, lastVerifiedAt: now });
        } else {
          // 兼容从旧版已登录升级上来的情况：按当前时间起算并标注为推算值
          updateCloudSession({
            loggedInAt: now,
            expiresAt: now + CLOUD_SESSION_TTL_MS,
            lastVerifiedAt: now,
            estimated: true,
          });
        }
        // 本机已登录且绑定家庭同步仓时，后台静默检查并补推共享凭证（远端若已有更新凭证会自动跳过）
        if (syncCfgRef.current) {
          void pushSharedCloudSessionInternal(syncCfgRef.current, {
            forceOverwrite: false,
            manual: false,
            userHint: info.nickname || info.loginName,
          });
        }
        if (manual) showToast('天翼云盘登录会话正常有效');
        return true;
      } catch (err) {
        const expired = err instanceof SessionExpiredError;
        if (!expired && cloudSessionRef.current && cloudSessionRef.current.expiresAt > Date.now()) {
          // 仅网络抖动（如投影仪刚开机 Wi-Fi 未连好），保留已有登录态不误踢下线
          setAuthStatus('logged_in');
          if (manual) showToast('网络波动，暂保留登录状态，请稍后再试');
          return true;
        }
        // 本地未登录或会话过期时，自动尝试从家庭私有同步仓拉取并无感换票
        if (syncCfgRef.current) {
          const adopted = await tryAdoptSharedCloudSession(syncCfgRef.current, { manual });
          if (adopted) return true;
        }
        setUser(null);
        saveJson(CLOUD_USER_KEY, null);
        setAuthStatus('logged_out');
        if (expired) {
          updateCloudSession(null);
          // 会话确认失效后立即清掉残留死 Cookie，防止下次点「立即登录」时 login.html 误跳 /web/main 触发秒关死循环
          void cloudLogout().catch(() => {});
        }
        if (manual && !syncCfgRef.current) showToast('天翼云盘登录已失效，请重新登录');
        return false;
      }
    },
    [pushSharedCloudSessionInternal, showToast, tryAdoptSharedCloudSession, updateCloudSession]
  );

  const pullSharedCloudSessionNow = useCallback(
    async (manual = true): Promise<boolean> => {
      const cfg = syncCfgRef.current;
      if (!cfg) {
        if (manual) showToast('请先在「我的 → 账号与云盘」中登录账号或粘贴家庭邀请链接激活同步库');
        return false;
      }
      const ok = await tryAdoptSharedCloudSession(cfg, { manual });
      if (ok) {
        void discoverAndScanBackupRoots(true);
      }
      return ok;
    },
    [discoverAndScanBackupRoots, showToast, tryAdoptSharedCloudSession]
  );

  const pushSharedCloudSessionNow = useCallback(
    async (manual = true): Promise<boolean> => {
      const cfg = syncCfgRef.current;
      if (!cfg) {
        if (manual) showToast('请先在「我的 → 账号与云盘」中登录账号或粘贴家庭邀请链接激活同步库');
        return false;
      }
      return pushSharedCloudSessionInternal(cfg, {
        forceOverwrite: true,
        manual,
        userHint: userRef.current?.nickname || userRef.current?.loginName,
      });
    },
    [pushSharedCloudSessionInternal, showToast]
  );

  const loginCloud = useCallback(async (): Promise<boolean> => {
    try {
      // 若当前未处于有效登录态，打开官方登录页前先彻底清空失效/半失效旧 Cookie（含持久化库），
      // 彻底避免 cloud.189.cn/web/login.html 读到旧 Cookie 自动跳转 /web/main 导致登录页秒关死循环
      if (authStatus !== 'logged_in') {
        await cloudLogout().catch(() => {});
      }
      const completed = await cloudOpenLogin();
      let ok = await refreshAuth(false);
      // 刚登录完 Android CookieManager 偶尔有数百毫秒同步延迟，失败时补校验一次
      if (!ok && completed) {
        await new Promise((r) => window.setTimeout(r, 550));
        ok = await refreshAuth(false);
      }
      if (ok) {
        if (completed) {
          const now = Date.now();
          updateCloudSession({
            loggedInAt: now,
            expiresAt: now + CLOUD_SESSION_TTL_MS,
            lastVerifiedAt: now,
            estimated: false,
          });
        }
        let syncedFamily = false;
        if (syncCfgRef.current) {
          syncedFamily = await pushSharedCloudSessionInternal(syncCfgRef.current, {
            forceOverwrite: true,
            manual: false,
            userHint: userRef.current?.nickname || userRef.current?.loginName,
          });
        }
        showToast(
          syncedFamily
            ? '天翼云盘已登录，并已加密同步到家庭共享（其余设备免登）'
            : '天翼云盘已登录（预计有效 30 天）'
        );
        void discoverAndScanBackupRoots(true);
      } else if (completed) {
        await cloudLogout().catch(() => {});
        showToast('登录态校验未通过，已自动清理缓存，请重新登录');
      }
      return ok;
    } catch (err) {
      showToast(err instanceof Error ? err.message : '打开登录页失败');
      return false;
    }
  }, [authStatus, discoverAndScanBackupRoots, pushSharedCloudSessionInternal, refreshAuth, showToast, updateCloudSession]);

  const logoutCloud = useCallback(async () => {
    manualLogoutThisSessionRef.current = true;
    const st = loadJson<SharedCloudSyncState>(SHARED_CLOUD_SYNC_STATE_KEY, {});
    saveJson(SHARED_CLOUD_SYNC_STATE_KEY, {
      ...st,
      lastLoggedOutAt: Math.max(Date.now(), st.lastAppliedAt || 0),
    });
    await cloudLogout();
    setUser(null);
    saveJson(CLOUD_USER_KEY, null);
    saveJson(BACKUP_FOLDER_ID_KEY, null);
    setAuthStatus('logged_out');
    updateCloudSession(null);
    showToast('已退出本机天翼云盘登录');
  }, [showToast, updateCloudSession]);

  // 兜底自动拉取：只要已绑定家庭同步库且本机处于未登录状态（且非本次会话主动退出），自动静默同步远端云盘登录态
  useEffect(() => {
    if (!isNativeCloud() || authStatus !== 'logged_out' || !syncConfig) return;
    if (manualLogoutThisSessionRef.current) return;
    const sig = `${syncConfig.repo}:${syncConfig.token.slice(0, 8)}`;
    if (autoCloudPullAttemptedCfgRef.current === sig) return;
    autoCloudPullAttemptedCfgRef.current = sig;
    void tryAdoptSharedCloudSession(syncConfig, { manual: false }).then((ok) => {
      if (ok) void discoverAndScanBackupRoots(true);
    });
  }, [authStatus, syncConfig, tryAdoptSharedCloudSession, discoverAndScanBackupRoots]);

  // ---------------- 用户账号注册 / 登录 / 独立进度云同步 ----------------

  const activateSyncByInput = useCallback(
    async (raw: string): Promise<CinemaSyncConfig> => {
      const parsed = parseAccountSyncInput(raw, syncCfgRef.current?.repo || DEFAULT_SYNC_REPO);
      if (!parsed) {
        throw new Error('未能识别邀请链接或口令，请粘贴背诵/影院邀请链接或 GitHub Token');
      }
      await verifyAccountSyncConfig(parsed);
      saveAccountSyncConfig(parsed);
      syncCfgRef.current = parsed;
      setSyncConfig(parsed);
      // 激活家庭同步库后自动双向接轨云盘登录态
      if (authStatusRef.current === 'logged_in') {
        void pushSharedCloudSessionInternal(parsed, { forceOverwrite: false, manual: false });
      } else if (authStatusRef.current === 'logged_out') {
        void tryAdoptSharedCloudSession(parsed, { manual: false }).then((ok) => {
          if (ok) void discoverAndScanBackupRoots(true);
        });
      }
      return parsed;
    },
    [discoverAndScanBackupRoots, pushSharedCloudSessionInternal, tryAdoptSharedCloudSession]
  );

  const disconnectSyncConfig = useCallback(() => {
    saveAccountSyncConfig(null);
    setSyncConfig(null);
    saveAccountSession(null);
    setAccountSession(null);
    const guest = loadLocalProgress(null);
    setProgressMap(guest);
    showToast('已解绑家庭同步库，请重新验证 Token 登录');
  }, [showToast]);

  const syncAccountNow = useCallback(
    async (silent = true) => {
      const cfg = syncCfgRef.current;
      const sess = accountSessionRef.current;
      if (!cfg || !sess) return;
      if (syncingAccountRef.current) {
        pendingResyncRef.current = true;
        return;
      }
      syncingAccountRef.current = true;
      lastAccountSyncTriggerRef.current = Date.now();
      setSyncingAccount(true);
      try {
        const res = await syncCinemaUserWithCloud(cfg, sess, progressRef.current, rootsRef.current);
        if (res.status === 'auth_invalid') {
          saveAccountSession(null);
          setAccountSession(null);
          setProgressMap(loadLocalProgress(null));
          if (!silent) showToast('账号密码已在其他设备变更，请重新登录');
          return;
        }
        progressRef.current = res.mergedProgress;
        setProgressMap(res.mergedProgress);
        saveLocalProgress(res.mergedProgress, sess.usernameKey);

        if (res.mergedRoots.length > rootsRef.current.length) {
          setRoots(res.mergedRoots);
          saveJson(ROOTS_KEY, res.mergedRoots);
        }

        const updatedSess: CinemaAuthSession = {
          ...sess,
          lastSyncedAt: res.syncedAt,
          remoteSha: res.remoteSha,
        };
        setAccountSession(updatedSess);
        saveAccountSession(updatedSess);

        if (!silent) {
          showToast(
            res.pulled && res.pushed
              ? '已完成双向同步'
              : res.pulled
                ? '已拉取云端最新观影进度'
                : res.pushed
                  ? '已上传本地观影进度到云端'
                  : '观影进度已是最新'
          );
        }
        // 同步完个人进度后顺带刷新家庭互动与家人进度（手动同步立即刷新，静默同步按 90s 节流）
        void syncFamilyDataNowRef.current(!silent);
      } catch (err) {
        if (!silent) showToast(err instanceof Error ? err.message : '同步失败，请稍后重试');
      } finally {
        syncingAccountRef.current = false;
        setSyncingAccount(false);
        if (pendingResyncRef.current) {
          pendingResyncRef.current = false;
          window.setTimeout(() => void syncAccountNow(true), 200);
        }
      }
    },
    [showToast]
  );
  syncAccountNowRef.current = syncAccountNow;

  const syncFamilyDataNowRef = useRef<(force?: boolean) => Promise<void>>(async () => {});

  const syncFamilyDataNow = useCallback(async (force = false) => {
    const cfg = syncCfgRef.current;
    const sess = accountSessionRef.current;
    if (!cfg || !sess) return;
    if (familySyncInFlightRef.current) return;
    const now = Date.now();
    if (!force && now - lastFamilySyncAtRef.current < 90_000) return;

    familySyncInFlightRef.current = true;
    lastFamilySyncAtRef.current = now;
    try {
      const [mergedSocial, members] = await Promise.all([
        syncFamilySocialWithCloud(cfg, familySocialRef.current).catch(() => familySocialRef.current),
        fetchFamilyMembersProgress(cfg, sess.usernameKey).catch(() => null),
      ]);
      familySocialRef.current = mergedSocial;
      setFamilySocial(mergedSocial);
      saveLocalFamilySocial(mergedSocial);

      if (members !== null) {
        setFamilyMembers(members);
        saveLocalFamilyProgress(members);
      }
    } finally {
      familySyncInFlightRef.current = false;
    }
  }, []);
  syncFamilyDataNowRef.current = syncFamilyDataNow;

  const pushFamilySocialSoon = useCallback(() => {
    const cfg = syncCfgRef.current;
    if (!cfg) return;
    void syncFamilySocialWithCloud(cfg, familySocialRef.current)
      .then((merged) => {
        familySocialRef.current = merged;
        setFamilySocial(merged);
        saveLocalFamilySocial(merged);
      })
      .catch(() => {
        // 离线时保留在本地，下次联网自动合并推送
      });
  }, []);

  const addEpisodeMoment = useCallback(
    (input: {
      fileId: string;
      rootId: string;
      seasonKey: string;
      timeSec: number;
      text: string;
      tag?: string;
    }): EpisodeMoment | null => {
      const cleanText = input.text.trim().slice(0, 60);
      if (!cleanText) return null;
      const sess = accountSessionRef.current;
      const author = sess?.username || '家人';
      const authorKey = sess?.usernameKey || 'family';
      const moment: EpisodeMoment = {
        id: generateMomentId(),
        fileId: input.fileId,
        rootId: input.rootId,
        seasonKey: input.seasonKey,
        timeSec: Math.max(0, Math.floor(input.timeSec)),
        text: cleanText,
        tag: input.tag?.trim() || undefined,
        author,
        authorKey,
        createdAt: Date.now(),
      };
      const cur = familySocialRef.current;
      const next: FamilySocialData = {
        ...cur,
        updatedAt: Date.now(),
        moments: [...cur.moments, moment].sort((a, b) => a.timeSec - b.timeSec || a.createdAt - b.createdAt),
      };
      familySocialRef.current = next;
      setFamilySocial(next);
      saveLocalFamilySocial(next);
      pushFamilySocialSoon();
      showToast('已记下高能名场面，家人看到这里时也会浮现哦！');
      return moment;
    },
    [pushFamilySocialSoon, showToast]
  );

  const deleteEpisodeMoment = useCallback(
    (momentId: string) => {
      const cur = familySocialRef.current;
      const next: FamilySocialData = {
        ...cur,
        updatedAt: Date.now(),
        moments: cur.moments.map((m) => (m.id === momentId ? { ...m, deleted: true } : m)),
      };
      familySocialRef.current = next;
      setFamilySocial(next);
      saveLocalFamilySocial(next);
      pushFamilySocialSoon();
      showToast('已删除该条名场面吐槽');
    },
    [pushFamilySocialSoon, showToast]
  );

  const saveEpisodeReview = useCallback(
    (input: {
      fileId: string;
      rootId: string;
      seasonKey: string;
      rating: number;
      tags: string[];
      note?: string;
    }) => {
      const sess = accountSessionRef.current;
      const author = sess?.username || '家人';
      const authorKey = sess?.usernameKey || 'family';
      const key = reviewMapKey(authorKey, input.fileId);
      const cleanTags = Array.from(new Set(input.tags.map((t) => t.trim()).filter(Boolean))).slice(0, 5);
      const cleanNote = input.note?.trim().slice(0, 120) || undefined;
      const review: EpisodeReview = {
        fileId: input.fileId,
        rootId: input.rootId,
        seasonKey: input.seasonKey,
        author,
        authorKey,
        rating: Math.max(0, Math.min(5, Math.round(input.rating))),
        tags: cleanTags,
        note: cleanNote,
        updatedAt: Date.now(),
      };
      const cur = familySocialRef.current;
      const next: FamilySocialData = {
        ...cur,
        updatedAt: Date.now(),
        reviews: {
          ...cur.reviews,
          [key]: review,
        },
      };
      familySocialRef.current = next;
      setFamilySocial(next);
      saveLocalFamilySocial(next);
      pushFamilySocialSoon();
      const cleared = review.rating === 0 && review.tags.length === 0 && !review.note;
      showToast(cleared ? '已清除本集评分与收藏' : '已保存神回打分并同步至家庭片库！');
    },
    [pushFamilySocialSoon, showToast]
  );

  const createFamilyPlaylist = useCallback(
    (input: { name: string; emoji?: string; description?: string; firstItem?: PlaylistEpisodeRef }): FamilyPlaylist | null => {
      const cleanName = input.name.trim().slice(0, 24);
      if (!cleanName) return null;
      const sess = accountSessionRef.current;
      const createdBy = sess?.username || '家人';
      const createdByKey = sess?.usernameKey || 'family';
      const pl: FamilyPlaylist = {
        id: generatePlaylistId(),
        name: cleanName,
        emoji: (input.emoji || '🎬').trim() || '🎬',
        description: input.description?.trim().slice(0, 60) || undefined,
        items: input.firstItem ? [{ ...input.firstItem, addedAt: Date.now() }] : [],
        createdBy,
        createdByKey,
        updatedAt: Date.now(),
      };
      const cur = familySocialRef.current;
      const next: FamilySocialData = {
        ...cur,
        updatedAt: Date.now(),
        playlists: [pl, ...(cur.playlists || [])],
      };
      familySocialRef.current = next;
      setFamilySocial(next);
      saveLocalFamilySocial(next);
      pushFamilySocialSoon();
      showToast(`已创建家庭片单「${pl.emoji} ${pl.name}」`);
      return pl;
    },
    [pushFamilySocialSoon, showToast]
  );

  const deleteFamilyPlaylist = useCallback(
    (playlistId: string) => {
      const cur = familySocialRef.current;
      const list = cur.playlists || [];
      if (!list.some((p) => p.id === playlistId)) return;
      const next: FamilySocialData = {
        ...cur,
        updatedAt: Date.now(),
        playlists: list.map((p) => (p.id === playlistId ? { ...p, deleted: true, updatedAt: Date.now() } : p)),
      };
      familySocialRef.current = next;
      setFamilySocial(next);
      saveLocalFamilySocial(next);
      pushFamilySocialSoon();
      showToast('已删除该家庭片单');
    },
    [pushFamilySocialSoon, showToast]
  );

  const toggleEpisodeInPlaylist = useCallback(
    (playlistId: string, ref: PlaylistEpisodeRef): boolean => {
      const cur = familySocialRef.current;
      const list = cur.playlists || [];
      let added = false;
      let plName = '';
      const nextPlaylists = list.map((p) => {
        if (p.id !== playlistId || p.deleted) return p;
        plName = p.name;
        const exists = p.items.some((i) => i.fileId === ref.fileId);
        if (exists) {
          added = false;
          return { ...p, items: p.items.filter((i) => i.fileId !== ref.fileId), updatedAt: Date.now() };
        }
        added = true;
        return { ...p, items: [...p.items, { ...ref, addedAt: Date.now() }], updatedAt: Date.now() };
      });
      if (!plName) return false;
      const next: FamilySocialData = {
        ...cur,
        updatedAt: Date.now(),
        playlists: nextPlaylists,
      };
      familySocialRef.current = next;
      setFamilySocial(next);
      saveLocalFamilySocial(next);
      pushFamilySocialSoon();
      showToast(added ? `已加入片单「${plName}」` : `已从「${plName}」移出`);
      return added;
    },
    [pushFamilySocialSoon, showToast]
  );

  const setEquippedMascotOutfit = useCallback(
    (outfitId: MascotOutfitId) => {
      const sess = accountSessionRef.current;
      const key = (sess?.usernameKey || 'self').trim().toLowerCase();
      const cur = familySocialRef.current;
      const next: FamilySocialData = {
        ...cur,
        updatedAt: Date.now(),
        profiles: {
          ...(cur.profiles || {}),
          [key]: {
            usernameKey: key,
            equippedOutfitId: outfitId,
            updatedAt: Date.now(),
          },
        },
      };
      familySocialRef.current = next;
      setFamilySocial(next);
      saveLocalFamilySocial(next);
      pushFamilySocialSoon();
    },
    [pushFamilySocialSoon]
  );

  const setShowCategoryOverride = useCallback(
    (rootId: string, category: ShowCategory | null) => {
      const cur = familySocialRef.current;
      const nextMap = { ...(cur.categoryOverrides || {}) };
      if (category === null) {
        delete nextMap[rootId];
      } else {
        nextMap[rootId] = { category, updatedAt: Date.now() };
      }
      const next: FamilySocialData = {
        ...cur,
        updatedAt: Date.now(),
        categoryOverrides: nextMap,
      };
      familySocialRef.current = next;
      setFamilySocial(next);
      saveLocalFamilySocial(next);
      pushFamilySocialSoon();
      showToast(category ? `已归类为「${getShowCategoryLabel(category)}」` : '已恢复自动识别分类');
    },
    [pushFamilySocialSoon, showToast]
  );

  const openTvChannel = useCallback(
    (channelId: TvChannelId) => {
      const queue = buildTvChannelQueue(
        channelId,
        showsRef.current,
        familySocialRef.current,
        progressRef.current
      );
      if (queue.length === 0) {
        showToast('片库暂无可轮播的视频，请先同步目录');
        return;
      }
      const meta = getTvChannelMeta(channelId);
      const first = queue[0];
      navigate({
        name: 'player',
        rootId: first.rootId,
        seasonKey: first.seasonKey,
        fileId: first.fileId,
        startAt: 0,
        tvChannelId: channelId,
        playlistTitle: `${meta.badge} ${meta.name}`,
        playlistItems: queue,
      });
    },
    [navigate, showToast]
  );

  const openPlaylistPlayback = useCallback(
    (title: string, items: PlaylistEpisodeRef[], startIndex = 0) => {
      if (!items.length) {
        showToast('该片单里还没有剧集');
        return;
      }
      const safeIdx = Math.max(0, Math.min(items.length - 1, startIndex));
      const first = items[safeIdx];
      navigate({
        name: 'player',
        rootId: first.rootId,
        seasonKey: first.seasonKey,
        fileId: first.fileId,
        playlistTitle: title,
        playlistItems: items,
      });
    },
    [navigate, showToast]
  );

  // 投影仪端自动初始化局域网无线遥控服务端，并全局监听手机发来的遥控指令
  useEffect(() => {
    if (!isTv || !isNativeCloud()) return;
    void Cloud189.getRemoteServerInfo?.().catch(() => {});

    const onRemoteCmd = (ev: Event) => {
      let cmd: RemoteCommandPayload | null = null;
      try {
        const raw = (ev as CustomEvent).detail;
        if (typeof raw === 'string') cmd = JSON.parse(raw) as RemoteCommandPayload;
        else if (raw && typeof raw === 'object') cmd = raw as RemoteCommandPayload;
      } catch {
        cmd = null;
      }
      if (!cmd || !cmd.action) return;

      if (cmd.action === 'play_episode') {
        showToast('📱 收到手机点播，正在切换播放…');
        navigate({
          name: 'player',
          rootId: cmd.rootId,
          seasonKey: cmd.seasonKey,
          fileId: cmd.fileId,
          startAt: typeof cmd.startAt === 'number' ? cmd.startAt : undefined,
        });
        return;
      }
      if (cmd.action === 'open_tv') {
        const meta = getTvChannelMeta(cmd.channelId);
        showToast(`📱 手机已切台：${meta.badge} ${meta.name}`);
        openTvChannel(cmd.channelId);
        return;
      }
      if (cmd.action === 'go_home') {
        switchTab('home');
        return;
      }
      if (cmd.action === 'go_back') {
        goBack();
        return;
      }
      window.dispatchEvent(new CustomEvent('jyc-player-remote-cmd', { detail: cmd }));
    };

    window.addEventListener('jyc-remote-cmd', onRemoteCmd);
    return () => window.removeEventListener('jyc-remote-cmd', onRemoteCmd);
  }, [goBack, isTv, navigate, openTvChannel, showToast, switchTab]);

  // 非播放页时也向无线遥控器同步当前路由状态
  useEffect(() => {
    if (!isTv || !isNativeCloud() || route.name === 'player') return;
    void Cloud189.updateRemoteState?.({
      stateJson: JSON.stringify({
        route: route.name,
        playing: false,
        position: 0,
        duration: 0,
        speed: 1,
        updatedAt: Date.now(),
      }),
    }).catch(() => {});
  }, [isTv, route.name]);

  const loginAccount = useCallback(
    async (username: string, password: string, overrideSyncInput?: string) => {
      const cfg = overrideSyncInput ? await activateSyncByInput(overrideSyncInput) : syncCfgRef.current;
      if (!cfg) throw new Error('请先粘贴邀请链接或 Token 激活家庭同步库');

      const key = username.trim().toLowerCase();
      const userLocal = loadLocalProgress(key);
      // 若该用户本地尚无记录且当前处于未登录访客态，可继承本机访客刚看的进度，避免丢进度
      const seedProgress =
        Object.keys(userLocal).length > 0
          ? userLocal
          : !accountSessionRef.current
            ? loadLocalProgress(null)
            : {};

      const { session, file, migratedFromMemo } = await loginCinemaAccount(
        cfg,
        username,
        password,
        seedProgress,
        rootsRef.current
      );

      const mergedProgress = mergeProgressMaps(seedProgress, file.progress || {});
      saveLocalProgress(mergedProgress, session.usernameKey);
      setProgressMap(mergedProgress);

      if (Array.isArray(file.roots) && file.roots.length > 0) {
        setRoots((prev) => {
          const map = new Map(prev.map((r) => [r.id, r]));
          for (const r of file.roots!) {
            if (r?.id && r?.name) map.set(r.id, r);
          }
          const next = Array.from(map.values());
          saveJson(ROOTS_KEY, next);
          return next;
        });
      }

      saveAccountSession(session);
      setAccountSession(session);
      showToast(
        migratedFromMemo
          ? `已用老丢丢背诵账号「${session.username}」自动登录并开启独立影院进度！`
          : `欢迎回来，${session.username}！已切换为你的专属进度`
      );
      window.setTimeout(() => {
        void syncAccountNow(true);
        void syncFamilyDataNow(true);
      }, 500);
    },
    [activateSyncByInput, showToast, syncAccountNow, syncFamilyDataNow]
  );

  const registerAccount = useCallback(
    async (username: string, password: string, overrideSyncInput?: string) => {
      const cfg = overrideSyncInput ? await activateSyncByInput(overrideSyncInput) : syncCfgRef.current;
      if (!cfg) throw new Error('请先粘贴邀请链接或 Token 激活家庭同步库');

      const seedProgress = !accountSessionRef.current ? loadLocalProgress(null) : {};
      const { session, linkedMemoAccount } = await registerCinemaAccount(
        cfg,
        username,
        password,
        seedProgress,
        rootsRef.current
      );

      saveLocalProgress(seedProgress, session.usernameKey);
      setProgressMap(seedProgress);
      saveAccountSession(session);
      setAccountSession(session);

      showToast(
        linkedMemoAccount
          ? `已关联背诵账号「${session.username}」，观影进度将单独保存`
          : `账号「${session.username}」注册成功，进度已开启云同步！`
      );
    },
    [activateSyncByInput, showToast]
  );

  const logoutAccount = useCallback(() => {
    saveAccountSession(null);
    setAccountSession(null);
    const guestProgress = loadLocalProgress(null);
    setProgressMap(guestProgress);
    showToast('已退出账号，请重新登录');
  }, [showToast]);

  const addRoot = useCallback(
    async (root: LibraryRoot) => {
      setRoots((prev) => {
        if (prev.some((r) => r.id === root.id)) return prev;
        const next = [...prev, root];
        saveJson(ROOTS_KEY, next);
        return next;
      });
      await scanRootInternal(root, false);
      if (accountSessionRef.current && syncCfgRef.current) {
        void syncAccountNow(true);
      }
    },
    [scanRootInternal, syncAccountNow]
  );

  const removeRoot = useCallback(
    (rootId: string) => {
      setRoots((prev) => {
        const next = prev.filter((r) => r.id !== rootId);
        saveJson(ROOTS_KEY, next);
        return next;
      });
      setShows((prev) => {
        const next = { ...prev };
        delete next[rootId];
        saveJson(SHOWS_CACHE_KEY, next);
        return next;
      });
      showToast('已从片库移除该目录');
    },
    [showToast]
  );

  // 启动时优先从 IndexedDB 恢复大容量刮削缓存，检查登录态后按 6 小时冷却按需自动扫描（不再每次冷启动重复全量重扫）
  useEffect(() => {
    let alive = true;
    const hydrateAndBoot = async () => {
      const [idbRoots, idbShows] = await Promise.all([
        idbGet<LibraryRoot[]>(ROOTS_KEY),
        idbGet<Record<string, ShowData>>(SHOWS_CACHE_KEY),
      ]);
      if (!alive) return;

      let curRoots = rootsRef.current;
      let curShows = showsRef.current;

      if (Array.isArray(idbRoots) && idbRoots.length > 0 && curRoots.length === 0) {
        curRoots = idbRoots;
        rootsRef.current = idbRoots;
        setRoots(idbRoots);
      }
      if (idbShows && typeof idbShows === 'object' && Object.keys(idbShows).length > 0) {
        const mergedShows: Record<string, ShowData> = { ...idbShows, ...curShows };
        // 若 IndexedDB 某部剧缓存更完整（集数更多或 localStorage 已溢出丢失），优先保留 IndexedDB 版本
        for (const [k, v] of Object.entries(idbShows)) {
          const existing = curShows[k];
          if (!existing || (v.episodeCount || 0) > (existing.episodeCount || 0)) {
            mergedShows[k] = v;
          }
        }
        curShows = mergedShows;
        showsRef.current = mergedShows;
        setShows(mergedShows);
      }

      const ok = await refreshAuth(false);
      if (!alive || !ok) return;

      const lastScanAt = loadJson<number>(LAST_AUTO_SCAN_KEY, 0);
      const hasAllShows =
        curRoots.length > 0 && curRoots.every((r) => (curShows[r.id]?.episodeCount || 0) > 0);
      const withinCooldown = lastScanAt > 0 && Date.now() - lastScanAt < AUTO_SCAN_COOLDOWN_MS;
      if (!hasAllShows || !withinCooldown) {
        void discoverAndScanBackupRoots(true);
      }
    };
    void hydrateAndBoot();
    if (accountSessionRef.current && syncCfgRef.current) {
      void syncAccountNow(true);
      void syncFamilyDataNow(true);
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 记录播放进度：同步更新本地桶与 progressRef；
  // - flushCloud=true（暂停/拖动/退出/切集/切后台）：立即上传云端，不延时；
  // - flushCloud=false（播放中每 10 秒打点）：采用节流（不重置已有定时器），确保连续观看期间每 ~25 秒稳定同步一次到云端！
  const recordProgress = useCallback(
    (entry: PlaybackProgress, flushCloud = false) => {
      const userKey = accountSessionRef.current?.usernameKey || null;
      const next = { ...progressRef.current, [entry.fileId]: entry };
      progressRef.current = next;
      saveLocalProgress(next, userKey);
      setProgressMap(next);

      if (!syncCfgRef.current || !accountSessionRef.current) return;
      if (flushCloud) {
        if (pushTimerRef.current !== null) {
          window.clearTimeout(pushTimerRef.current);
          pushTimerRef.current = null;
        }
        void syncAccountNow(true);
        return;
      }
      if (pushTimerRef.current === null) {
        pushTimerRef.current = window.setTimeout(() => {
          pushTimerRef.current = null;
          void syncAccountNow(true);
        }, 25_000);
      }
    },
    [syncAccountNow]
  );

  // ---------------- 分享链接 / 剪贴板自动激活（同时兼容 JYC1 与背诵 LDD1） ----------------

  const applyInviteCode = useCallback(
    async (raw: string): Promise<boolean> => {
      let handled = false;
      let addedCount = 0;

      const payload = decodeCinemaInviteCode(raw);
      if (payload) {
        handled = true;
        if (Array.isArray(payload.roots) && payload.roots.length > 0) {
          setRoots((prev) => {
            const existing = new Set(prev.map((r) => r.id));
            const added = payload.roots!.filter((r) => r?.id && r?.name && !existing.has(r.id));
            addedCount = added.length;
            if (!added.length) return prev;
            const next = [...prev, ...added];
            saveJson(ROOTS_KEY, next);
            return next;
          });
        }
        if (payload.syncToken) {
          try {
            const parsed: CinemaSyncConfig = {
              repo: payload.syncRepo || DEFAULT_SYNC_REPO,
              token: payload.syncToken,
              updatedAt: Date.now(),
            };
            await verifyAccountSyncConfig(parsed);
            saveAccountSyncConfig(parsed);
            syncCfgRef.current = parsed;
            setSyncConfig(parsed);
            if (authStatusRef.current === 'logged_in') {
              void pushSharedCloudSessionInternal(parsed, { forceOverwrite: false, manual: false });
            } else if (authStatusRef.current === 'logged_out') {
              void tryAdoptSharedCloudSession(parsed, { manual: false }).then((ok) => {
                if (ok) void discoverAndScanBackupRoots(true);
              });
            }
          } catch {
            // ignore
          }
        }
        if (authStatus === 'logged_in' && payload.roots?.length) {
          for (const r of payload.roots) void scanRootInternal(r, true);
        }
      } else {
        // 兼容直接粘贴老丢丢背诵的 LDD1:... 链接
        const ldd = parseAccountSyncInput(raw);
        if (ldd) {
          handled = true;
          try {
            await verifyAccountSyncConfig(ldd);
            saveAccountSyncConfig(ldd);
            syncCfgRef.current = ldd;
            setSyncConfig(ldd);
            if (authStatusRef.current === 'logged_in') {
              void pushSharedCloudSessionInternal(ldd, { forceOverwrite: false, manual: false });
            } else if (authStatusRef.current === 'logged_out') {
              void tryAdoptSharedCloudSession(ldd, { manual: false }).then((ok) => {
                if (ok) void discoverAndScanBackupRoots(true);
              });
            }
            showToast('已识别老丢丢背诵同步链接，正在自动同步家庭配置！');
            return true;
          } catch {
            return false;
          }
        }
      }

      if (handled) {
        showToast(
          addedCount > 0 ? `已导入 ${addedCount} 个片库目录！正在同步家庭云盘登录态` : '已同步家庭配置'
        );
      }
      return handled;
    },
    [authStatus, discoverAndScanBackupRoots, pushSharedCloudSessionInternal, scanRootInternal, showToast, tryAdoptSharedCloudSession]
  );

  useEffect(() => {
    const fromUrl = extractCinemaInviteFromLocation();
    if (fromUrl) {
      const sig = JSON.stringify(fromUrl);
      if (appliedInviteRef.current !== sig) {
        appliedInviteRef.current = sig;
        void applyInviteCode(window.location.hash || window.location.search);
      }
    }
    const tryClipboard = async () => {
      const txt = await readClipboardTextSafe();
      if (!txt || (!txt.includes('JYC1:') && !txt.includes('LDD1:') && !txt.includes('setup=') && !txt.includes('sync='))) {
        return;
      }
      if (appliedInviteRef.current === txt.trim()) return;
      appliedInviteRef.current = txt.trim();
      await applyInviteCode(txt);
    };
    const t = window.setTimeout(() => void tryClipboard(), 900);
    window.addEventListener('jyc-app-resume', tryClipboard);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('jyc-app-resume', tryClipboard);
    };
  }, [applyInviteCode]);

  // ---------------- OTA 热更新（多国内节点并发测速 + 免重装热更） ----------------

  const checkForUpdate = useCallback(
    async (manual = false) => {
      if (checkingUpdateRef.current) return;
      checkingUpdateRef.current = true;
      setCheckingUpdate(true);
      try {
        const res = await checkCinemaUpdateSilent();
        lastUpdateCheckRef.current = Date.now();
        if (res.hasUpdate && res.manifest) {
          setAvailableUpdate(res.manifest);
          setUpdateNeedsApk(res.needsApkInstall);
          if (manual || dismissedUpdateVerRef.current !== res.remoteVersion) {
            setShowUpdateBanner(true);
          }
          if (manual) {
            showToast(
              res.needsApkInstall
                ? `发现新版安装包 v${res.remoteVersion}，点顶部弹窗下载安装`
                : `发现免重装热更新 v${res.remoteVersion}，点顶部「秒更」即可`
            );
          }
        } else if (manual) {
          showToast(
            res.manifest ? `当前已是最新版本 v${CINEMA_APP_VERSION}` : '暂未连上更新源，请检查网络后重试'
          );
        }
      } finally {
        checkingUpdateRef.current = false;
        setCheckingUpdate(false);
      }
    },
    [showToast]
  );

  const applyUpdateNow = useCallback(async () => {
    if (!availableUpdate || updatingApp) return;
    setUpdatingApp(true);
    setUpdateProgress(null);
    try {
      const res = await applyCinemaUpdate(availableUpdate, (p) => setUpdateProgress(p));
      showToast(res.message);
      if (res.updated && !Capacitor.isNativePlatform()) {
        window.setTimeout(() => window.location.reload(), 900);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新失败，请稍后重试');
    } finally {
      setUpdatingApp(false);
    }
  }, [availableUpdate, updatingApp, showToast]);

  const dismissUpdateBanner = useCallback(() => {
    if (availableUpdate) {
      dismissedUpdateVerRef.current = availableUpdate.bundleVersion || availableUpdate.appVersion;
    }
    setShowUpdateBanner(false);
  }, [availableUpdate]);

  // 切换回首页、节目详情页或「我的」观影报告页时，自动静默拉取一次云端最新观影进度（4 秒防抖）
  useEffect(() => {
    if (route.name !== 'home' && route.name !== 'show' && route.name !== 'mine') return;
    if (!accountSessionRef.current || !syncCfgRef.current) return;
    if (route.name === 'mine') {
      void syncFamilyDataNow(false);
    }
    if (Date.now() - lastAccountSyncTriggerRef.current < 4_000) return;
    void syncAccountNow(true);
  }, [route, syncAccountNow, syncFamilyDataNow]);

  useEffect(() => {
    const timer = window.setTimeout(() => void checkForUpdate(false), 1200);
    const interval = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void checkForUpdate(false);
    }, 60_000);
    // App 前台停留（未处于播放页）时每 30 秒自动静默拉取云端最新进度，实现投影仪边看、手机亮屏自动刷新
    const progressPollInterval = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const curRoute = routeStackRef.current[routeStackRef.current.length - 1];
      if (curRoute?.name === 'player') return;
      if (accountSessionRef.current && syncCfgRef.current) {
        void syncAccountNow(true);
      }
    }, 30_000);
    const onForeground = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastUpdateCheckRef.current > 5_000) {
        void checkForUpdate(false);
      }
      if (accountSessionRef.current && syncCfgRef.current) {
        void syncAccountNow(true);
      }
      if (authStatusRef.current === 'logged_out' && syncCfgRef.current) {
        void tryAdoptSharedCloudSession(syncCfgRef.current, { manual: false }).then((ok) => {
          if (ok) void discoverAndScanBackupRoots(true);
        });
      }
    };
    document.addEventListener('visibilitychange', onForeground);
    window.addEventListener('focus', onForeground);
    window.addEventListener('jyc-app-resume', onForeground);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
      window.clearInterval(progressPollInterval);
      document.removeEventListener('visibilitychange', onForeground);
      window.removeEventListener('focus', onForeground);
      window.removeEventListener('jyc-app-resume', onForeground);
    };
  }, [checkForUpdate, discoverAndScanBackupRoots, syncAccountNow, tryAdoptSharedCloudSession]);

  // 片库变更或登录成功后，纯本地静默校验封面缓存命中状态（零网络请求，扫描期间暂停以免重复触发桥接 IPC）
  const anyScanningNow = discoveringRoots || Object.values(scanningIds).some(Boolean);
  useEffect(() => {
    if (authStatus !== 'logged_in') {
      setCoverCacheState({
        running: false,
        checking: false,
        total: 0,
        done: 0,
        cached: 0,
        failed: 0,
        failedItems: [],
        allCached: false,
      });
      return;
    }
    if (coverCacheRunningRef.current || anyScanningNow) return;
    const targets = collectAllLibraryCovers(shows);
    if (targets.length === 0) {
      setCoverCacheState((prev) =>
        prev.running
          ? prev
          : {
              running: false,
              checking: false,
              total: 0,
              done: 0,
              cached: 0,
              failed: 0,
              failedItems: [],
              allCached: false,
            }
      );
      return;
    }
    if (coverInspectSignalRef.current) {
      coverInspectSignalRef.current.cancelled = true;
    }
    const signal = { cancelled: false };
    coverInspectSignalRef.current = signal;
    const timer = window.setTimeout(() => {
      void inspectCoversCacheStatus(targets, signal).then((res) => {
        if (signal.cancelled || coverCacheRunningRef.current) return;
        setCoverCacheState((prev) => ({
          running: false,
          checking: false,
          total: res.total,
          done: res.cached,
          cached: res.cached,
          failed: res.missing.length === 0 ? 0 : prev.failed,
          failedItems: res.missing.length === 0 ? [] : prev.failedItems,
          allCached: res.total > 0 && res.missing.length === 0,
        }));
      });
    }, 450);
    return () => {
      window.clearTimeout(timer);
      signal.cancelled = true;
    };
  }, [anyScanningNow, authStatus, shows]);

  // 后台智能热剧秒开缓存：片库就绪且未在播放时，把「继续观看」续播点与「最近上新」前 15～20 秒静默落盘，二次打开零等待
  const isOnPlayerRoute = route.name === 'player';
  useEffect(() => {
    if (authStatus !== 'logged_in' || anyScanningNow || isOnPlayerRoute) return;
    if (Object.keys(shows).length === 0) return;
    let cancelWarmup: (() => void) | null = null;
    const timer = window.setTimeout(() => {
      cancelWarmup = scheduleHotEpisodesWarmup({
        shows: showsRef.current,
        progressMap: progressRef.current,
        isPlayingVideo: () => routeStackRef.current[routeStackRef.current.length - 1]?.name === 'player',
      });
    }, 2200);
    return () => {
      window.clearTimeout(timer);
      if (cancelWarmup) cancelWarmup();
    };
  }, [anyScanningNow, authStatus, isOnPlayerRoute, shows]);

  const dismissCoverCacheFailures = useCallback(() => {
    setCoverCacheState((prev) => ({ ...prev, failed: 0, failedItems: [] }));
  }, []);

  const startCacheAllCovers = useCallback(async () => {
    if (coverCacheRunningRef.current) {
      showToast('正在后台缓存封面，可直接点选影片观看');
      return;
    }
    const targets = collectAllLibraryCovers(showsRef.current);
    if (targets.length === 0) {
      showToast('当前片库暂无可缓存的封面');
      return;
    }
    if (coverInspectSignalRef.current) {
      coverInspectSignalRef.current.cancelled = true;
    }
    coverCacheRunningRef.current = true;
    setCoverCacheState((prev) => ({
      ...prev,
      checking: true,
      running: true,
      failed: 0,
      failedItems: [],
      total: targets.length,
    }));

    try {
      const inspected = await inspectCoversCacheStatus(targets);
      if (inspected.missing.length === 0) {
        setCoverCacheState({
          running: false,
          checking: false,
          total: inspected.total,
          done: inspected.total,
          cached: inspected.total,
          failed: 0,
          failedItems: [],
          allCached: true,
        });
        showToast('已经缓存所有封面');
        return;
      }

      setCoverCacheState({
        running: true,
        checking: false,
        total: inspected.total,
        done: inspected.cached,
        cached: inspected.cached,
        failed: 0,
        failedItems: [],
        allCached: false,
      });

      const finalRes = await precacheMissingCovers(
        inspected.missing,
        inspected.cached,
        inspected.total,
        {
          isPlayingVideo: () => routeStackRef.current[routeStackRef.current.length - 1]?.name === 'player',
          onProgress: (info) => {
            setCoverCacheState({
              running: true,
              checking: false,
              total: info.total,
              done: info.done,
              cached: info.cached,
              failed: info.failed,
              failedItems: info.failedItems,
              allCached: false,
            });
          },
        }
      );

      const allOk = finalRes.total > 0 && finalRes.failed === 0 && finalRes.cached >= finalRes.total;
      setCoverCacheState({
        running: false,
        checking: false,
        total: finalRes.total,
        done: finalRes.done,
        cached: finalRes.cached,
        failed: finalRes.failed,
        failedItems: finalRes.failedItems,
        allCached: allOk,
      });
      if (allOk) {
        showToast(`已缓存全部 ${finalRes.total} 张封面`);
      } else {
        const firstFail = finalRes.failedItems[0];
        showToast(
          firstFail
            ? `缓存完成 ${finalRes.cached}/${finalRes.total}，失败：${firstFail.label}（${firstFail.reason}）`
            : `封面缓存完成：${finalRes.cached}/${finalRes.total}（${finalRes.failed} 张失败）`
        );
      }
    } catch {
      setCoverCacheState((prev) => ({ ...prev, running: false, checking: false }));
      showToast('缓存封面中断，请稍后重试');
    } finally {
      coverCacheRunningRef.current = false;
    }
  }, [showToast]);

  const value: CinemaContextValue = {
    isTv,
    resolvedTheme,
    deviceModel,
    route,
    navigate,
    goBack,
    switchTab,
    saveHomeReturnState,
    peekHomeReturnState,
    consumeHomeReturnState,
    saveShowReturnState,
    peekShowReturnState,
    consumeShowReturnState,
    authStatus,
    user,
    cloudSession,
    syncingCloudSession,
    loginCloud,
    logoutCloud,
    refreshAuth,
    pullSharedCloudSessionNow,
    pushSharedCloudSessionNow,
    syncConfig,
    accountSession,
    syncingAccount,
    accountModalOpen,
    openAccountModal: () => setAccountModalOpen(true),
    closeAccountModal: () => setAccountModalOpen(false),
    activateSyncByInput,
    disconnectSyncConfig,
    loginAccount,
    registerAccount,
    logoutAccount,
    syncAccountNow,
    roots,
    shows,
    scanningIds,
    durationProbeProgress,
    discoveringRoots,
    addRoot,
    removeRoot,
    scanRoot,
    scanAllRoots,
    discoverAndScanBackupRoots,
    coverCacheState,
    startCacheAllCovers,
    dismissCoverCacheFailures,
    progressMap,
    recordProgress,
    familySocial,
    familyMembers,
    addEpisodeMoment,
    deleteEpisodeMoment,
    saveEpisodeReview,
    createFamilyPlaylist,
    deleteFamilyPlaylist,
    toggleEpisodeInPlaylist,
    setEquippedMascotOutfit,
    setShowCategoryOverride,
    openTvChannel,
    openPlaylistPlayback,
    syncFamilyDataNow,
    prefs,
    updatePrefs,
    applyInviteCode,
    availableUpdate,
    updateNeedsApk,
    showUpdateBanner,
    checkingUpdate,
    updatingApp,
    updateProgress,
    checkForUpdate,
    applyUpdateNow,
    dismissUpdateBanner,
    toastMessage,
    showToast,
  };

  return <CinemaContext.Provider value={value}>{children}</CinemaContext.Provider>;
};

export function useCinema(): CinemaContextValue {
  const ctx = useContext(CinemaContext);
  if (!ctx) throw new Error('useCinema must be used inside CinemaProvider');
  return ctx;
}
