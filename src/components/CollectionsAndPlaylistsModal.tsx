import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Film, ListPlus, Play, Plus, Trash2, X } from 'lucide-react';
import { CloudImage } from './CloudImage';
import {
  resolvePlaylistRefs,
  type ResolvedEpisodeRef,
  type UniverseCollection,
} from '../engine/discoveryEngine';
import { isEpisodeWatched } from '../engine/library';
import { useModalBackHandler } from '../engine/backHandlerStack';
import { useCinema } from '../store/useCinemaStore';
import type { FamilyPlaylist, PlaylistEpisodeRef } from '../types';

const PLAYLIST_EMOJIS = ['🍚', '😂', '🔍', '👻', '👑', '❤️', '🔥', '🎬'];

interface PlaylistPickerModalProps {
  open: boolean;
  onClose: () => void;
  target: PlaylistEpisodeRef | null;
  targetLabel?: string;
}

export const PlaylistPickerModal: React.FC<PlaylistPickerModalProps> = ({
  open,
  onClose,
  target,
  targetLabel,
}) => {
  const { familySocial, createFamilyPlaylist, toggleEpisodeInPlaylist } = useCinema();
  const [newName, setNewName] = useState('');
  const [newEmoji, setNewEmoji] = useState('🍚');

  const activePlaylists = useMemo(
    () => (familySocial.playlists || []).filter((p) => !p.deleted),
    [familySocial.playlists]
  );

  useModalBackHandler(open && Boolean(target), onClose);

  if (!open || !target) return null;

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    const pl = createFamilyPlaylist({
      name: newName.trim(),
      emoji: newEmoji,
      firstItem: target,
    });
    if (pl) {
      setNewName('');
    }
  };

  return (
    <div
      data-tv-modal="true"
      className="fixed inset-0 z-[75] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(8, 14, 24, 0.78)' }}
      onClick={onClose}
    >
      <div
        className="cinema-modal-surface w-full max-w-md max-h-[86vh] flex flex-col rounded-[26px] border border-white/20 text-white shadow-2xl backdrop-blur-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 flex items-center justify-between gap-2 px-5 pt-4 pb-3 border-b border-white/12">
          <div className="min-w-0">
            <h3 className="text-base font-extrabold text-white flex items-center gap-1.5">
              <ListPlus className="h-4 w-4 text-emerald-300 shrink-0" />
              <span>加入家庭共享片单</span>
            </h3>
            {targetLabel && (
              <div className="mt-0.5 text-[11px] font-bold text-white/65 truncate">{targetLabel}</div>
            )}
          </div>
          <button
            type="button"
            data-tv-focusable="true"
            onClick={onClose}
            className="bistro-btn-soft flex h-8 w-8 items-center justify-center shrink-0"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-5 pt-3.5 space-y-4">
          <div className="space-y-2">
            {activePlaylists.length === 0 ? (
              <div className="rounded-2xl border border-white/12 bg-white/5 p-4 text-center text-xs font-bold text-white/70">
                还没有自定义家庭片单，在下方新建一个（比如「今晚下饭待看」）吧！
              </div>
            ) : (
              activePlaylists.map((pl) => {
                const has = pl.items.some((i) => i.fileId === target.fileId);
                return (
                  <button
                    key={pl.id}
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => toggleEpisodeInPlaylist(pl.id, target)}
                    className={`w-full flex items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 text-left transition-all cursor-pointer ${
                      has
                        ? 'border-emerald-300/60 bg-emerald-400/18'
                        : 'border-white/14 bg-white/7 hover:bg-white/13'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="text-xl leading-none">{pl.emoji}</span>
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-extrabold text-white truncate">{pl.name}</div>
                        <div className="text-[10.5px] font-bold text-white/65 tabular-nums">
                          {pl.items.length} 集 · {pl.createdBy} 创建
                        </div>
                      </div>
                    </div>
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
                        has
                          ? 'border-emerald-300 bg-emerald-400 text-[#0E1726]'
                          : 'border-white/25 bg-white/8 text-white/50'
                      }`}
                    >
                      {has ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : <Plus className="h-3.5 w-3.5" />}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <form onSubmit={handleCreate} className="rounded-2xl border border-white/14 bg-white/6 p-3 space-y-2.5">
            <div className="text-[11px] font-extrabold text-white/80">新建共享片单并直接加入本集</div>
            <div className="flex flex-wrap gap-1.5">
              {PLAYLIST_EMOJIS.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => setNewEmoji(em)}
                  className={`h-8 w-8 rounded-xl text-base flex items-center justify-center cursor-pointer border ${
                    newEmoji === em
                      ? 'border-amber-300 bg-amber-400/25'
                      : 'border-white/12 bg-white/6 hover:bg-white/12'
                  }`}
                >
                  {em}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="如：今晚下饭待看 / 笑到腹痛必二刷"
                maxLength={24}
                className="flex-1 min-w-0 rounded-xl border border-white/20 bg-black/30 px-3 py-2 text-xs font-bold text-white placeholder:text-white/45 outline-none focus:border-amber-300"
              />
              <button
                type="submit"
                disabled={!newName.trim()}
                className="bistro-btn-primary px-3.5 py-2 text-xs font-extrabold disabled:opacity-45 shrink-0"
              >
                创建
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};

interface CollectionDetailModalProps {
  open: boolean;
  onClose: () => void;
  universe?: UniverseCollection | null;
  playlist?: FamilyPlaylist | null;
  initialScrollTop?: number;
  highlightFileId?: string | null;
  onBeforePlay?: (meta: { scrollTop: number; fileId: string }) => void;
}

export const CollectionDetailModal: React.FC<CollectionDetailModalProps> = ({
  open,
  onClose,
  universe,
  playlist,
  initialScrollTop,
  highlightFileId,
  onBeforePlay,
}) => {
  const { isTv, shows, progressMap, openPlaylistPlayback, deleteFamilyPlaylist, toggleEpisodeInPlaylist } =
    useCinema();

  const listRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [flashFileId, setFlashFileId] = useState<string | null>(null);

  const resolvedItems: ResolvedEpisodeRef[] = useMemo(() => {
    if (!open) return [];
    if (universe) return universe.items;
    if (playlist) return resolvePlaylistRefs(shows, playlist.items);
    return [];
  }, [open, playlist, shows, universe]);

  // 从播放器返回弹窗时，自动恢复列表滚动位置与上次点击集的高亮/聚焦态
  useLayoutEffect(() => {
    if (!open) return;
    const hasRestore = (typeof initialScrollTop === 'number' && initialScrollTop > 0) || Boolean(highlightFileId);
    if (!hasRestore) return;

    const apply = () => {
      const box = listRef.current;
      if (box && typeof initialScrollTop === 'number' && initialScrollTop > 0) {
        box.scrollTop = initialScrollTop;
      }
      const targetBtn = highlightFileId ? itemRefs.current[highlightFileId] : null;
      if (targetBtn && box) {
        const bRect = box.getBoundingClientRect();
        const tRect = targetBtn.getBoundingClientRect();
        if (tRect.top < bRect.top + 8 || tRect.bottom > bRect.bottom - 8) {
          targetBtn.scrollIntoView({ block: 'center' });
        }
        if (isTv) {
          targetBtn.focus({ preventScroll: true });
        }
      }
    };

    apply();
    const raf = window.requestAnimationFrame(apply);
    const t = window.setTimeout(apply, 60);
    if (highlightFileId && !isTv) {
      setFlashFileId(highlightFileId);
    }
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t);
    };
  }, [highlightFileId, initialScrollTop, isTv, open, resolvedItems.length]);

  useEffect(() => {
    if (!flashFileId) return;
    const t = window.setTimeout(() => setFlashFileId(null), 1100);
    return () => window.clearTimeout(t);
  }, [flashFileId]);

  useModalBackHandler(open && Boolean(universe || playlist), onClose);

  if (!open || (!universe && !playlist)) return null;

  const title = universe ? `${universe.emoji} ${universe.title}` : `${playlist!.emoji} ${playlist!.name}`;
  const subtitle = universe
    ? universe.subtitle
    : `${playlist!.createdBy} 创建的家庭共享片单 · 共 ${resolvedItems.length} 集`;

  const playlistRefs: PlaylistEpisodeRef[] = resolvedItems.map((r) => ({
    rootId: r.show.root.id,
    seasonKey: r.season.key,
    fileId: r.episode.fileId,
  }));

  const handlePlayAll = (startIdx = 0) => {
    const targetFileId = resolvedItems[startIdx]?.episode.fileId || '';
    const scrollTop = listRef.current?.scrollTop || 0;
    onBeforePlay?.({ scrollTop, fileId: targetFileId });
    onClose();
    openPlaylistPlayback(title, playlistRefs, startIdx);
  };

  return (
    <div
      data-tv-modal="true"
      className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-4"
      style={{ backgroundColor: 'rgba(8, 14, 24, 0.80)' }}
      onClick={onClose}
    >
      <div
        className={`cinema-modal-surface w-full ${isTv ? 'max-w-4xl' : 'max-w-2xl'} max-h-[88vh] rounded-[26px] border border-white/20 overflow-hidden text-white shadow-2xl backdrop-blur-xl flex flex-col`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 固定头部（shrink-0 严防长列表挤压），两行舒展排版彻底杜绝移动端挤成省略号 */}
        <div
          data-force-dark={universe?.artImage ? 'true' : undefined}
          className="shrink-0 relative overflow-hidden border-b border-white/14 px-4 py-4 sm:px-5 sm:py-4.5"
        >
          {universe?.artImage && (
            <>
              <img
                src={universe.artImage}
                alt={universe.title}
                draggable={false}
                className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-55"
              />
              <div
                className="pointer-events-none absolute inset-0"
                style={{
                  background:
                    'linear-gradient(100deg, rgba(13, 21, 34, 0.94) 0%, rgba(13, 21, 34, 0.78) 58%, rgba(13, 21, 34, 0.45) 100%)',
                }}
              />
            </>
          )}
          <div className="relative z-10 space-y-2.5">
            <div className="flex items-start justify-between gap-2.5">
              <div className="min-w-0 flex-1">
                <h2 className="text-base sm:text-lg font-extrabold text-white leading-snug drop-shadow">
                  {title}
                </h2>
                <p className="mt-0.5 text-[11px] font-bold text-white/75 leading-relaxed line-clamp-2">
                  {subtitle}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {playlist && (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => {
                      deleteFamilyPlaylist(playlist.id);
                      onClose();
                    }}
                    className="rounded-xl border border-rose-400/40 bg-rose-500/20 px-2.5 h-9 inline-flex items-center justify-center text-rose-200 hover:bg-rose-500/32 cursor-pointer"
                    title="删除此片单"
                    aria-label="删除此片单"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={onClose}
                  className="bistro-btn-soft flex h-9 w-9 items-center justify-center shrink-0"
                  aria-label="关闭"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {resolvedItems.length > 0 && (
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[11px] font-bold text-white/70 tabular-nums">
                  共 {resolvedItems.length} 集 · 点任意一集立即起播
                </span>
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => handlePlayAll(0)}
                  className="bistro-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-extrabold whitespace-nowrap shrink-0"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>连播全部（{resolvedItems.length}）</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* 剧集滚动列表（min-h-0 严格限制在剩余高度内独立滚动） */}
        <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3.5 sm:p-4 space-y-2">
          {resolvedItems.length === 0 ? (
            <div className="py-12 text-center text-xs font-bold text-white/65">
              该片单暂无剧集，可在节目详情页或播放页随时点击「加入片单」收藏进来。
            </div>
          ) : (
            resolvedItems.map((item, idx) => {
              const watched = isEpisodeWatched(progressMap[item.episode.fileId]);
              const highlighted = flashFileId === item.episode.fileId;
              return (
                <div
                  key={`${item.episode.fileId}_${idx}`}
                  className={`flex items-center gap-2.5 rounded-2xl border p-2.5 transition-all ${
                    highlighted
                      ? 'border-amber-400/80 bg-amber-400/16 ring-1 ring-amber-400/50'
                      : 'border-white/12 bg-white/6 hover:bg-white/12'
                  }`}
                >
                  <button
                    ref={(el) => {
                      if (!itemRefs.current[item.episode.fileId]) {
                        itemRefs.current[item.episode.fileId] = el;
                      }
                    }}
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => handlePlayAll(idx)}
                    className="flex flex-1 items-center gap-3 min-w-0 text-left cursor-pointer"
                  >
                    <div data-force-dark="true" className="relative h-14 w-24 shrink-0 overflow-hidden rounded-xl bg-[#101A26]">
                      <CloudImage
                        fileId={item.episode.coverFileId}
                        directUrl={item.episode.thumbUrl}
                        fallbackUrl={item.show.fallbackImage}
                        alt={item.episode.title}
                        className="h-full w-full object-cover"
                        placeholder={<Film className="h-5 w-5 text-white/40" />}
                      />
                      <span className="absolute left-1 top-1 rounded bg-black/75 px-1.5 py-0.5 text-[9.5px] font-extrabold text-white tabular-nums">
                        #{idx + 1}
                      </span>
                      {watched && (
                        <span className="absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-white">
                          <Check className="h-2.5 w-2.5" strokeWidth={3} />
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="text-xs sm:text-sm font-extrabold text-white truncate">
                        {item.episode.title}
                      </div>
                      <div className="text-[11px] font-bold text-white/65 truncate tabular-nums">
                        {item.showTitle} · {item.season.label}
                        {item.episode.date ? ` · ${item.episode.date}` : ''}
                      </div>
                    </div>
                  </button>
                  {playlist && (
                    <button
                      type="button"
                      onClick={() =>
                        toggleEpisodeInPlaylist(playlist.id, {
                          rootId: item.show.root.id,
                          seasonKey: item.season.key,
                          fileId: item.episode.fileId,
                        })
                      }
                      className="rounded-lg border border-white/15 bg-white/8 p-1.5 text-white/65 hover:text-rose-300 cursor-pointer shrink-0"
                      title="移出片单"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
