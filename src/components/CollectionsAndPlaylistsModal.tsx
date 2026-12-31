import React, { useMemo, useState } from 'react';
import { Check, Film, ListPlus, Play, Plus, Trash2, X } from 'lucide-react';
import { CloudImage } from './CloudImage';
import {
  resolvePlaylistRefs,
  type ResolvedEpisodeRef,
  type UniverseCollection,
} from '../engine/discoveryEngine';
import { isEpisodeWatched } from '../engine/library';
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
        className="w-full max-w-md rounded-[26px] border border-white/20 p-5 text-white shadow-2xl backdrop-blur-xl space-y-4 max-h-[86vh] overflow-y-auto"
        style={{ backgroundColor: 'rgba(16, 26, 40, 0.96)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-base font-extrabold text-white flex items-center gap-1.5">
              <ListPlus className="h-4 w-4 text-emerald-300" />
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
          >
            <X className="h-4 w-4" />
          </button>
        </div>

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
              className="flex-1 rounded-xl border border-white/20 bg-black/30 px-3 py-2 text-xs font-bold text-white placeholder:text-white/45 outline-none focus:border-amber-300"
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
  );
};

interface CollectionDetailModalProps {
  open: boolean;
  onClose: () => void;
  universe?: UniverseCollection | null;
  playlist?: FamilyPlaylist | null;
}

export const CollectionDetailModal: React.FC<CollectionDetailModalProps> = ({
  open,
  onClose,
  universe,
  playlist,
}) => {
  const { isTv, shows, progressMap, openPlaylistPlayback, deleteFamilyPlaylist, toggleEpisodeInPlaylist } =
    useCinema();

  const resolvedItems: ResolvedEpisodeRef[] = useMemo(() => {
    if (!open) return [];
    if (universe) return universe.items;
    if (playlist) return resolvePlaylistRefs(shows, playlist.items);
    return [];
  }, [open, playlist, shows, universe]);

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
    onClose();
    openPlaylistPlayback(title, playlistRefs, startIdx);
  };

  return (
    <div
      data-tv-modal="true"
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(8, 14, 24, 0.80)' }}
      onClick={onClose}
    >
      <div
        className={`w-full ${isTv ? 'max-w-4xl' : 'max-w-2xl'} rounded-[28px] border border-white/20 overflow-hidden text-white shadow-2xl backdrop-blur-xl flex flex-col max-h-[88vh]`}
        style={{ backgroundColor: 'rgba(15, 24, 38, 0.97)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="relative overflow-hidden border-b border-white/12 p-5">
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
                    'linear-gradient(95deg, rgba(13, 21, 34, 0.94) 0%, rgba(13, 21, 34, 0.78) 58%, rgba(13, 21, 34, 0.45) 100%)',
                }}
              />
            </>
          )}
          <div className="relative z-10 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-extrabold text-white truncate drop-shadow">{title}</h2>
              <p className="mt-0.5 text-[11px] font-bold text-white/75">{subtitle}</p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {resolvedItems.length > 0 && (
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => handlePlayAll(0)}
                  className="bistro-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-extrabold"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>连播全部（{resolvedItems.length}）</span>
                </button>
              )}
              {playlist && (
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => {
                    deleteFamilyPlaylist(playlist.id);
                    onClose();
                  }}
                  className="rounded-xl border border-rose-400/40 bg-rose-500/18 px-2.5 py-2 text-xs font-extrabold text-rose-200 hover:bg-rose-500/30 cursor-pointer"
                  title="删除此片单"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
              <button
                type="button"
                data-tv-focusable="true"
                onClick={onClose}
                className="bistro-btn-soft flex h-9 w-9 items-center justify-center"
                aria-label="关闭"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        <div className="p-5 pt-3 flex-1 overflow-y-auto space-y-2">
          {resolvedItems.length === 0 ? (
            <div className="py-12 text-center text-xs font-bold text-white/65">
              该片单暂无剧集，可在节目详情页或播放页随时点击「加入片单」收藏进来。
            </div>
          ) : (
            resolvedItems.map((item, idx) => {
              const watched = isEpisodeWatched(progressMap[item.episode.fileId]);
              return (
                <div
                  key={`${item.episode.fileId}_${idx}`}
                  className="flex items-center gap-3 rounded-2xl border border-white/12 bg-white/6 hover:bg-white/12 p-2.5 transition-colors"
                >
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => handlePlayAll(idx)}
                    className="flex flex-1 items-center gap-3 min-w-0 text-left cursor-pointer"
                  >
                    <div className="relative h-14 w-24 shrink-0 overflow-hidden rounded-xl bg-[#101A26]">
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
