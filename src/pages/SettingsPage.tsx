import React, { useState } from 'react';
import {
  ClipboardPaste,
  Cloud,
  KeyRound,
  Link2,
  LogIn,
  LogOut,
  Monitor,
  PlayCircle,
  RefreshCw,
  Share2,
  Smartphone,
  Tv,
} from 'lucide-react';
import { PetMascot } from '../components/PetMascot';
import { CINEMA_APP_VERSION, readClipboardTextSafe } from '../engine/otaService';
import { buildCinemaShareLink, copyTextSafe } from '../engine/shareService';
import { useCinema } from '../store/useCinemaStore';
import type { DisplayMode } from '../types';

export const SettingsPage: React.FC = () => {
  const {
    isTv,
    deviceModel,
    authStatus,
    user,
    loginCloud,
    logoutCloud,
    roots,
    prefs,
    updatePrefs,
    syncConfig,
    saveSyncConfig,
    applyInviteCode,
    availableUpdate,
    checkingUpdate,
    checkForUpdate,
    showToast,
  } = useCinema();

  const [showPasteBox, setShowPasteBox] = useState(false);
  const [invitePaste, setInvitePaste] = useState('');
  const [showSyncForm, setShowSyncForm] = useState(false);
  const [syncRepo, setSyncRepo] = useState(syncConfig?.repo || 'KnoWsea/jiuyue-cinema-sync');
  const [syncToken, setSyncToken] = useState(syncConfig?.token || '');
  const [savingSync, setSavingSync] = useState(false);

  const handleCopyShareLink = async () => {
    const link = buildCinemaShareLink({
      roots,
      syncRepo: syncConfig?.repo,
      syncToken: syncConfig?.token,
    });
    const ok = await copyTextSafe(link);
    showToast(
      ok
        ? roots.length > 0
          ? `已复制分享安装链接（已附带 ${roots.length} 个片库目录）`
          : '已复制 App 下载安装链接'
        : '复制失败'
    );
  };

  const handleQuickPaste = async () => {
    const txt = await readClipboardTextSafe();
    if (txt && (txt.includes('JYC1:') || txt.includes('setup='))) {
      const ok = await applyInviteCode(txt);
      if (ok) return;
    }
    setShowPasteBox((v) => !v);
  };

  const handleSaveSync = async () => {
    if (!syncToken.trim()) {
      await saveSyncConfig(null);
      setShowSyncForm(false);
      return;
    }
    setSavingSync(true);
    try {
      await saveSyncConfig({ repo: syncRepo.trim(), token: syncToken.trim() });
      setShowSyncForm(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '绑定同步失败');
    } finally {
      setSavingSync(false);
    }
  };

  const displayOptions: Array<{ value: DisplayMode; label: string; icon: React.ReactNode }> = [
    { value: 'auto', label: '自动识别', icon: <Monitor className="h-3.5 w-3.5" /> },
    { value: 'phone', label: '手机模式', icon: <Smartphone className="h-3.5 w-3.5" /> },
    { value: 'tv', label: '投影仪 TV', icon: <Tv className="h-3.5 w-3.5" /> },
  ];

  return (
    <div
      className={`mx-auto ${isTv ? 'max-w-4xl px-8 pt-6 pb-12' : 'max-w-md md:max-w-3xl px-4 md:px-6 pt-4 md:pt-6 pb-28 md:pb-12'} space-y-3.5`}
    >
      {/* 顶栏 + 热更新检查（完全对齐小厨房 SettingsPage） */}
      <header className="bistro-card p-3.5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-12 w-[66px] items-center justify-center rounded-2xl bg-[#FFF9F1] border border-[var(--border-soft)] p-1 shrink-0">
            <PetMascot variant="duo" className="h-9 w-[54px]" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-extrabold text-[#3D261C]">设置</h1>
            <div className="text-[11px] font-bold text-[#8C705F] tabular-nums truncate">
              九月影院 v{CINEMA_APP_VERSION}
              {deviceModel ? ` · ${deviceModel}` : ''}
            </div>
          </div>
        </div>

        <button
          type="button"
          data-tv-focusable="true"
          disabled={checkingUpdate}
          onClick={() => void checkForUpdate(true)}
          className="relative bistro-btn-soft shrink-0 px-3 py-2 text-xs font-extrabold inline-flex items-center gap-1.5 text-[#3D261C] disabled:opacity-60"
        >
          {availableUpdate && (
            <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-[#D9534F] ring-2 ring-white" />
          )}
          <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
          {checkingUpdate
            ? '检查中'
            : availableUpdate
              ? `更新 v${availableUpdate.bundleVersion || availableUpdate.appVersion}`
              : '检查更新'}
        </button>
      </header>

      {/* 天翼云盘账号 */}
      <section className="bistro-card p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Cloud className="h-4 w-4 text-[#2E9E6B]" />
            <h2 className="text-sm font-extrabold text-[#3D261C]">天翼云盘账号</h2>
          </div>
          {authStatus === 'logged_in' ? (
            <span className="rounded-full bg-[#E8F9F0] px-2.5 py-0.5 text-[10px] font-extrabold text-[#217D53]">
              已登录{user?.nickname || user?.loginName ? ` · ${user.nickname || user.loginName}` : ''}
            </span>
          ) : (
            <span className="text-[10px] font-bold text-[#9A7F6E]">未登录</span>
          )}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => void loginCloud()}
            className="bistro-btn-primary flex-1 py-2.5 text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
          >
            <LogIn className="h-3.5 w-3.5" />
            {authStatus === 'logged_in' ? '重新登录 / 切换账号' : '登录天翼云盘'}
          </button>
          {authStatus === 'logged_in' && (
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => void logoutCloud()}
              className="bistro-btn-soft px-4 py-2.5 text-xs font-extrabold inline-flex items-center gap-1 text-[#C43E3A]"
            >
              <LogOut className="h-3.5 w-3.5" />
              退出
            </button>
          )}
        </div>
      </section>

      {/* 分享安装与片库配置（对齐背诵 & 小厨房分享机制） */}
      <section className="bistro-card p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Share2 className="h-4 w-4 text-[#E8922D]" />
            <h2 className="text-sm font-extrabold text-[#3D261C]">分享给家人 / 投影仪</h2>
          </div>
          <span className="text-[10px] font-bold text-[#9A7F6E]">自动附带片库目录</span>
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
            className="bistro-btn-soft py-2.5 text-xs font-extrabold flex items-center justify-center gap-1.5 text-[#3D261C]"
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
              placeholder="粘贴收到的下载链接或 JYC1:... 口令"
              className="flex-1 min-w-0 rounded-xl border border-[var(--border-soft)] bg-[#FFF9F1] px-3 py-2 text-xs font-medium text-[#3D261C] outline-none focus:border-[var(--primary)]"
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

      {/* 界面与播放设置 */}
      <section className="bistro-card p-3.5 space-y-3">
        <div className="flex items-center gap-1.5">
          <PlayCircle className="h-4 w-4 text-[var(--primary)]" />
          <h2 className="text-sm font-extrabold text-[#3D261C]">显示与播放</h2>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-bold text-[#7D6354]">界面布局模式</div>
          <div className="grid grid-cols-3 gap-2">
            {displayOptions.map((opt) => {
              const active = prefs.displayMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => updatePrefs({ displayMode: opt.value })}
                  className={`py-2 px-2 rounded-xl text-xs font-extrabold inline-flex items-center justify-center gap-1 transition-all cursor-pointer ${
                    active
                      ? 'bg-[var(--primary-soft)] text-[var(--primary-dark)] border-2 border-[var(--primary)]'
                      : 'bg-[#FFF9F1] text-[#6E5547] border border-[var(--border-soft)]'
                  }`}
                >
                  {opt.icon}
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between pt-1">
          <div className="text-xs font-bold text-[#5D4336]">单集播完自动连播下一集</div>
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => updatePrefs({ autoNext: !prefs.autoNext })}
            className={`rounded-full px-3.5 py-1.5 text-xs font-extrabold cursor-pointer ${
              prefs.autoNext ? 'bg-[#2E9E6B] text-white' : 'bg-[#EFE0CF] text-[#6E5547]'
            }`}
          >
            {prefs.autoNext ? '已开启' : '已关闭'}
          </button>
        </div>
      </section>

      {/* 多端播放进度云同步（可选） */}
      <section className="bistro-card p-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <KeyRound className="h-4 w-4 text-[#2E9E6B]" />
            <h2 className="text-sm font-extrabold text-[#3D261C]">手机 ↔ 投影仪 进度同步</h2>
          </div>
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => setShowSyncForm((v) => !v)}
            className="text-xs font-extrabold text-[var(--primary-dark)] cursor-pointer"
          >
            {syncConfig ? '已开启 · 管理' : showSyncForm ? '收起' : '配置'}
          </button>
        </div>
        <p className="text-[11px] font-bold text-[#8C705F]">
          本机默认自动保存进度；如需手机和投影仪互通观看进度，可绑定私有 GitHub 仓库（和小厨房同一套机制）。
        </p>

        {showSyncForm && (
          <div className="space-y-2 pt-1">
            <input
              type="text"
              value={syncRepo}
              onChange={(e) => setSyncRepo(e.target.value)}
              placeholder="仓库名，例如 KnoWsea/jiuyue-cinema-sync"
              className="w-full rounded-xl border border-[var(--border-soft)] bg-[#FFF9F1] px-3 py-2 text-xs font-bold text-[#3D261C] outline-none"
            />
            <input
              type="password"
              value={syncToken}
              onChange={(e) => setSyncToken(e.target.value)}
              placeholder="GitHub Fine-grained Token（留空保存即解绑）"
              className="w-full rounded-xl border border-[var(--border-soft)] bg-[#FFF9F1] px-3 py-2 text-xs font-bold text-[#3D261C] outline-none"
            />
            <button
              type="button"
              data-tv-focusable="true"
              disabled={savingSync}
              onClick={() => void handleSaveSync()}
              className="bistro-btn-primary w-full py-2 text-xs font-extrabold"
            >
              {savingSync ? '校验中…' : '保存进度同步配置'}
            </button>
          </div>
        )}
      </section>
    </div>
  );
};
