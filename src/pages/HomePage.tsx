import React, { useMemo } from 'react';
import {
  Cloud,
  Film,
  FolderHeart,
  Loader2,
  LogIn,
  Play,
  RefreshCw,
  Settings,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { CloudImage } from '../components/CloudImage';
import { PetMascot } from '../components/PetMascot';
import { isEpisodeWatched } from '../engine/library';
import { formatDuration } from '../engine/progressService';
import { useCinema } from '../store/useCinemaStore';
import type { Episode, PlaybackProgress, Season, ShowData } from '../types';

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
    loginCloud,
    accountSession,
    openAccountModal,
    roots,
    shows,
    scanningIds,
    discoveringRoots,
    discoverAndScanBackupRoots,
    progressMap,
    availableUpdate,
    navigate,
    switchTab,
  } = useCinema();

  const anyScanning = discoveringRoots || Object.values(scanningIds).some(Boolean);
  const cloudLoggedIn = authStatus === 'logged_in';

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

  return (
    <div
      className={`mx-auto ${isTv ? 'max-w-7xl px-8 pt-6 pb-12' : 'max-w-md md:max-w-5xl px-4 md:px-6 pt-4 md:pt-6 pb-28 md:pb-12'} space-y-5`}
    >
      {/* 舒展顶栏：第一行只放品牌与刷新，第二行放云盘状态与账号胶囊，彻底消除手机端挤压 */}
      <header className="bistro-card p-3.5 md:p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <PetMascot variant="duo" className="h-10 w-10 rounded-xl border border-white/20" />
            <h1 className="text-lg font-extrabold text-white whitespace-nowrap">四宝影院</h1>
          </div>

          <div data-tv-row="true" className="flex items-center gap-2 shrink-0">
            {isTv && (
              <>
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => switchTab('library')}
                  className="bistro-btn-soft inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-extrabold whitespace-nowrap"
                >
                  <FolderHeart className="h-3.5 w-3.5" />
                  <span>目录</span>
                </button>
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => switchTab('settings')}
                  className="relative bistro-btn-soft inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-extrabold whitespace-nowrap"
                >
                  <Settings className="h-3.5 w-3.5" />
                  <span>设置</span>
                  {availableUpdate && (
                    <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-white ring-2 ring-[#101A26]" />
                  )}
                </button>
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={openAccountModal}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-extrabold cursor-pointer whitespace-nowrap border ${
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

            {cloudLoggedIn ? (
              <button
                type="button"
                data-tv-focusable="true"
                disabled={anyScanning}
                onClick={() => void discoverAndScanBackupRoots(false)}
                className="bistro-btn-soft inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-extrabold disabled:opacity-60 whitespace-nowrap"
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
                className="bistro-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-extrabold whitespace-nowrap"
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
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => void loginCloud()}
                  className="bistro-btn-primary inline-flex items-center gap-2 px-6 py-3 text-sm font-extrabold"
                >
                  <Cloud className="h-4 w-4" />
                  立即登录天翼云盘
                </button>
              </div>
            </div>
          </section>
        )
      ) : (
        <>
          {/* 继续观看（每部片只保留 1 条最新记录；TV 版与片库保持完全一致的 w-64 16:9 尺寸） */}
          {continueList.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-extrabold text-white">继续观看</h2>
                <span className="text-[11px] font-bold text-white/65">每部影片显示最新进度</span>
              </div>
              <div data-tv-row="true" className="flex gap-4 overflow-x-auto pb-2 pt-1 no-scrollbar">
                {continueList.map(({ show, season, episode, index, progress }) => {
                  const pct =
                    progress.duration > 0
                      ? Math.min(100, Math.max(4, Math.round((progress.position / progress.duration) * 100)))
                      : 8;
                  return (
                    <button
                      key={show.root.id}
                      type="button"
                      data-tv-focusable="true"
                      onClick={() =>
                        navigate({
                          name: 'player',
                          rootId: show.root.id,
                          seasonKey: season.key,
                          fileId: episode.fileId,
                        })
                      }
                      className={`tv-card group shrink-0 bistro-card overflow-hidden text-left cursor-pointer flex flex-col ${
                        isTv ? 'w-64' : 'w-60 sm:w-64'
                      }`}
                    >
                      <div className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'aspect-video'}`}>
                        <CloudImage
                          fileId={episode.coverFileId}
                          directUrl={episode.thumbUrl}
                          fallbackUrl={show.fallbackImage}
                          alt={episode.title}
                          className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
                        <div className="absolute inset-0 flex items-center justify-center">
                          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/90 text-[#18222F] shadow-lg">
                            <Play className="h-5 w-5 fill-current ml-0.5" />
                          </span>
                        </div>
                        <span className="absolute right-2 bottom-2 rounded-lg bg-black/75 px-2 py-0.5 text-[10px] font-extrabold text-white tabular-nums">
                          {formatDuration(progress.position)}
                          {progress.duration > 0 ? ` / ${formatDuration(progress.duration)}` : ''}
                        </span>
                      </div>

                      {/* 封面下方清晰进度条（白灰色已播 + 透明白底轨） */}
                      <div className="h-1.5 w-full overflow-hidden" style={{ backgroundColor: 'rgba(255, 255, 255, 0.22)' }}>
                        <div className="h-full" style={{ width: `${pct}%`, backgroundColor: 'rgba(226, 229, 234, 0.92)' }} />
                      </div>

                      <div className="tv-card-body p-3 space-y-0.5">
                        <div className="text-[11px] font-extrabold text-white/75 truncate">
                          {show.root.name} · {season.label}
                        </div>
                        <div className="text-xs font-extrabold text-white truncate">
                          {index + 1}、{episode.title}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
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
                    ? 'flex flex-wrap gap-4 pt-1'
                    : 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5 md:gap-4'
                }
              >
                {roots.map((root) => {
                  const show = shows[root.id];
                  const scanning = Boolean(scanningIds[root.id]);
                  return (
                    <button
                      key={root.id}
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => navigate({ name: 'show', rootId: root.id })}
                      className={`tv-card group bistro-card overflow-hidden text-left cursor-pointer flex flex-col ${
                        isTv ? 'w-64 shrink-0' : 'w-full'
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
                          alt={root.name}
                          className="h-full w-full object-cover object-center group-hover:scale-105 transition-transform duration-300"
                          placeholder={
                            <div className="flex flex-col items-center gap-2 p-4 text-center">
                              <Film className="h-8 w-8 text-white/50" />
                              <span className="text-xs font-extrabold text-white/75">{root.name}</span>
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

                      <div className="tv-card-body p-3 space-y-0.5">
                        <div className="text-sm font-extrabold text-white truncate">{root.name}</div>
                        {((show?.meta.title && show.meta.title !== root.name) || show?.meta.year) && (
                          <div className="text-[11px] font-bold text-white/70 truncate">
                            {show?.meta.title && show.meta.title !== root.name
                              ? show.meta.title
                              : show?.meta.year}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
};
