import React from 'react';
import {
  Award,
  CalendarHeart,
  ChevronRight,
  Film,
  Layers,
  ListPlus,
  MessageSquare,
  Play,
  Sparkles,
  Star,
} from 'lucide-react';
import { CloudImage } from './CloudImage';
import { HorizontalScrollRow } from './HorizontalScrollRow';
import type { OnThisDayResult, UniverseCollection } from '../engine/discoveryEngine';
import { getEpisodeMoments, type GodEpisodeItem } from '../engine/familySocialService';
import { getShowDisplayTitles } from '../engine/library';
import type { FamilyPlaylist, FamilySocialData, PlaylistEpisodeRef, Route } from '../types';

interface HomeSeriesTabProps {
  isTv: boolean;
  universeCollections: UniverseCollection[];
  activeFamilyPlaylists: FamilyPlaylist[];
  godEpisodes: GodEpisodeItem[];
  onThisDay: OnThisDayResult | null;
  familySocial: FamilySocialData;
  restoredHighlightKey: string | null;
  cardRefs: React.MutableRefObject<Record<string, HTMLElement | null>>;
  onSelectUniverse: (col: UniverseCollection) => void;
  onPlayUniverse: (col: UniverseCollection, items: PlaylistEpisodeRef[]) => void;
  onSelectPlaylist: (pl: FamilyPlaylist) => void;
  onOpenFromHome: (focusKey: string, nextRoute: Route) => void;
}

export const HomeSeriesTab: React.FC<HomeSeriesTabProps> = ({
  isTv,
  universeCollections,
  activeFamilyPlaylists,
  godEpisodes,
  onThisDay,
  familySocial,
  restoredHighlightKey,
  cardRefs,
  onSelectUniverse,
  onPlayUniverse,
  onSelectPlaylist,
  onOpenFromHome,
}) => {
  return (
    <div className="space-y-6">
      {/* 🎬 15 大精选主题宇宙系列（定制电影感插画海报墙） */}
      <section className="space-y-3.5">
        <div className="flex items-end justify-between gap-2">
          <div>
            <h2 className="text-base sm:text-lg font-extrabold text-white flex items-center gap-2">
              <Layers className="h-4 w-4 text-amber-300 shrink-0" />
              <span>精选主题系列</span>
            </h2>
            <p className="mt-0.5 text-[11px] font-bold text-white/65">
              跨年份自动聚合高能企划宇宙，点开看全集或一键顺序连播
            </p>
          </div>
          {universeCollections.length > 0 && (
            <span className="shrink-0 rounded-full bg-white/10 border border-white/15 px-2.5 py-0.5 text-[11px] font-extrabold text-white/80 tabular-nums">
              {universeCollections.length} 大系列
            </span>
          )}
        </div>

        {universeCollections.length === 0 ? (
          <div className="bistro-card p-8 text-center space-y-1.5">
            <div className="text-sm font-extrabold text-white">暂未匹配到主题系列</div>
            <div className="text-xs font-bold text-white/65">
              刷新片库目录后会自动为你聚合名侦探津田、灵异整蛊、超大特番等系列合集。
            </div>
          </div>
        ) : (
          <div
            className={
              isTv
                ? 'grid grid-cols-3 gap-4 pt-1'
                : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 md:gap-4'
            }
          >
            {universeCollections.map((col, colIdx) => {
              const focusKey = `series:${col.id}`;
              const refs: PlaylistEpisodeRef[] = col.items.map((r) => ({
                rootId: r.show.root.id,
                seasonKey: r.season.key,
                fileId: r.episode.fileId,
              }));
              return (
                <div
                  key={col.id}
                  ref={(el) => {
                    cardRefs.current[focusKey] = el;
                  }}
                  role="button"
                  tabIndex={0}
                  data-tv-focusable="true"
                  data-force-dark="true"
                  onClick={() => onSelectUniverse(col)}
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Enter' ||
                      e.key === ' ' ||
                      e.key === 'Select' ||
                      e.keyCode === 13 ||
                      e.keyCode === 23 ||
                      e.keyCode === 66
                    ) {
                      e.preventDefault();
                      onSelectUniverse(col);
                    }
                  }}
                  className={`tv-card tv-art-card group relative overflow-hidden rounded-[22px] border border-white/18 text-left cursor-pointer shadow-[0_12px_30px_rgba(0,0,0,0.34)] transition-all duration-300 hover:border-white/38 ${
                    isTv ? 'h-48' : 'aspect-[16/9] min-h-[168px]'
                  } ${
                    restoredHighlightKey === focusKey ? 'ring-2 ring-white/85' : ''
                  }`}
                  style={{ backgroundColor: '#101824' }}
                >
                  {/* 定制 16:9 电影感系列插画 */}
                  <img
                    src={col.artImage}
                    alt={col.title}
                    draggable={false}
                    loading={colIdx < 6 ? 'eager' : 'lazy'}
                    className="absolute inset-0 h-full w-full object-cover object-center group-hover:scale-105 transition-transform duration-500"
                  />

                  {/* 左下深色阅读渐变罩，右侧保留插画主体高光 */}
                  <div
                    className="absolute inset-0"
                    style={{
                      background:
                        'linear-gradient(108deg, rgba(10, 16, 26, 0.90) 0%, rgba(10, 16, 26, 0.62) 45%, rgba(10, 16, 26, 0.14) 100%)',
                    }}
                  />
                  <div
                    className="absolute inset-x-0 bottom-0 h-24"
                    style={{
                      background:
                        'linear-gradient(to top, rgba(8, 13, 22, 0.94) 0%, rgba(8, 13, 22, 0.45) 55%, transparent 100%)',
                    }}
                  />

                  {/* 卡片内容层 */}
                  <div className="relative z-10 flex h-full flex-col justify-between p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="inline-flex items-center gap-1 rounded-full border border-white/25 px-2.5 py-0.5 text-[10.5px] font-extrabold text-white shadow backdrop-blur-sm"
                        style={{ backgroundColor: `${col.accentFrom}CC` }}
                      >
                        <span>{col.emoji}</span>
                        <span>主题系列</span>
                      </span>
                      <span className="rounded-full bg-black/55 border border-white/20 px-2.5 py-0.5 text-[10.5px] font-extrabold text-white/95 tabular-nums backdrop-blur-sm">
                        {col.items.length} 集
                      </span>
                    </div>

                    <div className="flex items-end justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <h3
                          className="text-base sm:text-lg font-extrabold text-white leading-tight truncate"
                          style={{ textShadow: '0 2px 8px rgba(0,0,0,0.85)' }}
                        >
                          {col.title}
                        </h3>
                        <p className="text-[11px] font-bold text-white/80 line-clamp-1">
                          {col.subtitle}
                        </p>
                      </div>

                      {!isTv && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onPlayUniverse(col, refs);
                          }}
                          className="shrink-0 inline-flex items-center gap-1 rounded-full bg-white/92 hover:bg-white px-3 py-1.5 text-[11px] font-extrabold text-[#141E2B] shadow-lg transition-transform active:scale-95 cursor-pointer"
                          title={`一键连播 ${col.title}`}
                        >
                          <Play className="h-3 w-3 fill-current" />
                          <span>连播</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 📂 家庭共享片单 */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-extrabold text-white flex items-center gap-1.5">
            <ListPlus className="h-4 w-4 text-emerald-300" />
            <span>家庭共享片单</span>
          </h2>
          <span className="text-[11px] font-bold text-white/60 tabular-nums">
            {activeFamilyPlaylists.length > 0 ? `共 ${activeFamilyPlaylists.length} 个片单` : '多人云同步'}
          </span>
        </div>

        {activeFamilyPlaylists.length === 0 ? (
          <div className="bistro-card px-4 py-3.5 flex items-center gap-3 text-xs font-bold text-white/75">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/18 border border-emerald-300/35 text-emerald-200">
              <Sparkles className="h-4 w-4" />
            </span>
            <span className="leading-relaxed">
              在节目详情页或播放页点击「加入片单」，就能创建「今晚下饭待看」「全家必二刷」等共享片单并展示在这里。
            </span>
          </div>
        ) : (
          <div className={isTv ? 'grid grid-cols-3 gap-3.5' : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3'}>
            {activeFamilyPlaylists.map((pl) => {
              const plFocusKey = `playlist:${pl.id}`;
              return (
              <button
                key={pl.id}
                ref={(el) => {
                  cardRefs.current[plFocusKey] = el;
                }}
                type="button"
                data-tv-focusable="true"
                onClick={() => onSelectPlaylist(pl)}
                className={`family-playlist-card tv-card tv-art-card group relative overflow-hidden rounded-2xl border border-emerald-300/38 p-4 text-left cursor-pointer shadow-md transition-all hover:border-emerald-300/70 ${
                  restoredHighlightKey === plFocusKey ? 'ring-2 ring-white/85' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-400/20 border border-emerald-300/35 text-xl">
                    {pl.emoji}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/22 border border-emerald-300/35 px-2.5 py-0.5 text-[10.5px] font-extrabold text-emerald-100 tabular-nums">
                    {pl.items.length} 集
                  </span>
                </div>
                <div className="mt-3 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold text-white truncate">{pl.name}</div>
                    <div className="mt-0.5 text-[11px] font-bold text-white/65 truncate">
                      {pl.createdBy} 创建 · 点击查看或连播
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 text-emerald-200/80 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
              );
            })}
          </div>
        )}
      </section>

      {/* 🏆 我们的神回精选 */}
      {godEpisodes.length > 0 && (
        <section className={isTv ? 'space-y-2' : 'space-y-3'}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-extrabold text-white flex items-center gap-1.5">
              <Award className="h-4 w-4 text-amber-300" />
              <span>我们的神回精选</span>
            </h2>
            <span className="text-[11px] font-bold text-amber-200/85 tabular-nums">
              共 {godEpisodes.length} 集必二刷
            </span>
          </div>

          <HorizontalScrollRow
            isTv={isTv}
            dataTvEntry="first"
            className={
              isTv
                ? 'flex gap-4 overflow-x-auto pt-3 pb-4 px-3 -mx-3 no-scrollbar'
                : 'flex gap-3.5 overflow-x-auto pb-2.5 pt-1 no-scrollbar'
            }
          >
            {godEpisodes.map(({ show, season, episode, index, reviews, avgRating, allTags }) => {
              const showName = getShowDisplayTitles(show.root.name, show.meta).primary;
              const moments = getEpisodeMoments(familySocial, episode.fileId);
              const leadReview = reviews[0];
              const focusKey = `god:${episode.fileId}`;
              const openEp = () =>
                onOpenFromHome(focusKey, {
                  name: 'player',
                  rootId: show.root.id,
                  seasonKey: season.key,
                  fileId: episode.fileId,
                });
              return (
                <div
                  key={episode.fileId}
                  ref={(el) => {
                    cardRefs.current[focusKey] = el;
                  }}
                  role="button"
                  tabIndex={0}
                  data-tv-focusable="true"
                  onClick={openEp}
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Enter' ||
                      e.key === ' ' ||
                      e.key === 'Select' ||
                      e.keyCode === 13 ||
                      e.keyCode === 23 ||
                      e.keyCode === 66
                    ) {
                      e.preventDefault();
                      openEp();
                    }
                  }}
                  className={`tv-card group shrink-0 bistro-card overflow-hidden text-left cursor-pointer block transition-shadow duration-300 border-amber-300/35 ${
                    isTv ? 'w-64' : 'w-60 sm:w-64'
                  } ${
                    restoredHighlightKey === focusKey ? 'ring-2 ring-white/80' : ''
                  }`}
                  style={isTv ? { borderRadius: '14px' } : undefined}
                >
                  <div data-force-dark="true" className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'aspect-video'}`}>
                    <CloudImage
                      fileId={episode.coverFileId}
                      directUrl={episode.thumbUrl}
                      fallbackUrl={show.fallbackImage}
                      alt={episode.title}
                      className="absolute inset-0 h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                      placeholder={<Film className="h-6 w-6 text-white/45" />}
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent" />
                    <div className="absolute left-2 top-2 flex items-center gap-1">
                      {avgRating > 0 && (
                        <span className="inline-flex items-center gap-0.5 rounded-md bg-amber-400 px-1.5 py-0.5 text-[10px] font-extrabold text-[#18222F] shadow tabular-nums">
                          <Star className="h-2.5 w-2.5 fill-current" />
                          {avgRating.toFixed(1)}
                        </span>
                      )}
                      {allTags[0] && (
                        <span className="rounded-md bg-black/72 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-200 shadow">
                          {allTags[0]}
                        </span>
                      )}
                    </div>
                    {moments.length > 0 && (
                      <span className="absolute right-2 top-2 inline-flex items-center gap-0.5 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-200 tabular-nums">
                        <MessageSquare className="h-2.5 w-2.5" />
                        {moments.length}
                      </span>
                    )}
                    <span className="absolute left-2 bottom-2 rounded-md bg-black/68 px-1.5 py-0.5 text-[10px] font-extrabold text-white/95 max-w-[90%] truncate">
                      {showName} · {season.label}
                    </span>
                  </div>
                  <div className="tv-card-body p-2.5 space-y-0.5">
                    <div className="text-xs font-extrabold text-white truncate">
                      {index + 1}、{episode.title}
                    </div>
                    <div className="text-[10.5px] font-bold text-amber-200/85 truncate">
                      {leadReview?.note
                        ? `${leadReview.author}：${leadReview.note}`
                        : `${reviews.map((r) => r.author).join(' & ')} 推荐${allTags.length > 1 ? ` · ${allTags.slice(1, 3).join(' / ')}` : ''}`}
                    </div>
                  </div>
                </div>
              );
            })}
          </HorizontalScrollRow>
        </section>
      )}

      {/* 📅 历史上的今天（收纳在系列页底部，保持首页清爽同时保留往年今日回忆杀） */}
      {onThisDay && onThisDay.items.length > 0 && (
        <section className={isTv ? 'space-y-2' : 'space-y-3'}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-base font-extrabold text-white flex items-center gap-1.5 shrink-0">
                <CalendarHeart className="h-4 w-4 text-amber-300" />
                <span>历史上的今天</span>
              </h2>
              <span className="truncate rounded-full bg-amber-400/18 border border-amber-300/35 px-2.5 py-0.5 text-[10.5px] font-extrabold text-amber-100">
                {onThisDay.label}
              </span>
            </div>
            <span className="hidden sm:inline text-[11px] font-bold text-white/60 shrink-0">往年同日回忆杀</span>
          </div>

          <HorizontalScrollRow
            isTv={isTv}
            dataTvEntry="first"
            className={
              isTv
                ? 'flex gap-4 overflow-x-auto pt-3 pb-4 px-3 -mx-3 no-scrollbar'
                : 'flex gap-3.5 overflow-x-auto pb-2.5 pt-1 no-scrollbar'
            }
          >
            {onThisDay.items.map((item) => {
              const focusKey = `otd:${item.episode.fileId}`;
              const openEp = () =>
                onOpenFromHome(focusKey, {
                  name: 'player',
                  rootId: item.show.root.id,
                  seasonKey: item.season.key,
                  fileId: item.episode.fileId,
                });
              return (
                <div
                  key={item.episode.fileId}
                  ref={(el) => {
                    cardRefs.current[focusKey] = el;
                  }}
                  role="button"
                  tabIndex={0}
                  data-tv-focusable="true"
                  onClick={openEp}
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Enter' ||
                      e.key === ' ' ||
                      e.key === 'Select' ||
                      e.keyCode === 13 ||
                      e.keyCode === 23 ||
                      e.keyCode === 66
                    ) {
                      e.preventDefault();
                      openEp();
                    }
                  }}
                  className={`tv-card group shrink-0 bistro-card overflow-hidden text-left cursor-pointer block border-amber-300/30 ${
                    isTv ? 'w-64' : 'w-56 sm:w-64'
                  }`}
                  style={isTv ? { borderRadius: '14px' } : undefined}
                >
                  <div data-force-dark="true" className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-36' : 'aspect-video'}`}>
                    <CloudImage
                      fileId={item.episode.coverFileId}
                      directUrl={item.episode.thumbUrl}
                      fallbackUrl={item.show.fallbackImage}
                      alt={item.episode.title}
                      className="absolute inset-0 h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                      placeholder={<Film className="h-6 w-6 text-white/45" />}
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent" />
                    <span className="absolute left-2 top-2 rounded-md bg-amber-400 px-1.5 py-0.5 text-[10px] font-extrabold text-[#141E2B] shadow tabular-nums">
                      {item.yearsAgo > 0 ? `${item.yearsAgo}年前 · ${item.airYear}` : `${item.airYear}年`}
                    </span>
                    <span className="absolute left-2 bottom-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-extrabold text-white max-w-[90%] truncate">
                      {item.showTitle} · {item.airMonth}月{item.airDay}日
                    </span>
                  </div>
                  <div className="tv-card-body p-2.5 space-y-0.5">
                    <div className="text-xs font-extrabold text-white truncate">
                      {item.index + 1}、{item.episode.title}
                    </div>
                    <div className="text-[10px] font-bold text-amber-200/80 truncate tabular-nums">
                      {item.airYear}-{String(item.airMonth).padStart(2, '0')}-{String(item.airDay).padStart(2, '0')} 播出
                    </div>
                  </div>
                </div>
              );
            })}
          </HorizontalScrollRow>
        </section>
      )}
    </div>
  );
};
