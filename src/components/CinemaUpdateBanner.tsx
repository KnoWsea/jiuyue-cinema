import React from 'react';
import { Loader2, Sparkles, X } from 'lucide-react';
import { useCinema } from '../store/useCinemaStore';
import { PetMascot } from './PetMascot';

function formatSpeed(bps?: number): string {
  if (!bps || bps <= 0) return '';
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${Math.round(bps / 1024)} KB/s`;
}

/**
 * 与「老丢丢背诵」「饼饼小厨房」同款的顶部极速热更新弹窗：打开 App 自动检测，一键秒更
 */
export const CinemaUpdateBanner: React.FC = () => {
  const {
    isTv,
    showUpdateBanner,
    availableUpdate,
    updateNeedsApk,
    updatingApp,
    updateProgress,
    applyUpdateNow,
    dismissUpdateBanner,
  } = useCinema();

  if (!showUpdateBanner || !availableUpdate) return null;

  const ver = availableUpdate.bundleVersion || availableUpdate.appVersion;
  const pct = updateProgress && updateProgress.progress >= 0 ? updateProgress.progress : null;
  const speed = formatSpeed(updateProgress?.speedBytesPerSec);

  const subtitle = updatingApp
    ? [updateNeedsApk ? '高速下载安装包' : '免重装热更中', pct !== null ? `${pct}%` : '', speed].filter(Boolean).join(' · ')
    : availableUpdate.releaseNotes?.[0] ||
      availableUpdate.releaseTitle ||
      (updateNeedsApk ? '含原生能力升级，点击下载安装' : '免重装极速热更新，点击右侧秒更');

  return (
    <div
      className={`fixed inset-x-0 top-0 z-50 px-3 ${isTv ? 'px-6' : 'md:pl-56 lg:pl-64 md:pr-6'} pt-2 safe-top pointer-events-none flex justify-center`}
      role="dialog"
      aria-label="发现新版本"
    >
      <div
        className="pointer-events-auto w-full max-w-md md:max-w-lg animate-slide-down-pop overflow-hidden rounded-[22px] border border-white/25 backdrop-blur-md shadow-[0_14px_34px_rgba(0,0,0,0.45)] text-white"
        style={{ backgroundColor: 'rgba(18, 30, 44, 0.92)' }}
      >
        <div className="px-3.5 py-2.5 flex items-center gap-2.5">
          <PetMascot variant="celebrate" className="h-10 w-10 rounded-xl shrink-0" />

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-extrabold text-white shrink-0">
                {updateNeedsApk ? `安装包 v${ver}` : `热更新 v${ver}`}
              </span>
              <span className="text-xs font-extrabold text-white truncate">
                {availableUpdate.releaseTitle || '发现四宝影院更新'}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] font-medium text-white/75 truncate tabular-nums">
              {subtitle}
            </p>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              data-tv-focusable="true"
              disabled={updatingApp}
              onClick={() => void applyUpdateNow()}
              className="bistro-btn-primary inline-flex items-center gap-1 px-3 py-2 text-xs font-extrabold disabled:opacity-70 tabular-nums"
            >
              {updatingApp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              {updatingApp ? (pct !== null ? `${pct}%` : '更新中') : updateNeedsApk ? '升级' : '秒更'}
            </button>
            {!updatingApp && (
              <button
                type="button"
                data-tv-focusable="true"
                onClick={dismissUpdateBanner}
                className="flex h-8 w-8 items-center justify-center rounded-full text-white/70 hover:bg-white/15 cursor-pointer"
                aria-label="稍后再说"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {updatingApp && (
          <div className="h-1.5 w-full bg-white/15">
            <div
              className="h-full bg-white transition-all duration-150"
              style={{ width: `${pct !== null ? Math.max(8, pct) : 35}%` }}
            />
          </div>
        )}
      </div>
    </div>
  );
};
