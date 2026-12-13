import React, { useMemo, useState } from 'react';
import {
  ArrowDownUp,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  Film,
  Loader2,
  Play,
  RefreshCw,
  Star,
  User,
} from 'lucide-react';
import { CloudImage } from '../components/CloudImage';
import { formatDuration } from '../engine/progressService';
import { useCinema } from '../store/useCinemaStore';

interface ShowDetailPageProps {
  rootId: string;
}

export const ShowDetailPage: React.FC<ShowDetailPageProps> = ({ rootId }) => {
  const {
    isTv,
    roots,
    shows,
    scanningIds,
    scanRoot,
    progressMap,
    prefs,
    updatePrefs,
    navigate,
    goBack,
  } = useCinema();

  const root = roots.find((r) => r.id === rootId);
  const show = shows[rootId];
  const scanning = Boolean(scanningIds[rootId]);

  const [selectedSeasonKey, setSelectedSeasonKey] = useState<string>('');
  const [expandPlot, setExpandPlot] = useState(false);

  const seasons = show?.seasons || [];
  const activeSeason = useMemo(() => {
    if (!seasons.length) return null;
    return seasons.find((s) => s.key === selectedSeasonKey) || seasons[0];
  }, [seasons, selectedSeasonKey]);

  const displayEpisodes = useMemo(() => {
    if (!activeSeason) return [];
    const list = activeSeason.episodes;
    return prefs.episodeSortDesc ? [...list].reverse() : list;
  }, [activeSeason, prefs.episodeSortDesc]);

  // 找本节目最近一次播放记录，用来渲染主按钮「继续播放 第X季 1、xxx 22:25」
  const resumeTarget = useMemo(() => {
    if (!show) return null;
    const recent = Object.values(progressMap)
      .filter((p) => p.rootId === rootId && !p.finished && p.position >= 5)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (recent) {
      const s = show.seasons.find((x) => x.key === recent.seasonKey) || show.seasons.find((x) => x.episodes.some((e) => e.fileId === recent.fileId));
      if (s) {
        const idx = s.episodes.findIndex((e) => e.fileId === recent.fileId);
        if (idx >= 0) {
          return { season: s, episode: s.episodes[idx], index: idx, progress: recent };
        }
      }
    }
    const firstSeason = activeSeason || show.seasons[0];
    if (firstSeason && firstSeason.episodes.length > 0) {
      return { season: firstSeason, episode: firstSeason.episodes[0], index: 0, progress: null };
    }
    return null;
  }, [show, progressMap, rootId, activeSeason]);

  if (!root) {
    return (
      <div className="p-8 text-center space-y-3">
        <div className="text-sm font-extrabold text-[#3D261C]">未找到该片库目录</div>
        <button type="button" onClick={goBack} className="bistro-btn-primary px-4 py-2 text-xs font-extrabold">
          返回片库
        </button>
      </div>
    );
  }

  const meta = show?.meta;
  const ratingBadge = meta?.rating
    ? {
        tag:
          meta.ratingSource?.toLowerCase() === 'douban'
            ? '豆'
            : meta.ratingSource?.toLowerCase() === 'imdb'
              ? 'IMDb'
              : '★',
        val: meta.rating.toFixed(1),
      }
    : null;

  return (
    <div className={`min-h-screen ${isTv ? 'pb-16' : 'pb-28 md:pb-14'}`}>
      {/* 顶部 Emby + 暖光风格头图 */}
      <div className="relative h-60 sm:h-72 md:h-80 w-full overflow-hidden bg-[#2E1E16]">
        <CloudImage
          fileId={show?.fanartFileId || show?.posterFileId}
          directUrl={show?.fallbackImage}
          alt={root.name}
          className="h-full w-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-black/45 via-black/25 to-[#FFF9F1]" />

        {/* 悬浮返回 & 刷新 */}
        <div className="absolute inset-x-0 top-0 safe-top px-4 md:px-6 pt-3 flex items-center justify-between">
          <button
            type="button"
            data-tv-focusable="true"
            onClick={goBack}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-md hover:bg-black/65 cursor-pointer"
            aria-label="返回"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
          <button
            type="button"
            data-tv-focusable="true"
            disabled={scanning}
            onClick={() => void scanRoot(root.id, false)}
            className="inline-flex items-center gap-1.5 rounded-full bg-black/45 px-3.5 py-2 text-xs font-extrabold text-white backdrop-blur-md hover:bg-black/65 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
            {scanning ? '扫描中' : '重新扫描'}
          </button>
        </div>
      </div>

      {/* 主体内容 */}
      <div className={`mx-auto ${isTv ? 'max-w-7xl px-8' : 'max-w-md md:max-w-5xl px-4 md:px-6'} -mt-14 relative z-10 space-y-6`}>
        {/* 标题 + 元数据（参考用户截图） */}
        <section className="space-y-3">
          <div className="flex items-end gap-4">
            {show?.posterFileId && (
              <div className="hidden sm:block h-36 w-24 shrink-0 overflow-hidden rounded-2xl border-2 border-white shadow-lg bg-[#2A1C15]">
                <CloudImage fileId={show.posterFileId} alt={root.name} className="h-full w-full object-cover" />
              </div>
            )}
            <div className="min-w-0 flex-1 space-y-1.5">
              <h1 className="text-2xl md:text-3xl font-extrabold text-[#3D261C] tracking-tight">
                {root.name}
                {activeSeason && seasons.length > 1 ? ` ${activeSeason.label}` : ''}
              </h1>
              {meta?.title && meta.title !== root.name && (
                <div className="text-xs font-bold text-[#7D6354]">{meta.title}</div>
              )}

              {/* 评分 | 首播日期 | 共 N 集 | 类型 */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-bold text-[#6E5547] tabular-nums">
                {ratingBadge && (
                  <span className="inline-flex items-center gap-1 font-extrabold text-[#217D53]">
                    <span className="rounded bg-[#2E9E6B] px-1.5 py-0.5 text-[10px] text-white">{ratingBadge.tag}</span>
                    {ratingBadge.val}
                  </span>
                )}
                {(meta?.premiered || meta?.year) && (
                  <span className="inline-flex items-center gap-1">
                    <Calendar className="h-3.5 w-3.5 text-[#A48A78]" />
                    {meta.premiered || meta.year}
                  </span>
                )}
                {activeSeason && (
                  <span>
                    本季 {activeSeason.episodes.length} 集（库中共 {show?.episodeCount || 0} 集）
                  </span>
                )}
                {meta?.genres && meta.genres.length > 0 && (
                  <span className="rounded-full bg-[#FFF0ED] px-2 py-0.5 text-[11px] font-extrabold text-[#B93B37]">
                    {meta.genres.slice(0, 3).join(' / ')}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* 简介 */}
          {meta?.plot && (
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => setExpandPlot((v) => !v)}
              className="w-full text-left rounded-2xl bg-white/80 border border-[var(--border-soft)] px-3.5 py-2.5 text-xs font-medium text-[#5D4336] leading-relaxed cursor-pointer"
            >
              <p className={expandPlot ? '' : 'line-clamp-2'}>{meta.plot}</p>
            </button>
          )}

          {/* 大号主播放按钮（继续播放 / 开始播放） */}
          {resumeTarget && (
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() =>
                navigate({
                  name: 'player',
                  rootId: root.id,
                  seasonKey: resumeTarget.season.key,
                  fileId: resumeTarget.episode.fileId,
                })
              }
              className="bistro-btn-primary w-full md:w-auto md:min-w-[320px] px-6 py-3.5 text-sm md:text-base font-extrabold flex items-center justify-center gap-2.5 tabular-nums"
            >
              <Play className="h-5 w-5 fill-current shrink-0" />
              <span className="truncate">
                {resumeTarget.progress
                  ? `继续播放 ${resumeTarget.season.label} · ${resumeTarget.index + 1}、${resumeTarget.episode.title} (${formatDuration(resumeTarget.progress.position)})`
                  : `开始播放 ${resumeTarget.index + 1}、${resumeTarget.episode.title}`}
              </span>
            </button>
          )}
        </section>

        {/* 季标签 + 排序切换 */}
        {seasons.length > 0 && (
          <section className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
                {seasons.map((s) => {
                  const active = activeSeason?.key === s.key;
                  return (
                    <button
                      key={s.key}
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => setSelectedSeasonKey(s.key)}
                      className={`shrink-0 rounded-2xl px-4 py-2 text-sm font-extrabold transition-all cursor-pointer ${
                        active
                          ? 'bg-[var(--primary)] text-white shadow-[0_3px_0_var(--primary-dark)]'
                          : 'bg-white border border-[var(--border-soft)] text-[#6E5547] hover:bg-[#FFF3E4]'
                      }`}
                    >
                      {s.label}
                      <span className={`ml-1.5 text-[11px] tabular-nums ${active ? 'text-white/85' : 'text-[#9A7F6E]'}`}>
                        {s.episodes.length}
                      </span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => updatePrefs({ episodeSortDesc: !prefs.episodeSortDesc })}
                className="bistro-btn-soft shrink-0 inline-flex items-center gap-1 px-3 py-2 text-xs font-extrabold text-[#5D4336]"
              >
                <ArrowDownUp className="h-3.5 w-3.5" />
                {prefs.episodeSortDesc ? '日期倒序' : '日期正序'}
              </button>
            </div>

            {/* 单集卡片网格：16:9 封面 + 简洁标题「1、xxx」（不写“第1集”）+ 小字日期 */}
            <div
              className={`grid gap-3 md:gap-4 ${
                isTv ? 'grid-cols-4' : 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4'
              }`}
            >
              {displayEpisodes.map((ep, idx) => {
                const prog = progressMap[ep.fileId];
                const pct =
                  prog && prog.duration > 0 ? Math.min(100, Math.round((prog.position / prog.duration) * 100)) : 0;
                const displayNumber = prefs.episodeSortDesc ? displayEpisodes.length - idx : idx + 1;
                return (
                  <button
                    key={ep.fileId}
                    type="button"
                    data-tv-focusable="true"
                    onClick={() =>
                      navigate({
                        name: 'player',
                        rootId: root.id,
                        seasonKey: activeSeason!.key,
                        fileId: ep.fileId,
                      })
                    }
                    className="tv-card group bistro-card overflow-hidden text-left cursor-pointer flex flex-col"
                  >
                    <div className="relative aspect-video w-full overflow-hidden bg-[#2A1C15]">
                      <CloudImage
                        fileId={ep.coverFileId || show?.fanartFileId}
                        directUrl={ep.thumbUrl}
                        fallbackUrl={show?.fallbackImage}
                        alt={ep.title}
                        className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                        placeholder={<Film className="h-6 w-6 text-[#C9A88E]" />}
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
                      <div className="absolute inset-0 flex items-center justify-center opacity-85 group-hover:opacity-100">
                        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-xs">
                          <Play className="h-4 w-4 fill-current ml-0.5" />
                        </span>
                      </div>

                      {prog?.finished ? (
                        <span className="absolute right-2 top-2 inline-flex items-center gap-0.5 rounded-full bg-[#2E9E6B] px-1.5 py-0.5 text-[10px] font-extrabold text-white">
                          <CheckCircle2 className="h-3 w-3" />
                          已看
                        </span>
                      ) : prog && prog.position >= 5 ? (
                        <span className="absolute right-1.5 bottom-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-extrabold text-white tabular-nums">
                          {formatDuration(prog.position)}
                          {prog.duration > 0 ? `/${formatDuration(prog.duration)}` : ''}
                        </span>
                      ) : null}

                      {pct > 0 && !prog?.finished && (
                        <div className="absolute inset-x-0 bottom-0 h-1 bg-white/30">
                          <div className="h-full bg-[#D9534F]" style={{ width: `${Math.max(4, pct)}%` }} />
                        </div>
                      )}
                    </div>

                    <div className="p-2.5 space-y-0.5 flex-1">
                      <div className="text-xs md:text-sm font-extrabold text-[#3D261C] line-clamp-2 leading-snug">
                        {displayNumber}、{ep.title}
                      </div>
                      {ep.date && (
                        <div className="text-[10px] font-bold text-[#9A7F6E] tabular-nums">{ep.date}</div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {!show && scanning && (
          <div className="bistro-card p-10 flex flex-col items-center gap-2 text-xs font-bold text-[#7D6354]">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--primary)]" />
            正在扫描目录与刮削信息…
          </div>
        )}

        {/* 相关演员 / 成员（圆形头像行，严格对齐截图） */}
        {meta?.actors && meta.actors.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-base font-extrabold text-[#3D261C] flex items-center gap-1.5">
              <Star className="h-4 w-4 text-[#E8922D]" />
              相关成员 / 演员
            </h2>
            <div className="flex gap-4 overflow-x-auto pb-2 no-scrollbar">
              {meta.actors.map((actor, i) => (
                <div key={`${actor.name}-${i}`} className="shrink-0 w-20 flex flex-col items-center text-center gap-1.5">
                  <div className="h-18 w-18 overflow-hidden rounded-full border-2 border-white shadow-md bg-[#F3E2D2]">
                    <CloudImage
                      fileId={actor.thumbFileId}
                      directUrl={actor.thumb}
                      alt={actor.name}
                      className="h-full w-full object-cover"
                      placeholder={<User className="h-7 w-7 text-[#A48A78]" />}
                    />
                  </div>
                  <div className="text-xs font-extrabold text-[#3D261C] line-clamp-1 w-full">{actor.name}</div>
                  {actor.role && (
                    <div className="text-[10px] font-bold text-[#8C705F] line-clamp-1 w-full">饰 {actor.role}</div>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
