import React, { useMemo } from 'react';
import { Play, Radio, Shuffle, Sparkles, Tv } from 'lucide-react';
import { TV_CHANNELS, buildTvChannelQueue } from '../engine/discoveryEngine';
import type { FamilySocialData, PlaybackProgress, ShowData, TvChannelId } from '../types';

interface HomeTvTabProps {
  isTv: boolean;
  shows: Record<string, ShowData>;
  familySocial: FamilySocialData;
  progressMap: Record<string, PlaybackProgress>;
  onSelectChannel: (channelId: TvChannelId) => void;
}

export const HomeTvTab: React.FC<HomeTvTabProps> = ({
  isTv,
  shows,
  familySocial,
  progressMap,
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
    <div className="space-y-4">
      {/* 📺 顶部直播大厅氛围横幅 */}
      <div
        className="bistro-card relative overflow-hidden p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
        style={{
          background:
            'linear-gradient(135deg, rgba(245, 158, 11, 0.16) 0%, rgba(124, 58, 237, 0.14) 55%, rgba(16, 26, 38, 0.86) 100%)',
        }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-400/20 border border-amber-300/45 text-amber-300 shadow">
            <Tv className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base sm:text-lg font-extrabold text-white">四宝电视台 · 24H 轮播</h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/90 px-2 py-0.5 text-[10px] font-extrabold text-white shadow">
                <Radio className="h-2.5 w-2.5 animate-pulse" />
                ON AIR
              </span>
            </div>
            <p className="mt-0.5 text-[11px] font-bold text-white/75">
              5 大专属频道全天候不间断放送，点进任意台即可像看电视一样随时一键换台
            </p>
          </div>
        </div>
        <div className="hidden sm:flex items-center gap-1.5 rounded-full bg-black/30 border border-white/15 px-3 py-1 text-[11px] font-extrabold text-amber-200/90 shrink-0">
          <Sparkles className="h-3.5 w-3.5" />
          <span>播完自动顺播下一集</span>
        </div>
      </div>

      {/* 5 大频道专属视觉艺术海报卡片（4 张常规频道 2x2 + 底部 CH-R 宽幅混播台，对称零孤单卡片） */}
      <div className={isTv ? 'grid grid-cols-2 gap-4 pt-1' : 'grid grid-cols-1 md:grid-cols-2 gap-3.5 md:gap-4'}>
        {TV_CHANNELS.map((ch) => {
          const count = channelCounts[ch.id] || 0;
          const isRandom = ch.id === 'random_mix';
          return (
            <button
              key={ch.id}
              type="button"
              data-tv-focusable="true"
              onClick={() => onSelectChannel(ch.id)}
              className={`tv-card tv-art-card group relative overflow-hidden rounded-[24px] border text-left cursor-pointer shadow-[0_14px_34px_rgba(0,0,0,0.38)] transition-all duration-300 ${
                isRandom
                  ? 'md:col-span-2 border-violet-300/40 hover:border-violet-200/75'
                  : 'border-white/18 hover:border-white/40'
              } ${
                isTv
                  ? isRandom
                    ? 'h-48'
                    : 'h-48'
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
                {/* 顶部台标 + ON AIR + 片单集数 */}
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
    </div>
  );
};
