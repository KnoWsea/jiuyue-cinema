import React, { useMemo } from 'react';
import { Play, Shuffle } from 'lucide-react';
import { TV_CHANNELS, buildTvChannelQueue } from '../engine/discoveryEngine';
import type { FamilySocialData, PlaybackProgress, ShowData, TvChannelId } from '../types';

interface HomeTvTabProps {
  isTv: boolean;
  shows: Record<string, ShowData>;
  familySocial: FamilySocialData;
  progressMap: Record<string, PlaybackProgress>;
  restoredHighlightKey?: string | null;
  cardRefs?: React.MutableRefObject<Record<string, HTMLElement | null>>;
  onSelectChannel: (channelId: TvChannelId) => void;
}

export const HomeTvTab: React.FC<HomeTvTabProps> = ({
  isTv,
  shows,
  familySocial,
  progressMap,
  restoredHighlightKey,
  cardRefs,
  onSelectChannel,
}) => {
  const channelCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const ch of TV_CHANNELS) {
      map[ch.id] = buildTvChannelQueue(ch.id, shows, familySocial, progressMap).length;
    }
    return map;
  }, [familySocial, progressMap, shows]);

  return (
    <div className={isTv ? 'grid grid-cols-2 gap-4 pt-1' : 'grid grid-cols-1 md:grid-cols-2 gap-3.5 md:gap-4'}>
      {TV_CHANNELS.map((ch) => {
        const count = channelCounts[ch.id] || 0;
        const isRandom = ch.id === 'random_mix';
        const focusKey = `tv:${ch.id}`;
        return (
          <button
            key={ch.id}
            ref={(el) => {
              if (cardRefs) cardRefs.current[focusKey] = el;
            }}
            type="button"
            data-tv-focusable="true"
            data-force-dark="true"
            onClick={() => onSelectChannel(ch.id)}
            className={`tv-card tv-art-card group relative overflow-hidden rounded-[24px] border text-left cursor-pointer shadow-[0_14px_34px_rgba(0,0,0,0.38)] transition-all duration-300 ${
              isRandom
                ? 'md:col-span-2 border-violet-300/40 hover:border-violet-200/75'
                : 'border-white/18 hover:border-white/40'
            } ${
              restoredHighlightKey === focusKey ? 'ring-2 ring-white/85 shadow-[0_0_24px_rgba(255,255,255,0.28)]' : ''
            } ${
              isTv
                ? 'h-48'
                : isRandom
                  ? 'aspect-[16/9] md:aspect-[21/8] min-h-[176px]'
                  : 'aspect-[16/9] min-h-[172px]'
            }`}
            style={{ backgroundColor: '#101824' }}
          >
            {/* 定制 16:9 电影感频道背景插画 */}
            <img
              src={ch.artImage}
              alt={ch.name}
              draggable={false}
              loading="eager"
              className="absolute inset-0 h-full w-full object-cover object-center group-hover:scale-105 transition-transform duration-500"
            />

            {/* 左侧广播阅读暗罩 + 底部电影暗角，让右侧主体高光与左侧大字同时完美呈现 */}
            <div
              className="absolute inset-0"
              style={{
                background: isRandom
                  ? 'linear-gradient(100deg, rgba(16, 14, 34, 0.92) 0%, rgba(16, 14, 34, 0.62) 48%, rgba(16, 14, 34, 0.14) 100%)'
                  : 'linear-gradient(102deg, rgba(10, 16, 26, 0.92) 0%, rgba(10, 16, 26, 0.64) 48%, rgba(10, 16, 26, 0.14) 100%)',
              }}
            />
            <div
              className="absolute inset-x-0 bottom-0 h-24"
              style={{
                background:
                  'linear-gradient(to top, rgba(8, 13, 22, 0.92) 0%, rgba(8, 13, 22, 0.42) 55%, transparent 100%)',
              }}
            />

            {/* 前景排版层 */}
            <div className="relative z-10 flex h-full flex-col justify-between p-4 sm:p-5">
              {/* 顶部台标 + LIVE 轮播 + 片单集数 */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-extrabold text-white shadow-md tracking-wide"
                    style={{ backgroundColor: ch.badgeBg }}
                  >
                    {isRandom ? (
                      <Shuffle className="h-3 w-3" />
                    ) : (
                      <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                    )}
                    <span>{ch.badge}</span>
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-black/45 border border-white/15 px-2 py-0.5 text-[10px] font-extrabold text-white/90 backdrop-blur-sm">
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: ch.accent }}
                    />
                    <span>LIVE 轮播</span>
                  </span>
                </div>

                <span className="rounded-full bg-black/55 border border-white/20 px-2.5 py-0.5 text-[10.5px] font-extrabold text-white/95 tabular-nums backdrop-blur-sm">
                  {count} 集轮播库
                </span>
              </div>

              {/* 底部频道大标题 + 简介 + 收看按钮 */}
              <div className="flex items-end justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <h3
                    className="text-lg sm:text-xl font-extrabold text-white leading-tight truncate"
                    style={{ textShadow: '0 2px 10px rgba(0, 0, 0, 0.9)' }}
                  >
                    {ch.name}
                  </h3>
                  <p className="text-[11.5px] sm:text-xs font-bold text-white/82 line-clamp-2 max-w-md">
                    {ch.desc}
                  </p>
                </div>

                <span
                  className={`shrink-0 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-extrabold shadow-xl transition-transform group-hover:scale-105 ${
                    isRandom
                      ? 'bg-violet-300 text-[#141126]'
                      : 'bg-white/95 text-[#141E2B]'
                  }`}
                >
                  {isRandom ? (
                    <Shuffle className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5 fill-current" />
                  )}
                  <span>{isRandom ? '随机开播' : '立即收看'}</span>
                </span>
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
};
