import React, { useMemo } from 'react';
import { Play, Radio, Shuffle, Tv, X } from 'lucide-react';
import { TV_CHANNELS, buildTvChannelQueue } from '../engine/discoveryEngine';
import { useModalBackHandler } from '../engine/backHandlerStack';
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

  useModalBackHandler(open, onClose);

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
      style={{ backgroundColor: 'rgba(8, 14, 24, 0.80)' }}
      onClick={onClose}
    >
      <div
        className={`cinema-modal-surface w-full ${isTv ? 'max-w-3xl' : 'max-w-lg'} max-h-[88vh] flex flex-col rounded-[26px] border border-white/20 text-white shadow-2xl backdrop-blur-xl overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 flex items-center justify-between gap-3 px-5 pt-4 pb-3 border-b border-white/12">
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

        <div className={`flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-5 grid gap-3 ${isTv ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {TV_CHANNELS.map((ch) => {
            const count = channelCounts[ch.id] || 0;
            const isCurrent = activeChannelId === ch.id;
            const isRandom = ch.id === 'random_mix';
            return (
              <button
                key={ch.id}
                type="button"
                data-tv-focusable="true"
                data-force-dark="true"
                onClick={() => handlePick(ch.id)}
                className={`group relative overflow-hidden rounded-2xl border text-left transition-all cursor-pointer min-h-[104px] ${
                  isCurrent
                    ? 'border-amber-300/90 ring-2 ring-amber-300/50 shadow-lg'
                    : 'border-white/18 hover:border-white/35'
                } ${isTv && isRandom ? 'col-span-2' : ''}`}
                style={{ backgroundColor: '#111A27' }}
              >
                <img
                  src={ch.artImage}
                  alt={ch.name}
                  draggable={false}
                  className="absolute inset-0 h-full w-full object-cover object-center group-hover:scale-105 transition-transform duration-500"
                />
                <div
                  className="absolute inset-0"
                  style={{
                    background:
                      'linear-gradient(95deg, rgba(11, 18, 28, 0.94) 0%, rgba(11, 18, 28, 0.78) 54%, rgba(11, 18, 28, 0.28) 100%)',
                  }}
                />
                <div className="relative z-10 flex h-full items-center justify-between gap-3 p-3.5">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-extrabold text-white shadow"
                        style={{ backgroundColor: ch.badgeBg }}
                      >
                        {isRandom && <Shuffle className="h-2.5 w-2.5" />}
                        {ch.badge}
                      </span>
                      {isCurrent && (
                        <span className="rounded-full bg-amber-300 px-2 py-0.5 text-[9.5px] font-extrabold text-[#141E2B]">
                          播出中
                        </span>
                      )}
                      <span className="rounded-full bg-black/45 border border-white/15 px-2 py-0.5 text-[10px] font-bold text-white/85 tabular-nums">
                        {count} 集片单
                      </span>
                    </div>
                    <div className="text-sm sm:text-base font-extrabold text-white truncate drop-shadow">
                      {ch.name}
                    </div>
                    <div className="text-[11px] font-bold text-white/80 line-clamp-1">
                      {ch.desc}
                    </div>
                  </div>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/90 text-[#141E2B] shadow-lg group-hover:scale-105 transition-transform">
                    <Play className="h-4 w-4 fill-current ml-0.5" />
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
