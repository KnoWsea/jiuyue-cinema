import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronLeft,
  Film,
  Loader2,
  Play,
  RefreshCw,
  Star,
  User,
} from 'lucide-react';
import { CloudImage } from '../components/CloudImage';
import { isEpisodeWatched } from '../engine/library';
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
    navigate,
    goBack,
  } = useCinema();

  const root = roots.find((r) => r.id === rootId);
  const show = shows[rootId];
  const scanning = Boolean(scanningIds[rootId]);

  const [selectedSeasonKey, setSelectedSeasonKey] = useState<string>('');
  const [expandPlot, setExpandPlot] = useState(false);

  const epRowRef = useRef<HTMLDivElement | null>(null);
  const epCardRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const seasons = show?.seasons || [];
  const activeSeason = useMemo(() => {
    if (!seasons.length) return null;
    return seasons.find((s) => s.key === selectedSeasonKey) || seasons[0];
  }, [seasons, selectedSeasonKey]);

  const displayEpisodes = activeSeason?.episodes || [];

  // 找出当前分类（季）中最近一次有观看记录的那一集
  const lastWatchedInSeasonId = useMemo(() => {
    if (!activeSeason) return null;
    let bestId: string | null = null;
    let bestUpdated = 0;
    for (const ep of activeSeason.episodes) {
      const p = progressMap[ep.fileId];
      if (!p) continue;
      if (p.finished || p.position >= 5) {
        if ((p.updatedAt || 0) >= bestUpdated) {
          bestUpdated = p.updatedAt || 0;
          bestId = ep.fileId;
        }
      }
    }
    return bestId;
  }, [activeSeason, progressMap]);

  // 切换分类（季）或首次进入时：自动将该分类上次观看的那一集滚动到中间；
  // 若是第一集或最后几集，clamp 到 [0, maxScroll]，保持自然贴边展示。
  useEffect(() => {
    if (!activeSeason) return;
    const scrollToTarget = () => {
      const row = epRowRef.current;
      if (!row) return;
      if (!lastWatchedInSeasonId) {
        row.scrollLeft = 0;
        return;
      }
      const card = epCardRefs.current[lastWatchedInSeasonId];
      if (!card) {
        row.scrollLeft = 0;
        return;
      }
      const maxScroll = Math.max(0, row.scrollWidth - row.clientWidth);
      const centered = card.offsetLeft + card.offsetWidth / 2 - row.clientWidth / 2;
      row.scrollLeft = Math.max(0, Math.min(maxScroll, centered));
    };

    const raf = window.requestAnimationFrame(scrollToTarget);
    const t = window.setTimeout(scrollToTarget, 80);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t);
    };
  }, [activeSeason?.key, lastWatchedInSeasonId]);

  // 找本节目最近一次未播完的播放记录，用来渲染主按钮「继续播放」
  const resumeTarget = useMemo(() => {
    if (!show) return null;
    const recent = Object.values(progressMap)
      .filter((p) => p.rootId === rootId && !isEpisodeWatched(p) && p.position >= 5)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (recent) {
      const s =
        show.seasons.find((x) => x.key === recent.seasonKey) ||
        show.seasons.find((x) => x.episodes.some((e) => e.fileId === recent.fileId));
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
      <div className="relative h-52 sm:h-64 md:h-72 w-full overflow-hidden bg-[#2E1E16]">
        <CloudImage
          fileId={show?.fanartFileId || show?.posterFileId}
          directUrl={show?.fallbackImage}
          alt={root.name}
          className="h-full w-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-black/45 via-black/20 to-[#FFF9F1]" />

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
      <div className={`mx-auto ${isTv ? 'max-w-7xl px-8' : 'max-w-md md:max-w-5xl px-4 md:px-6'} -mt-14 relative z-10 space-y-5`}>
        {/* 标题 + 元数据 + 主播放按钮 */}
        <section className="space-y-3">
          <div className="flex items-end gap-4">
            {show?.posterFileId && (
              <div className="hidden sm:block h-36 w-24 shrink-0 overflow-hidden rounded-2xl border-2 border-white shadow-lg bg-white">
                <CloudImage fileId={show.posterFileId} alt={root.name} className="h-full w-full object-cover" />
              </div>
            )}
            <div className="min-w-0 flex-1 space-y-1.5">
              <h1 className="text-2xl md:text-3xl font-extrabold text-[#3D261C] tracking-tight">
                {root.name}
                {activeSeason && seasons.length > 1 ? ` · ${activeSeason.label}` : ''}
              </h1>
              {meta?.title && meta.title !== root.name && (
                <div className="text-xs font-bold text-[#7D6354]">{meta.title}</div>
              )}

              <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-[#6E5547] tabular-nums">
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
                {show && (
                  <span>
                    共 {seasons.length} 季 · {show.episodeCount} 集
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

          {meta?.plot && (
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => setExpandPlot((v) => !v)}
              className="w-full text-left rounded-2xl bg-white/85 border border-[var(--border-soft)] px-3.5 py-2.5 text-xs font-medium text-[#5D4336] leading-relaxed cursor-pointer"
            >
              <p className={expandPlot ? '' : 'line-clamp-2'}>{meta.plot}</p>
            </button>
          )}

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
              className="bistro-btn-primary w-full md:w-auto md:min-w-[320px] px-5 py-3 text-sm font-extrabold flex items-center justify-center gap-2 tabular-nums"
            >
              <Play className="h-4 w-4 fill-current shrink-0" />
              <span className="truncate">
                {resumeTarget.progress
                  ? `继续播放 ${resumeTarget.season.label} · ${resumeTarget.index + 1}、${resumeTarget.episode.title} (${formatDuration(resumeTarget.progress.position)})`
                  : `开始播放 ${resumeTarget.index + 1}、${resumeTarget.episode.title}`}
              </span>
            </button>
          )}
        </section>

        {/* 相关成员 / 演员（置于分季与剧集上方） */}
        {meta?.actors && meta.actors.length > 0 && (
          <section className="space-y-2.5">
            <h2 className="text-sm md:text-base font-extrabold text-[#3D261C] flex items-center gap-1.5">
              <Star className="h-4 w-4 text-[#E8922D]" />
              相关成员 / 演员
            </h2>
            <div className="flex gap-3.5 overflow-x-auto pb-1.5 no-scrollbar">
              {meta.actors.map((actor, i) => (
                <div key={`${actor.name}-${i}`} className="shrink-0 w-18 md:w-20 flex flex-col items-center text-center gap-1">
                  <div className="h-16 w-16 md:h-18 md:w-18 overflow-hidden rounded-full border-2 border-white shadow-md bg-[#F3E2D2]">
                    <CloudImage
                      fileId={actor.thumbFileId}
                      directUrl={actor.thumb}
                      alt={actor.name}
                      className="h-full w-full object-cover"
                      placeholder={<User className="h-6 w-6 text-[#A48A78]" />}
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

        {/* 季标签 + 单排横向剧集列表（切季自动定位上次观看集到中间） */}
        {seasons.length > 0 && (
          <section className="space-y-3">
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

            <div ref={epRowRef} className="relative flex gap-3.5 overflow-x-auto pb-3 pt-1 no-scrollbar">
              {displayEpisodes.map((ep, idx) => {
                const prog = progressMap[ep.fileId];
                const watched = isEpisodeWatched(prog);
                const hasProgress = Boolean(prog && (watched || prog.position >= 5));
                const pct = watched
                  ? 100
                  : prog && prog.duration > 0
                    ? Math.min(100, Math.max(4, Math.round((prog.position / prog.duration) * 100)))
                    : prog && prog.position >= 5
                      ? 8
                      : 0;
                return (
                  <button
                    key={ep.fileId}
                    ref={(el) => {
                      epCardRefs.current[ep.fileId] = el;
                    }}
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
                    className={`tv-card group shrink-0 bistro-card overflow-hidden text-left cursor-pointer flex flex-col ${
                      isTv ? 'w-64' : 'w-52 sm:w-60 md:w-64'
                    }`}
                  >
                    <div className={`relative w-full overflow-hidden bg-[#2A1C15] ${isTv ? 'h-36' : 'aspect-video'}`}>
                      <CloudImage
                        fileId={ep.coverFileId}
                        directUrl={ep.thumbUrl}
                        fallbackUrl={show?.fallbackImage}
                        alt={ep.title}
                        className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                        placeholder={<Film className="h-6 w-6 text-[#C9A88E]" />}
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
                      <div className="absolute inset-0 flex items-center justify-center opacity-80 group-hover:opacity-100">
                        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-xs">
                          <Play className="h-4 w-4 fill-current ml-0.5" />
                        </span>
                      </div>

                      {/* 看完 >= 95% 右上角显示绿色小勾 ✓ */}
                      {watched ? (
                        <span
                          className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-[#2E9E6B] text-white shadow-md ring-2 ring-white/80"
                          title="已看完"
                          aria-label="已看完"
                        >
                          <Check className="h-3.5 w-3.5" strokeWidth={3} />
                        </span>
                      ) : prog && prog.position >= 5 ? (
                        <span className="absolute right-1.5 bottom-1.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-extrabold text-white tabular-nums">
                          {formatDuration(prog.position)}
                          {prog.duration > 0 ? `/${formatDuration(prog.duration)}` : ''}
                        </span>
                      ) : null}
                    </div>

                    {/* 看过的视频：封面正下方显示清晰进度条（未看完红条、已看完满格绿条） */}
                    {hasProgress && (
                      <div className="h-1.5 w-full bg-[#EFE0CF] overflow-hidden">
                        <div
                          className={`h-full transition-all ${watched ? 'bg-[#2E9E6B]' : 'bg-[#D9534F]'}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}

                    <div className="tv-card-body p-2.5 space-y-0.5 flex-1">
                      <div className="text-xs md:text-sm font-extrabold text-[#3D261C] line-clamp-2 leading-snug">
                        {idx + 1}、{ep.title}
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
      </div>
    </div>
  );
};
