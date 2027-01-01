import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ClipboardPaste,
  Clock,
  Cloud,
  CloudUpload,
  Film,
  Link2,
  LogIn,
  LogOut,
  MonitorSmartphone,
  Moon,
  Play,
  RefreshCw,
  Share2,
  ShieldCheck,
  Sun,
  UserCheck,
  UserPlus,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { PetMascot } from '../components/PetMascot';
import { DEFAULT_SYNC_REPO } from '../engine/accountSyncService';
import { CINEMA_APP_VERSION, readClipboardTextSafe } from '../engine/otaService';
import { buildCinemaShareLink, copyTextSafe } from '../engine/shareService';
import { useCinema } from '../store/useCinemaStore';
import type { ThemeMode } from '../types';

function formatDateYmd(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDateTimeShort(ts: number): string {
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${m}-${day} ${hh}:${mm}`;
}

export const SettingsPage: React.FC = () => {
  const {
    isTv,
    resolvedTheme,
    deviceModel,
    prefs,
    updatePrefs,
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
    openAccountModal,
    logoutAccount,
    disconnectSyncConfig,
    syncAccountNow,
    roots,
    progressMap,
    applyInviteCode,
    availableUpdate,
    checkingUpdate,
    checkForUpdate,
    goBack,
    showToast,
  } = useCinema();

  const [showPasteBox, setShowPasteBox] = useState(false);
  const [invitePaste, setInvitePaste] = useState('');
  const [checkingCloud, setCheckingCloud] = useState(false);

  const cloudValidity = useMemo(() => {
    if (!cloudSession || authStatus !== 'logged_in') return null;
    const totalMs = 30 * 24 * 60 * 60 * 1000;
    const remainMs = Math.max(0, cloudSession.expiresAt - Date.now());
    const remainDays = Math.ceil(remainMs / (24 * 60 * 60 * 1000));
    const pct = Math.max(2, Math.min(100, Math.round((remainMs / totalMs) * 100)));
    const level: 'ok' | 'warn' | 'expired' =
      remainMs <= 0 ? 'expired' : remainDays <= 5 ? 'warn' : 'ok';
    return {
      remainDays,
      pct,
      level,
      expiresYmd: formatDateYmd(cloudSession.expiresAt),
      loggedInText: formatDateTimeShort(cloudSession.loggedInAt),
      verifiedText: formatDateTimeShort(cloudSession.lastVerifiedAt),
      estimated: Boolean(cloudSession.estimated),
    };
  }, [cloudSession, authStatus]);

  const handleCopyShareLink = async () => {
    const link = buildCinemaShareLink({
      roots,
      syncRepo: syncConfig?.repo,
      syncToken: syncConfig?.token,
    });
    const ok = await copyTextSafe(link);
    showToast(
      ok
        ? syncConfig
          ? '已复制家庭分享链接（含片库目录与同步库激活口令）'
          : roots.length > 0
            ? `已复制分享安装链接（已附带 ${roots.length} 个片库目录）`
            : '已复制 App 下载安装链接'
        : '复制失败'
    );
  };

  const handleQuickPaste = async () => {
    const txt = await readClipboardTextSafe();
    if (txt && (txt.includes('JYC1:') || txt.includes('LDD1:') || txt.includes('setup=') || txt.includes('sync='))) {
      const ok = await applyInviteCode(txt);
      if (ok) return;
    }
    setShowPasteBox((v) => !v);
  };

  const handleVerifyCloud = async () => {
    setCheckingCloud(true);
    try {
      await refreshAuth(true);
    } finally {
      setCheckingCloud(false);
    }
  };

  const watchedCount = Object.keys(progressMap).length;

  return (
    <div
      className={`mx-auto ${isTv ? 'max-w-4xl px-8 pt-6 pb-12' : 'max-w-md md:max-w-3xl px-4 md:px-6 pt-4 md:pt-6 pb-28 md:pb-12'} space-y-3.5`}
    >
      {/* 顶栏 + 热更新检查（从「我的」进入的辅助管理页） */}
      <header className="bistro-card p-3.5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            data-tv-focusable="true"
            onClick={goBack}
            className="bistro-btn-soft flex h-9 w-9 items-center justify-center shrink-0"
            aria-label="返回我的"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <PetMascot variant="duo" className="h-11 w-11 rounded-2xl border border-white/20 shrink-0" />
          <div className="min-w-0">
            <h1 className="text-base font-extrabold text-white truncate">设置与账号管理</h1>
            <div className="text-[11px] font-bold text-white/70 tabular-nums truncate">
              四宝影院 v{CINEMA_APP_VERSION}
              {deviceModel ? ` · ${deviceModel}` : ''}
            </div>
          </div>
        </div>

        <button
          type="button"
          data-tv-focusable="true"
          disabled={checkingUpdate}
          onClick={() => void checkForUpdate(true)}
          className="relative bistro-btn-soft shrink-0 px-3 py-2 text-xs font-extrabold inline-flex items-center gap-1.5 text-white disabled:opacity-60"
        >
          {availableUpdate && (
            <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-white ring-2 ring-[#101A26]" />
          )}
          <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
          {checkingUpdate
            ? '检查中'
            : availableUpdate
              ? `更新 v${availableUpdate.bundleVersion || availableUpdate.appVersion}`
              : '检查更新'}
        </button>
      </header>

      {/* 外观主题：跟随系统 / 白天 / 深夜 */}
      <section className="bistro-card p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {resolvedTheme === 'light' ? (
              <Sun className="h-4 w-4 text-[#FFD666]" />
            ) : (
              <Moon className="h-4 w-4 text-sky-300" />
            )}
            <h2 className="text-sm font-extrabold text-white">外观主题</h2>
          </div>
          <span className="text-[11px] font-bold text-white/65">
            {(prefs.themeMode || 'system') === 'system'
              ? `跟随系统（当前：${resolvedTheme === 'light' ? '白天版' : '深夜版'}）`
              : resolvedTheme === 'light'
                ? '已固定白天版'
                : '已固定深夜版'}
          </span>
        </div>

        <div
          data-tv-row="true"
          className="cinema-tab-track grid grid-cols-3 rounded-2xl border border-white/15 p-1 gap-1"
        >
          {(
            [
              { key: 'system', label: '跟随系统', icon: MonitorSmartphone },
              { key: 'light', label: '白天', icon: Sun },
              { key: 'dark', label: '深夜', icon: Moon },
            ] as Array<{ key: ThemeMode; label: string; icon: React.ComponentType<{ className?: string }> }>
          ).map(({ key, label, icon: Icon }) => {
            const active = (prefs.themeMode || 'system') === key;
            return (
              <button
                key={key}
                type="button"
                data-tv-focusable="true"
                onClick={() => updatePrefs({ themeMode: key })}
                className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-extrabold transition-all cursor-pointer ${
                  active
                    ? 'bg-white text-[#141E2B] shadow-sm'
                    : 'text-white/75 hover:bg-white/10'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <p className="text-[10.5px] font-bold text-white/60 leading-relaxed">
          {isTv
            ? '投影仪在「跟随系统」下默认采用护眼深夜影院主题，也可随时手动切换为白天版（开屏动画同步变色）。'
            : '「跟随系统」会自动同步手机的深色/浅色外观（白天清爽浅色、夜里深邃影院），开屏动画也同步切换白/黑双主题；播放页始终保持暗黑观影模式。'}
        </p>
      </section>

      {/* 开屏电影片头：4 款纯画面随机轮播 */}
      <section className="bistro-card p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Film className="h-4 w-4 text-amber-300" />
            <h2 className="text-sm font-extrabold text-white">开屏电影片头</h2>
          </div>
          <span className="text-[11px] font-bold text-white/65">
            {prefs.openingSplashEnabled === false
              ? '已关闭'
              : `4 款随机 · 当前${resolvedTheme === 'light' ? '白天版' : '深夜版'}`}
          </span>
        </div>

        <div data-tv-row="true" className="grid grid-cols-3 gap-2">
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => updatePrefs({ openingSplashEnabled: prefs.openingSplashEnabled === false })}
            className={`rounded-xl py-2 px-2 text-xs font-extrabold transition-all cursor-pointer border ${
              prefs.openingSplashEnabled !== false
                ? 'bg-white text-[#141E2B] border-transparent shadow-sm'
                : 'bistro-btn-soft text-white/75'
            }`}
          >
            {prefs.openingSplashEnabled !== false ? '已开启' : '已关闭'}
          </button>

          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => updatePrefs({ openingSplashSound: !prefs.openingSplashSound })}
            className={`inline-flex items-center justify-center gap-1 rounded-xl py-2 px-2 text-xs font-extrabold transition-all cursor-pointer border ${
              prefs.openingSplashSound
                ? 'bg-white text-[#141E2B] border-transparent shadow-sm'
                : 'bistro-btn-soft text-white/75'
            }`}
          >
            {prefs.openingSplashSound ? (
              <Volume2 className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <VolumeX className="h-3.5 w-3.5 shrink-0" />
            )}
            <span>{prefs.openingSplashSound ? '音效开' : '静音'}</span>
          </button>

          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => window.dispatchEvent(new Event('jyc-preview-splash'))}
            className="bistro-btn-soft inline-flex items-center justify-center gap-1 rounded-xl py-2 px-2 text-xs font-extrabold text-white cursor-pointer"
          >
            <Play className="h-3.5 w-3.5 shrink-0" />
            <span>预览一次</span>
          </button>
        </div>

        <p className="text-[10.5px] font-bold text-white/60 leading-relaxed">
          每次冷启动随机播放「双人观影幕布 / 电影场记打板 / 旋转双轮放映机 / 35mm 3-2-1 倒数」四款纯画面片头，自动跟随外观主题切换白天暖白版与深夜暗黑版，点击屏幕或按任意键可跳过。
        </p>
      </section>

      {/* 个人账号 & 跨设备独立进度同步（与老丢丢背诵共用同一仓库） */}
      <section className="bistro-card p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {accountSession ? (
              <UserCheck className="h-4 w-4 text-[#8CE6B4]" />
            ) : (
              <UserPlus className="h-4 w-4 text-white" />
            )}
            <h2 className="text-sm font-extrabold text-white">个人账号与进度同步</h2>
          </div>
          {accountSession ? (
            <span className="rounded-full bg-[#2E9E6B]/25 border border-[#2E9E6B]/45 px-2.5 py-0.5 text-[10px] font-extrabold text-[#8CE6B4]">
              {accountSession.username} · 独立档案
            </span>
          ) : (
            <span className="text-[10px] font-bold text-white/65">未登录账号</span>
          )}
        </div>

        {accountSession ? (
          <>
            <div className="rounded-2xl border border-[#2E9E6B]/35 bg-[#2E9E6B]/12 px-3 py-2.5 space-y-1 text-[11px] font-bold text-white/90">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 truncate">
                  <CheckCircle2 className="h-3.5 w-3.5 text-[#8CE6B4] shrink-0" />
                  同库：{syncConfig?.repo || DEFAULT_SYNC_REPO}
                </span>
                <span className="shrink-0 tabular-nums text-[#8CE6B4]">已记录 {watchedCount} 集</span>
              </div>
              <div className="text-[10px] text-white/65 flex items-center justify-between gap-2 tabular-nums">
                <span>档案路径：cinema/{accountSession.usernameKey}.json</span>
                <span>
                  {accountSession.lastSyncedAt ? `同步于 ${formatDateTimeShort(accountSession.lastSyncedAt)}` : '待同步'}
                </span>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                data-tv-focusable="true"
                disabled={syncingAccount}
                onClick={() => void syncAccountNow(false)}
                className="bistro-btn-primary flex-1 py-2 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                <CloudUpload className={`h-3.5 w-3.5 ${syncingAccount ? 'animate-pulse' : ''}`} />
                {syncingAccount ? '同步中…' : '立即同步进度'}
              </button>
              <button
                type="button"
                data-tv-focusable="true"
                onClick={openAccountModal}
                className="bistro-btn-soft px-3 py-2 text-xs font-extrabold text-white"
              >
                切换账号
              </button>
              <button
                type="button"
                data-tv-focusable="true"
                onClick={logoutAccount}
                className="bistro-btn-soft px-3 py-2 text-xs font-extrabold text-white/90"
              >
                退出
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="text-[11px] font-bold text-white/75 leading-relaxed">
              与「老丢丢背诵」共用同一套账号和私有同步库（{syncConfig?.repo || DEFAULT_SYNC_REPO}），支持直接用背诵账号登录，每个家人的观影进度单独保存，手机与投影仪自动接力续播。
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                data-tv-focusable="true"
                onClick={openAccountModal}
                className="bistro-btn-primary flex-1 py-2.5 text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
              >
                <LogIn className="h-3.5 w-3.5" />
                登录 / 注册账号
              </button>
              {syncConfig && (
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={disconnectSyncConfig}
                  className="bistro-btn-soft px-3 py-2.5 text-xs font-extrabold text-white/75"
                >
                  解绑库
                </button>
              )}
            </div>
          </>
        )}
      </section>

      {/* 天翼云盘账号与 30 天登录有效期维护 */}
      <section className="bistro-card p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Cloud className="h-4 w-4 text-[#8CE6B4]" />
            <h2 className="text-sm font-extrabold text-white">天翼云盘账号</h2>
          </div>
          {authStatus === 'logged_in' ? (
            <span className="rounded-full bg-[#2E9E6B]/25 border border-[#2E9E6B]/45 px-2.5 py-0.5 text-[10px] font-extrabold text-[#8CE6B4]">
              已登录{user?.nickname || user?.loginName ? ` · ${user.nickname || user.loginName}` : ''}
            </span>
          ) : (
            <span className="text-[10px] font-bold text-white/65">未登录</span>
          )}
        </div>

        {/* 30 天有效期可视化追踪条 */}
        {cloudValidity && (
          <div className="rounded-2xl border border-white/15 bg-white/8 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 font-extrabold text-white">
                <Clock
                  className={`h-3.5 w-3.5 ${
                    cloudValidity.level === 'ok'
                      ? 'text-[#8CE6B4]'
                      : cloudValidity.level === 'warn'
                        ? 'text-[#FFD666]'
                        : 'text-white'
                  }`}
                />
                <span>
                  {cloudValidity.level === 'expired'
                    ? '预计已到 30 天有效期，建议重新登录'
                    : `预计剩余约 ${cloudValidity.remainDays} 天（至 ${cloudValidity.expiresYmd}）`}
                </span>
              </div>
              <button
                type="button"
                data-tv-focusable="true"
                disabled={checkingCloud}
                onClick={() => void handleVerifyCloud()}
                className="inline-flex items-center gap-1 text-[11px] font-extrabold text-white/90 shrink-0 cursor-pointer disabled:opacity-60"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {checkingCloud ? '探活中' : '检测有效'}
              </button>
            </div>

            <div className="h-1.5 w-full rounded-full bg-white/20 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  cloudValidity.level === 'ok'
                    ? 'bg-[#2E9E6B]'
                    : cloudValidity.level === 'warn'
                      ? 'bg-[#FFD666]'
                      : 'bg-white/80'
                }`}
                style={{ width: `${cloudValidity.pct}%` }}
              />
            </div>

            <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-white/70 tabular-nums">
              <span>
                {cloudValidity.estimated ? '起算（旧登录推算）' : '登录时间'}：{cloudValidity.loggedInText}
              </span>
              <span>最近探活：{cloudValidity.verifiedText}</span>
            </div>
            {syncConfig && (
              <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-1.5 text-[10px] font-bold text-[#8CE6B4]">
                <span className="truncate">
                  {cloudSession?.syncedFromDevice
                    ? `家庭共享已同步 · 来自 ${cloudSession.syncedFromDevice}`
                    : cloudSession?.syncedAt
                      ? `已加密同步至家庭共享（${formatDateTimeShort(cloudSession.syncedAt)}）`
                      : '已开启家庭共享，任意一端登录全端免登'}
                </span>
              </div>
            )}
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => void loginCloud()}
            className="bistro-btn-primary flex-1 px-3 py-2.5 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <LogIn className="h-3.5 w-3.5 shrink-0" />
            <span>{authStatus === 'logged_in' ? '重新登录' : '登录天翼云盘'}</span>
          </button>
          {syncConfig && authStatus === 'logged_in' && (
            <button
              type="button"
              data-tv-focusable="true"
              disabled={syncingCloudSession}
              onClick={() => void pushSharedCloudSessionNow(true)}
              className="bistro-btn-soft shrink-0 px-3 py-2.5 text-xs font-extrabold inline-flex items-center gap-1.5 text-white disabled:opacity-60 whitespace-nowrap"
            >
              <CloudUpload className={`h-3.5 w-3.5 shrink-0 ${syncingCloudSession ? 'animate-pulse' : ''}`} />
              <span>{syncingCloudSession ? '同步中…' : '同步到家庭'}</span>
            </button>
          )}
          {syncConfig && authStatus !== 'logged_in' && (
            <button
              type="button"
              data-tv-focusable="true"
              disabled={syncingCloudSession}
              onClick={() => void pullSharedCloudSessionNow(true)}
              className="bistro-btn-soft shrink-0 px-3 py-2.5 text-xs font-extrabold inline-flex items-center gap-1.5 text-white disabled:opacity-60 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${syncingCloudSession ? 'animate-spin' : ''}`} />
              <span>{syncingCloudSession ? '拉取中…' : '拉取家庭登录态'}</span>
            </button>
          )}
          {authStatus === 'logged_in' && (
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => void logoutCloud()}
              className="bistro-btn-soft shrink-0 px-3 py-2.5 text-xs font-extrabold inline-flex items-center gap-1 text-white/90 whitespace-nowrap"
            >
              <LogOut className="h-3.5 w-3.5" />
              退出
            </button>
          )}
        </div>
      </section>

      {/* 分享安装与片库配置（自动附带片库目录 + 家庭同步库激活口令） */}
      <section className="bistro-card p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Share2 className="h-4 w-4 text-[#FFD666]" />
            <h2 className="text-sm font-extrabold text-white">分享给家人 / 投影仪</h2>
          </div>
          <span className="text-[10px] font-bold text-white/65">附带目录与同步口令</span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => void handleCopyShareLink()}
            className="bistro-btn-primary py-2.5 text-xs font-extrabold flex items-center justify-center gap-1.5"
          >
            <Link2 className="h-3.5 w-3.5" />
            复制下载分享链接
          </button>
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => void handleQuickPaste()}
            className="bistro-btn-soft py-2.5 text-xs font-extrabold flex items-center justify-center gap-1.5 text-white"
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
            粘贴链接导入
          </button>
        </div>

        {showPasteBox && (
          <div className="flex gap-2 pt-1">
            <input
              type="text"
              value={invitePaste}
              onChange={(e) => setInvitePaste(e.target.value)}
              placeholder="粘贴四宝影院 JYC1:... 或老丢丢背诵 LDD1:... 链接"
              className="flex-1 min-w-0 rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-xs font-medium text-white placeholder:text-white/50 outline-none focus:border-white"
            />
            <button
              type="button"
              data-tv-focusable="true"
              onClick={async () => {
                const ok = await applyInviteCode(invitePaste);
                if (ok) {
                  setInvitePaste('');
                  setShowPasteBox(false);
                } else {
                  showToast('未识别到有效分享口令');
                }
              }}
              className="bistro-btn-primary shrink-0 px-3.5 py-2 text-xs font-extrabold"
            >
              导入
            </button>
          </div>
        )}
      </section>
    </div>
  );
};
