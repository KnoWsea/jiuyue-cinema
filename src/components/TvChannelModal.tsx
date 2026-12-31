import React, { useMemo } from 'react';
import { Radio, Shuffle, Tv, X } from 'lucide-react';
import { TV_CHANNELS, buildTvChannelQueue } from '../engine/discoveryEngine';
import { useCinema } from '../store/useCinemaStore';
import type { TvChannelId } from '../types';

interface TvChannelModalProps {
  open: boolean;
  onClose: () => void;
  onSelectChannel?: (channelId: TvChannelId) => void;
  activeChannelId?: TvChannelId;
}

export const TvChannelModal: React.FC<TvChannelModalProps> = ({
  open,
  onClose,
  onSelectChannel,
  activeChannelId,
}) => {
  const { isTv, shows, familySocial, progressMap, openTvChannel } = useCinema();

  const channelCounts = useMemo(() => {
    const map: Record<string, number> = {};
    if (!open) return map;
    for (const ch of TV_CHANNELS) {
      map[ch.id] = buildTvChannelQueue(ch.id, shows, familySocial, progressMap).length;
    }
    return map;
  }, [familySocial, open, progressMap, shows]);

  if (!open) return null;

  const handlePick = (id: TvChannelId) => {
    onClose();
    if (onSelectChannel) onSelectChannel(id);
    else openTvChannel(id);
  };

  return (
    <div
      data-tv-modal="true"
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(8, 14, 24, 0.78)' }}
      onClick={onClose}
    >
      <div
        className={`w-full ${isTv ? 'max-w-3xl' : 'max-w-lg'} rounded-[28px] border border-white/20 p-5 text-white shadow-2xl backdrop-blur-xl space-y-4 max-h-[88vh] overflow-y-auto`}
        style={{ backgroundColor: 'rgba(16, 26, 40, 0.96)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-amber-400/20 border border-amber-300/40 text-amber-300">
              <Tv className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-base sm:text-lg font-extrabold text-white">四宝电视台 · 24h 轮播</h2>
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/85 px-2 py-0.5 text-[10px] font-extrabold text-white">
                  <Radio className="h-2.5 w-2.5 animate-pulse" />
                  ON AIR
                </span>
              </div>
              <p className="text-[11px] font-bold text-white/65">
                像打开电视机一样随手选台无限连播，播放中按「换台」随时切换频道
              </p>
            </div>
          </div>
          <button
            type="button"
            data-tv-focusable="true"
            onClick={onClose}
            className="bistro-btn-soft flex h-9 w-9 shrink-0 items-center justify-center"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className={`grid gap-2.5 ${isTv ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {TV_CHANNELS.map((ch) => {
            const count = channelCounts[ch.id] || 0;
            const isCurrent = activeChannelId === ch.id;
            const isRandom = ch.id === 'random_mix';
            return (
              <button
                key={ch.id}
                type="button"
                data-tv-focusable="true"
                onClick={() => handlePick(ch.id)}
                className={`group relative overflow-hidden rounded-2xl border p-3.5 text-left transition-all cursor-pointer ${
                  isCurrent
                    ? 'border-amber-300/80 bg-amber-400/18 ring-1 ring-amber-300/50'
                    : isRandom
                      ? 'border-violet-300/45 bg-violet-500/14 hover:bg-violet-500/22'
                      : 'border-white/15 bg-white/7 hover:bg-white/14'
                } ${isTv && isRandom ? 'col-span-2' : ''}`}
              >
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className="flex h-11 w-14 shrink-0 flex-col items-center justify-center rounded-xl text-white shadow font-extrabold"
                      style={{ backgroundColor: ch.badgeBg }}
                    >
                      <span className="text-[10px] leading-none opacity-90">{ch.badge}</span>
                      <span className="text-base leading-tight mt-0.5">{ch.emoji}</span>
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-extrabold text-white truncate">{ch.name}</span>
                        {isCurrent && (
                          <span className="rounded-full bg-amber-300 px-1.5 py-0.5 text-[9.5px] font-extrabold text-[#141E2B]">
                            播出中
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[11px] font-bold text-white/70 line-clamp-1">
                        {ch.desc}
                      </div>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="inline-flex items-center gap-1 rounded-full bg-white/12 px-2.5 py-1 text-[10.5px] font-extrabold text-white/90 tabular-nums">
                      {isRandom && <Shuffle className="h-3 w-3 text-violet-200" />}
                      <span>{count} 集片单</span>
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
