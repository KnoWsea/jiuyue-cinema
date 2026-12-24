import React from 'react';
import { ChevronLeft, Folder, Info, RefreshCw } from 'lucide-react';
import { getShowDisplayTitles } from '../engine/library';
import { useCinema } from '../store/useCinemaStore';

export const LibraryPage: React.FC = () => {
  const {
    isTv,
    authStatus,
    loginCloud,
    roots,
    shows,
    scanningIds,
    discoveringRoots,
    scanRoot,
    discoverAndScanBackupRoots,
    navigate,
    switchTab,
  } = useCinema();

  const anyScanning = discoveringRoots || Object.values(scanningIds).some(Boolean);

  return (
    <div className={`mx-auto ${isTv ? 'max-w-5xl px-8 pt-6 pb-12' : 'max-w-md md:max-w-3xl px-4 md:px-6 pt-4 md:pt-6 pb-28 md:pb-12'} space-y-4`}>
      <header className="bistro-card p-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {isTv && (
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => switchTab('home')}
              className="bistro-btn-soft flex h-9 w-9 items-center justify-center shrink-0"
              aria-label="返回片库"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
          )}
          <div className="min-w-0">
            <h1 className="text-base font-extrabold text-white">云盘片库目录</h1>
            <div className="text-[11px] font-bold text-white/70">默认自动扫描 /我的备份 下所有视频文件夹</div>
          </div>
        </div>
        {authStatus === 'logged_in' ? (
          <button
            type="button"
            data-tv-focusable="true"
            disabled={anyScanning}
            onClick={() => void discoverAndScanBackupRoots(false)}
            className="bistro-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-extrabold shrink-0 whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${anyScanning ? 'animate-spin' : ''}`} />
            {anyScanning ? '扫描中' : '扫描目录'}
          </button>
        ) : (
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => void loginCloud()}
            className="bistro-btn-primary px-3.5 py-2 text-xs font-extrabold shrink-0 whitespace-nowrap"
          >
            登录天翼云盘
          </button>
        )}
      </header>

      <section className="space-y-2.5">
        {authStatus !== 'logged_in' ? (
          <div className="bistro-card p-6 text-center text-xs font-bold text-white/75">
            请先登录天翼云盘，登录后自动展示 <code className="bg-white/15 px-1 rounded text-white">/我的备份</code> 下的影视目录。
          </div>
        ) : roots.length === 0 ? (
          <div className="bistro-card p-6 text-center text-xs font-bold text-white/75">
            {anyScanning
              ? '正在自动扫描 /我的备份 下的视频文件夹…'
              : '暂未在 /我的备份 下检测到包含视频的文件夹，放入后点击右上角「扫描目录」即可。'}
          </div>
        ) : (
          roots.map((r) => {
            const show = shows[r.id];
            const scanning = Boolean(scanningIds[r.id]);
            const { primary: displayTitle, secondary: subTitle } = getShowDisplayTitles(r.name, show?.meta);
            return (
              <div key={r.id} className="bistro-card p-3.5 flex items-center justify-between gap-3">
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => navigate({ name: 'show', rootId: r.id })}
                  className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white/12 text-[#FFD666] shrink-0">
                    <Folder className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold text-white truncate">{displayTitle}</div>
                    <div className="text-[11px] font-medium text-white/70 truncate tabular-nums">
                      {subTitle && subTitle !== r.path ? `${subTitle} · ` : ''}
                      {r.path} {show ? `· ${show.seasons.length} 季 / ${show.episodeCount} 集` : ''}
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  data-tv-focusable="true"
                  disabled={scanning || authStatus !== 'logged_in'}
                  onClick={() => void scanRoot(r.id, false)}
                  className="bistro-btn-soft p-2.5 text-white disabled:opacity-50 shrink-0"
                  aria-label="重新扫描"
                >
                  <RefreshCw className={`h-4 w-4 ${scanning ? 'animate-spin' : ''}`} />
                </button>
              </div>
            );
          })
        )}
      </section>

      <section className="bistro-card p-4 space-y-2 text-xs font-bold text-white/75 leading-relaxed">
        <div className="flex items-center gap-1.5 text-white font-extrabold">
          <Info className="h-4 w-4 text-[#FFD666]" />
          自动发现与刮削文件约定（兼容 Emby / Kodi）
        </div>
        <ul className="list-disc pl-5 space-y-1 text-[11px]">
          <li>
            以后所有影片直接放进天翼云盘 <code className="bg-white/15 px-1 rounded text-white">/我的备份/&lt;节目名&gt;/</code> 即可自动识别，无需手动添加。
          </li>
          <li>
            节目根目录放 <code className="bg-white/15 px-1 rounded text-white">tvshow.nfo</code>、<code className="bg-white/15 px-1 rounded text-white">poster.jpg</code>、<code className="bg-white/15 px-1 rounded text-white">fanart.jpg</code> 与 <code className="bg-white/15 px-1 rounded text-white">.actors/演员名.jpg</code>。
          </li>
          <li>
            子目录自动识别 <code className="bg-white/15 px-1 rounded text-white">第1季</code>、<code className="bg-white/15 px-1 rounded text-white">S01</code> 或年份（<code className="bg-white/15 px-1 rounded text-white">2022</code> / <code className="bg-white/15 px-1 rounded text-white">2023</code>）；同目录放置与视频同名的 <code className="bg-white/15 px-1 rounded text-white">.jpg</code> 即作为该集高清帧封面。
          </li>
        </ul>
      </section>
    </div>
  );
};
