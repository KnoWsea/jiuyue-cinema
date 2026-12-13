import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import {
  Cloud189,
  SessionExpiredError,
  getFileText,
  getUserInfo,
  isNativeCloud,
  listFolder,
  logout as cloudLogout,
  openLogin as cloudOpenLogin,
  type CloudUser,
} from '../engine/cloud189';
import { scanShow } from '../engine/library';
import {
  CINEMA_APP_VERSION,
  IS_TV_EDITION,
  applyCinemaUpdate,
  checkCinemaUpdateSilent,
  readClipboardTextSafe,
  type CinemaDownloadProgress,
  type CinemaVersionManifest,
} from '../engine/otaService';
import {
  loadLocalProgress,
  loadSyncConfig,
  mergeProgressMaps,
  pullRemoteProgress,
  pushRemoteProgress,
  saveLocalProgress,
  saveSyncConfigLocal,
  type ProgressSyncConfig,
} from '../engine/progressService';
import { decodeCinemaInviteCode, extractCinemaInviteFromLocation } from '../engine/shareService';
import { installTvKeyNavigator } from '../engine/tvNavigation';
import type { CinemaPrefs, LibraryRoot, PlaybackProgress, Route, ShowData } from '../types';

const ROOTS_KEY = 'jyc_roots_v1';
const SHOWS_CACHE_KEY = 'jyc_shows_cache_v1';
const PREFS_KEY = 'jyc_prefs_v1';

const DEFAULT_PREFS: CinemaPrefs = {
  displayMode: 'auto',
  episodeSortDesc: false,
  autoNext: true,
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
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

interface CinemaContextValue {
  // 环境与路由
  isTv: boolean;
  deviceModel: string;
  route: Route;
  navigate: (next: Route) => void;
  goBack: () => boolean;
  switchTab: (tab: 'home' | 'library' | 'settings') => void;

  // 天翼云盘会话
  authStatus: 'checking' | 'logged_in' | 'logged_out';
  user: CloudUser | null;
  loginCloud: () => Promise<boolean>;
  logoutCloud: () => Promise<void>;
  refreshAuth: () => Promise<boolean>;

  // 片库与刮削数据
  roots: LibraryRoot[];
  shows: Record<string, ShowData>;
  scanningIds: Record<string, boolean>;
  addRoot: (root: LibraryRoot) => Promise<void>;
  removeRoot: (rootId: string) => void;
  scanRoot: (rootId: string, silent?: boolean) => Promise<void>;
  scanAllRoots: (silent?: boolean) => Promise<void>;

  // 播放进度与同步
  progressMap: Record<string, PlaybackProgress>;
  recordProgress: (entry: PlaybackProgress, flushCloud?: boolean) => void;
  syncConfig: ProgressSyncConfig | null;
  saveSyncConfig: (cfg: ProgressSyncConfig | null) => Promise<void>;
  syncProgressNow: () => Promise<void>;

  // 偏好与邀请导入
  prefs: CinemaPrefs;
  updatePrefs: (patch: Partial<CinemaPrefs>) => void;
  applyInviteCode: (raw: string) => Promise<boolean>;

  // OTA 热更新（对齐背诵 & 小厨房）
  availableUpdate: CinemaVersionManifest | null;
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
  const [prefs, setPrefs] = useState<CinemaPrefs>(() => ({
    ...DEFAULT_PREFS,
    ...loadJson<Partial<CinemaPrefs>>(PREFS_KEY, {}),
  }));

  const [routeStack, setRouteStack] = useState<Route[]>([{ name: 'home' }]);
  const route = routeStack[routeStack.length - 1];
  const routeStackRef = useRef(routeStack);
  routeStackRef.current = routeStack;

  const [authStatus, setAuthStatus] = useState<'checking' | 'logged_in' | 'logged_out'>('checking');
  const [user, setUser] = useState<CloudUser | null>(null);

  const [roots, setRoots] = useState<LibraryRoot[]>(() => loadJson<LibraryRoot[]>(ROOTS_KEY, []));
  const [shows, setShows] = useState<Record<string, ShowData>>(() => loadJson<Record<string, ShowData>>(SHOWS_CACHE_KEY, {}));
  const [scanningIds, setScanningIds] = useState<Record<string, boolean>>({});
  const rootsRef = useRef(roots);
  rootsRef.current = roots;

  const [progressMap, setProgressMap] = useState<Record<string, PlaybackProgress>>(() => loadLocalProgress());
  const progressRef = useRef(progressMap);
  progressRef.current = progressMap;
  const [syncConfig, setSyncConfig] = useState<ProgressSyncConfig | null>(() => loadSyncConfig());
  const syncCfgRef = useRef(syncConfig);
  syncCfgRef.current = syncConfig;
  const pushTimerRef = useRef<number | null>(null);

  const [availableUpdate, setAvailableUpdate] = useState<CinemaVersionManifest | null>(null);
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

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMessage(''), 2800);
  }, []);

  const isTv = useMemo(() => {
    if (prefs.displayMode === 'tv') return true;
    if (prefs.displayMode === 'phone') return false;
    return IS_TV_EDITION || detectedTv;
  }, [prefs.displayMode, detectedTv]);

  // TV 模式下每次切换路由自动聚焦第一个可聚焦控件，避免遥控器刚进页找不到焦点
  useEffect(() => {
    if (!isTv || route.name === 'player') return;
    const t = window.setTimeout(() => {
      const first = document.querySelector<HTMLElement>('[data-tv-focusable="true"]');
      if (first) first.focus({ preventScroll: true });
    }, 120);
    return () => window.clearTimeout(t);
  }, [isTv, route]);

  useEffect(() => {
    document.documentElement.classList.toggle('tv-mode', isTv);
  }, [isTv]);

  // 探测设备是否是安卓投影仪/电视
  useEffect(() => {
    if (isNativeCloud()) {
      Cloud189.getEnv()
        .then((env) => {
          setDeviceModel(env.model || '');
          const autoTv = Boolean(env.isTv) || (!env.hasTouch && env.widthPx >= 960);
          setDetectedTv(autoTv);
        })
        .catch(() => {});
    } else if (typeof window !== 'undefined') {
      const coarse = window.matchMedia?.('(pointer: coarse)')?.matches;
      setDetectedTv(!coarse && window.innerWidth >= 1024);
    }
  }, []);

  const navigate = useCallback((next: Route) => {
    setRouteStack((prev) => [...prev, next]);
  }, []);

  const switchTab = useCallback((tab: 'home' | 'library' | 'settings') => {
    setRouteStack([{ name: tab }]);
  }, []);

  const goBack = useCallback((): boolean => {
    const stack = routeStackRef.current;
    if (stack.length > 1) {
      setRouteStack((prev) => prev.slice(0, -1));
      return true;
    }
    const top = stack[0];
    if (top && top.name !== 'home') {
      setRouteStack([{ name: 'home' }]);
      return true;
    }
    return false;
  }, []);

  // 注册 Android 物理返回键 + TV 遥控器方向键空间导航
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

  // ---------------- 天翼云盘认证与片库扫描 ----------------

  const scanRootInternal = useCallback(
    async (root: LibraryRoot, silent = false) => {
      setScanningIds((prev) => ({ ...prev, [root.id]: true }));
      try {
        const data = await scanShow(root, listFolder, getFileText);
        setShows((prev) => {
          const next = { ...prev, [root.id]: data };
          saveJson(SHOWS_CACHE_KEY, next);
          return next;
        });
        if (!silent) {
          showToast(`已更新「${data.meta.title || root.name}」，共 ${data.episodeCount} 集`);
        }
      } catch (err) {
        if (err instanceof SessionExpiredError) {
          setAuthStatus('logged_out');
          setUser(null);
          if (!silent) showToast('天翼云盘登录已失效，请重新登录');
        } else if (!silent) {
          showToast(err instanceof Error ? err.message : '扫描目录失败');
        }
      } finally {
        setScanningIds((prev) => ({ ...prev, [root.id]: false }));
      }
    },
    [showToast]
  );

  const scanRoot = useCallback(
    async (rootId: string, silent = false) => {
      const target = rootsRef.current.find((r) => r.id === rootId);
      if (target) await scanRootInternal(target, silent);
    },
    [scanRootInternal]
  );

  const scanAllRoots = useCallback(
    async (silent = false) => {
      for (const r of rootsRef.current) {
        await scanRootInternal(r, silent);
      }
    },
    [scanRootInternal]
  );

  const refreshAuth = useCallback(async (): Promise<boolean> => {
    if (!isNativeCloud()) {
      setAuthStatus('logged_out');
      setUser(null);
      return false;
    }
    setAuthStatus('checking');
    try {
      const info = await getUserInfo();
      setUser(info);
      setAuthStatus('logged_in');
      return true;
    } catch {
      setUser(null);
      setAuthStatus('logged_out');
      return false;
    }
  }, []);

  const loginCloud = useCallback(async (): Promise<boolean> => {
    try {
      await cloudOpenLogin();
      const ok = await refreshAuth();
      if (ok) {
        showToast('天翼云盘已登录');
        if (rootsRef.current.length > 0) {
          void scanAllRoots(true);
        }
      }
      return ok;
    } catch (err) {
      showToast(err instanceof Error ? err.message : '打开登录页失败');
      return false;
    }
  }, [refreshAuth, scanAllRoots, showToast]);

  const logoutCloud = useCallback(async () => {
    await cloudLogout();
    setUser(null);
    setAuthStatus('logged_out');
    showToast('已退出天翼云盘登录');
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
    },
    [scanRootInternal]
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

  // 启动时检查登录态，已登录则刷新过期缓存
  useEffect(() => {
    let alive = true;
    refreshAuth().then((ok) => {
      if (!alive || !ok) return;
      const now = Date.now();
      for (const r of rootsRef.current) {
        const cached = shows[r.id];
        if (!cached || now - cached.scannedAt > 10 * 60 * 1000) {
          void scanRootInternal(r, true);
        }
      }
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------- 播放进度本地保存 + 可选云同步 ----------------

  const syncProgressNow = useCallback(async () => {
    const cfg = syncCfgRef.current;
    if (!cfg) return;
    try {
      const remote = await pullRemoteProgress(cfg);
      if (remote) {
        const merged = mergeProgressMaps(progressRef.current, remote);
        setProgressMap(merged);
        saveLocalProgress(merged);
        await pushRemoteProgress(cfg, merged);
      }
    } catch {
      // 静默忽略网络抖动，不影响播放
    }
  }, []);

  const recordProgress = useCallback((entry: PlaybackProgress, flushCloud = false) => {
    setProgressMap((prev) => {
      const next = { ...prev, [entry.fileId]: entry };
      saveLocalProgress(next);
      return next;
    });
    const cfg = syncCfgRef.current;
    if (!cfg) return;
    if (pushTimerRef.current !== null) window.clearTimeout(pushTimerRef.current);
    pushTimerRef.current = window.setTimeout(() => {
      pushTimerRef.current = null;
      void pushRemoteProgress(cfg, progressRef.current).catch(() => {});
    }, flushCloud ? 400 : 12_000);
  }, []);

  const saveSyncConfig = useCallback(
    async (cfg: ProgressSyncConfig | null) => {
      if (!cfg) {
        saveSyncConfigLocal(null);
        setSyncConfig(null);
        showToast('已关闭跨设备进度同步');
        return;
      }
      const remote = await pullRemoteProgress(cfg);
      saveSyncConfigLocal(cfg);
      setSyncConfig(cfg);
      if (remote) {
        const merged = mergeProgressMaps(progressRef.current, remote);
        setProgressMap(merged);
        saveLocalProgress(merged);
        await pushRemoteProgress(cfg, merged);
      }
      showToast('已绑定跨设备进度同步');
    },
    [showToast]
  );

  useEffect(() => {
    if (syncConfig) void syncProgressNow();
  }, [syncConfig, syncProgressNow]);

  // ---------------- 分享链接 / 剪贴板自动激活 ----------------

  const applyInviteCode = useCallback(
    async (raw: string): Promise<boolean> => {
      const payload = decodeCinemaInviteCode(raw);
      if (!payload) return false;
      let addedCount = 0;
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
      if (payload.syncToken && payload.syncRepo) {
        try {
          await saveSyncConfig({ repo: payload.syncRepo, token: payload.syncToken });
        } catch {
          // ignore
        }
      }
      if (authStatus === 'logged_in' && payload.roots?.length) {
        for (const r of payload.roots) {
          void scanRootInternal(r, true);
        }
      }
      showToast(
        addedCount > 0
          ? `已导入 ${addedCount} 个片库目录！登录天翼云盘即可观看`
          : '已同步分享配置'
      );
      return true;
    },
    [authStatus, saveSyncConfig, scanRootInternal, showToast]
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
      if (!txt || (!txt.includes('JYC1:') && !txt.includes('setup='))) return;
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

  // ---------------- OTA 热更新（对齐背诵 & 小厨房） ----------------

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
          if (manual || dismissedUpdateVerRef.current !== res.remoteVersion) {
            setShowUpdateBanner(true);
          }
          if (manual) {
            showToast(`发现新版本 v${res.remoteVersion}，点顶部弹窗一键秒更`);
          }
        } else if (manual) {
          showToast(
            res.manifest
              ? `当前已是最新版本 v${CINEMA_APP_VERSION}`
              : '暂未连上更新源，请检查网络后重试'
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
      if (res.updated) {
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

  // 启动 1.2 秒检查 + 每 60 秒轮询 + 切回前台立即检查（5 秒防抖）
  useEffect(() => {
    const timer = window.setTimeout(() => void checkForUpdate(false), 1200);
    const interval = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void checkForUpdate(false);
    }, 60_000);
    const onForeground = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastUpdateCheckRef.current > 5_000) {
        void checkForUpdate(false);
      }
    };
    document.addEventListener('visibilitychange', onForeground);
    window.addEventListener('focus', onForeground);
    window.addEventListener('jyc-app-resume', onForeground);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onForeground);
      window.removeEventListener('focus', onForeground);
      window.removeEventListener('jyc-app-resume', onForeground);
    };
  }, [checkForUpdate]);

  const value: CinemaContextValue = {
    isTv,
    deviceModel,
    route,
    navigate,
    goBack,
    switchTab,
    authStatus,
    user,
    loginCloud,
    logoutCloud,
    refreshAuth,
    roots,
    shows,
    scanningIds,
    addRoot,
    removeRoot,
    scanRoot,
    scanAllRoots,
    progressMap,
    recordProgress,
    syncConfig,
    saveSyncConfig,
    syncProgressNow,
    prefs,
    updatePrefs,
    applyInviteCode,
    availableUpdate,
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
