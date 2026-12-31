import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Dices, Eye, Film, Play, RefreshCw, Sparkles, Star, X } from 'lucide-react';
import { CloudImage } from './CloudImage';
import { getCachedEpisodeDuration } from '../engine/durationCache';
import {
  getEpisodeMoments,
  getEpisodeReviews,
  getOtherFamilyStatusForEpisode,
  type EnrichedEpisodeRef,
} from '../engine/familySocialService';
import { getShowDisplayTitles, isEpisodeWatched } from '../engine/library';
import { formatDuration } from '../engine/progressService';
import { useCinema } from '../store/useCinemaStore';

type WatchFilter = 'unwatched' | 'both_unwatched' | 'all';
type DurationFilter = 'any' | 'short' | 'long';

interface RandomEpisodeModalProps {
  open: boolean;
  onClose: () => void;
  onPlay: (ref: EnrichedEpisodeRef) => void;
  initialRootId?: string;
}

export const RandomEpisodeModal: React.FC<RandomEpisodeModalProps> = ({
  open,
  onClose,
  onPlay,
  initialRootId,
}) => {
  const { isTv, roots, shows, progressMap, familyMembers, familySocial } = useCinema();

  const [watchFilter, setWatchFilter] = useState<WatchFilter>('unwatched');
  const [durationFilter, setDurationFilter] = useState<DurationFilter>('any');
  const [selectedRoots, setSelectedRoots] = useState<string[]>(() => (initialRootId ? [initialRootId] : []));
  const [picked, setPicked] = useState<EnrichedEpisodeRef | null>(null);
  const [rolling, setRolling] = useState(false);

  const historyRef = useRef<Set<string>>(new Set());
  const rollTimerRef = useRef<number | null>(null);
  const primaryBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedRoots(initialRootId ? [initialRootId] : []);
      historyRef.current.clear();
    } else if (rollTimerRef.current !== null) {
      window.clearInterval(rollTimerRef.current);
      rollTimerRef.current = null;
      setRolling(false);
    }
  }, [initialRootId, open]);

  useEffect(() => {
    if (!open) return;
    const win = window as unknown as { __jycModalBack?: () => boolean };
    const prev = win.__jycModalBack;
    win.__jycModalBack = () => {
      onClose();
      return true;
    };
    return () => {
      win.__jycModalBack = prev;
    };
  }, [onClose, open]);

  const hasFamily = familyMembers.length > 0;

  // 符合筛选条件的候选池
  const pool = useMemo<EnrichedEpisodeRef[]>(() => {
    const allowedRoots = selectedRoots.length > 0 ? new Set(selectedRoots) : null;
    const list: EnrichedEpisodeRef[] = [];

    for (const root of roots) {
      if (allowedRoots && !allowedRoots.has(root.id)) continue;
      const show = shows[root.id];
      if (!show) continue;
      for (const season of show.seasons) {
        season.episodes.forEach((episode, index) => {
          const selfProg = progressMap[episode.fileId];
          const selfWatched = isEpisodeWatched(selfProg);

          if (watchFilter === 'unwatched' && selfWatched) return;
          if (watchFilter === 'both_unwatched') {
            if (selfWatched) return;
            const other = getOtherFamilyStatusForEpisode(familyMembers, episode.fileId);
            if (other.watchedBy.length > 0) return;
          }

          if (durationFilter !== 'any') {
            const dur =
              episode.duration ||
              selfProg?.duration ||
              getCachedEpisodeDuration(episode.fileId) ||
              0;
            if (dur <= 0) return;
            if (durationFilter === 'short' && dur > 65 * 60) return;
            if (durationFilter === 'long' && dur < 75 * 60) return;
          }

          list.push({ show, season, episode, index });
        });
      }
    }
    return list;
  }, [durationFilter, familyMembers, progressMap, roots, selectedRoots, shows, watchFilter]);

  const rollOnce = useCallback(
    (animate = true) => {
      if (rollTimerRef.current !== null) {
        window.clearInterval(rollTimerRef.current);
        rollTimerRef.current = null;
      }
      if (pool.length === 0) {
        setPicked(null);
        setRolling(false);
        return;
      }

      const pickRandom = (): EnrichedEpisodeRef => {
        let candidates = pool.filter((item) => !historyRef.current.has(item.episode.fileId));
        if (candidates.length === 0) {
          historyRef.current.clear();
          candidates = pool;
        }
        return candidates[Math.floor(Math.random() * candidates.length)];
      };

      const finalPick = pickRandom();
      historyRef.current.add(finalPick.episode.fileId);

      if (!animate || pool.length === 1) {
        setPicked(finalPick);
        setRolling(false);
        return;
      }

      setRolling(true);
      let step = 0;
      const maxSteps = 6;
      rollTimerRef.current = window.setInterval(() => {
        step += 1;
        if (step >= maxSteps) {
          if (rollTimerRef.current !== null) {
            window.clearInterval(rollTimerRef.current);
            rollTimerRef.current = null;
          }
          setPicked(finalPick);
          setRolling(false);
        } else {
          setPicked(pool[Math.floor(Math.random() * pool.length)]);
        }
      }, 55);
    },
    [pool]
  );

  // 打开弹窗或条件变化导致当前结果不在池内时自动抽一集
  useEffect(() => {
    if (!open) return;
    if (pool.length === 0) {
      setPicked(null);
      return;
    }
    if (!picked || !pool.some((p) => p.episode.fileId === picked.episode.fileId)) {
      rollOnce(false);
    }
  }, [open, picked, pool, rollOnce]);

  useEffect(() => {
    if (!open || !isTv) return;
    const t = window.setTimeout(() => {
      primaryBtnRef.current?.focus({ preventScroll: true });
    }, 60);
    return () => window.clearTimeout(t);
  }, [isTv, open]);

  if (!open) return null;

  const toggleRoot = (rootId: string) => {
    setSelectedRoots((prev) =>
      prev.includes(rootId) ? prev.filter((id) => id !== rootId) : [...prev, rootId]
    );
  };

  const pickedDur = picked
    ? picked.episode.duration ||
      progressMap[picked.episode.fileId]?.duration ||
      getCachedEpisodeDuration(picked.episode.fileId) ||
      0
    : 0;
  const pickedOther = picked ? getOtherFamilyStatusForEpisode(familyMembers, picked.episode.fileId) : null;
  const pickedReviews = picked ? getEpisodeReviews(familySocial, picked.episode.fileId) : [];
  const pickedMoments = picked ? getEpisodeMoments(familySocial, picked.episode.fileId) : [];
  const pickedShowTitle = picked ? getShowDisplayTitles(picked.show.root.name, picked.show.meta).primary : '';

  const filtersBlock = (
    <div className="space-y-3">
      {/* 筛选 1：观看状态 */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-bold text-white/60">观看范围</div>
        <div data-tv-row="true" className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: 'unwatched', label: '只抽未看过' },
              ...(hasFamily ? [{ key: 'both_unwatched', label: '两人都没看过' }] : []),
              { key: 'all', label: '全部随便抽' },
            ] as Array<{ key: WatchFilter; label: string }>
          ).map((opt) => {
            const active = watchFilter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                data-tv-focusable="true"
                onClick={() => setWatchFilter(opt.key)}
                className={`rounded-full px-3 py-1.5 text-xs font-extrabold border transition-colors cursor-pointer ${
                  active
                    ? 'bg-white text-[#141E2B] border-white'
                    : 'bg-white/10 text-white/85 border-white/18 hover:bg-white/18'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 筛选 2：时长档位 */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-bold text-white/60">时长档位</div>
        <div data-tv-row="true" className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: 'any', label: '不限时长' },
              { key: 'short', label: '下饭集 ≤65分' },
              { key: 'long', label: '大SP ≥75分' },
            ] as Array<{ key: DurationFilter; label: string }>
          ).map((opt) => {
            const active = durationFilter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                data-tv-focusable="true"
                onClick={() => setDurationFilter(opt.key)}
                className={`rounded-full px-3 py-1.5 text-xs font-extrabold border transition-colors cursor-pointer ${
                  active
                    ? 'border-[#FDE68A] text-[#18222F]'
                    : 'bg-white/10 text-white/85 border-white/18 hover:bg-white/18'
                }`}
                style={active ? { backgroundColor: '#FCD34D', color: '#18222F' } : undefined}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 筛选 3：片库多选 */}
      {roots.length > 1 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-bold text-white/60">片库范围（可多选）</div>
          <div data-tv-row="true" className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => setSelectedRoots([])}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-extrabold border cursor-pointer ${
                selectedRoots.length === 0
                  ? 'bg-sky-400/30 text-sky-100 border-sky-300/60'
                  : 'bg-white/8 text-white/75 border-white/15 hover:bg-white/15'
              }`}
            >
              全部片库
            </button>
            {roots.map((r) => {
              const active = selectedRoots.includes(r.id);
              const title = getShowDisplayTitles(r.name, shows[r.id]?.meta).primary;
              return (
                <button
                  key={r.id}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => toggleRoot(r.id)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-extrabold border cursor-pointer max-w-[152px] truncate ${
                    active
                      ? 'bg-sky-400/30 text-sky-100 border-sky-300/60'
                      : 'bg-white/8 text-white/75 border-white/15 hover:bg-white/15'
                  }`}
                >
                  {title}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  const previewCard = picked ? (
    <div
      className={`rounded-2xl border border-white/20 overflow-hidden transition-opacity ${
        rolling ? 'opacity-80' : 'opacity-100'
      }`}
      style={{ backgroundColor: 'rgba(255, 255, 255, 0.08)' }}
    >
      {/* 使用显式像素高度 h-44 / h-48 替代 aspect-video，100% 兼容 Chrome < 88 老旧投影仪 WebView */}
      <div className={`relative w-full overflow-hidden bg-[#141F2C] ${isTv ? 'h-48' : 'h-44 sm:h-48'}`}>
        <CloudImage
          fileId={picked.episode.coverFileId}
          directUrl={picked.episode.thumbUrl}
          fallbackUrl={picked.show.fallbackImage}
          alt={picked.episode.title}
          className="h-full w-full object-cover"
          placeholder={
            <div className="flex h-full w-full items-center justify-center">
              <Film className="h-8 w-8 text-white/40" />
            </div>
          }
        />
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background: 'linear-gradient(180deg, rgba(0,0,0,0.28) 0%, rgba(0,0,0,0) 45%, rgba(0,0,0,0.45) 100%)',
          }}
        />
        <span
          className="absolute left-2.5 top-2.5 max-w-[66%] truncate rounded-lg px-2.5 py-1 text-[11px] font-extrabold text-white"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.72)' }}
        >
          {pickedShowTitle} · {picked.season.label}
        </span>
        {pickedDur > 0 && (
          <span
            className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-extrabold text-white tabular-nums"
            style={{ backgroundColor: 'rgba(0, 0, 0, 0.72)' }}
          >
            <Clock className="h-3 w-3 text-[#FCD34D]" />
            {formatDuration(pickedDur)}
          </span>
        )}
      </div>

      {/* 标题与标签放在封面下方独立区块，彻底防止被底部按钮遮挡或裁切 */}
      <div className="p-3 space-y-1.5">
        <div className="text-sm font-extrabold text-white line-clamp-2 leading-snug">
          {picked.index + 1}、{picked.episode.title}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] font-bold text-white/80">
          {picked.episode.date && <span className="tabular-nums">{picked.episode.date}</span>}
          {pickedOther && pickedOther.watchedBy.length > 0 ? (
            <span className="inline-flex items-center gap-0.5 rounded-md bg-indigo-500/45 border border-indigo-300/40 px-1.5 py-0.5 text-indigo-100">
              <Eye className="h-3 w-3" />
              {pickedOther.watchedBy.join('、')}已看
            </span>
          ) : hasFamily && !isEpisodeWatched(progressMap[picked.episode.fileId]) ? (
            <span className="inline-flex items-center gap-0.5 rounded-md bg-emerald-500/35 border border-emerald-300/40 px-1.5 py-0.5 text-emerald-100">
              <Sparkles className="h-3 w-3" />
              全家都没看过
            </span>
          ) : null}
          {pickedReviews.length > 0 && (
            <span className="inline-flex items-center gap-0.5 rounded-md bg-amber-500/35 border border-amber-300/45 px-1.5 py-0.5 text-amber-100">
              <Star className="h-3 w-3 fill-current" />
              {pickedReviews[0].rating > 0 ? `${pickedReviews[0].rating}星` : '神回'}
            </span>
          )}
          {pickedMoments.length > 0 && (
            <span className="rounded-md bg-white/15 px-1.5 py-0.5 text-white tabular-nums">
              {pickedMoments.length} 条高能
            </span>
          )}
        </div>
      </div>
    </div>
  ) : (
    <div className="rounded-2xl border border-white/15 bg-white/6 p-6 text-center space-y-1.5">
      <div className="text-sm font-extrabold text-white">当前条件下没有可抽的剧集</div>
      <div className="text-xs font-bold text-white/65">
        可以切换为「不限时长」或「全部随便抽」，或勾选更多片库再试试！
      </div>
    </div>
  );

  const actionButtons = (
    <div data-tv-row="true" className="grid grid-cols-2 gap-2.5">
      <button
        ref={primaryBtnRef}
        type="button"
        data-tv-focusable="true"
        disabled={!picked || rolling}
        onClick={() => {
          if (!picked) return;
          onClose();
          onPlay(picked);
        }}
        className="bistro-btn-primary py-3 text-sm font-extrabold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
      >
        <Play className="h-4 w-4 fill-current" />
        就看这集
      </button>
      <button
        type="button"
        data-tv-focusable="true"
        disabled={pool.length === 0 || rolling}
        onClick={() => rollOnce(true)}
        className="bistro-btn-soft py-3 text-sm font-extrabold inline-flex items-center justify-center gap-1.5 text-white disabled:opacity-50"
      >
        <RefreshCw className={`h-4 w-4 ${rolling ? 'animate-spin' : ''}`} />
        {rolling ? '抽取中…' : '换一集'}
      </button>
    </div>
  );

  return (
    <div
      data-tv-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.72)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`w-full ${
          isTv ? 'max-w-4xl' : 'max-w-md sm:max-w-lg'
        } max-h-[90vh] flex flex-col rounded-[26px] border border-white/25 p-4 sm:p-5 text-white shadow-2xl animate-pop-up overflow-hidden`}
        style={{ backgroundColor: 'rgba(16, 26, 38, 0.97)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏固定不压缩（shrink-0），与正文留出清晰分割线与间距 */}
        <div className="shrink-0 flex items-center justify-between gap-2 pb-3 mb-3 border-b border-white/12">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-amber-400/20 border border-amber-300/40 text-amber-200">
              <Dices className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="text-base font-extrabold text-white leading-tight">下饭抽一集</div>
              <div className="mt-0.5 text-[11px] font-bold text-white/65 tabular-nums">
                候选池共 {pool.length} 集 · 专治选片困难症
              </div>
            </div>
          </div>
          <button
            type="button"
            data-tv-focusable="true"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-white/12 hover:bg-white/22 text-white cursor-pointer shrink-0"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 投影仪 TV 端：横屏双栏宽屏布局（左筛选 + 右封面/标题/起播），一屏完整展现绝不裁切 */}
        {isTv ? (
          <div className="flex-1 min-h-0 flex items-start gap-5 overflow-y-auto overscroll-contain pr-0.5">
            <div className="flex-1 min-w-0">{filtersBlock}</div>
            <div className="w-[340px] lg:w-[380px] shrink-0 space-y-3">
              {previewCard}
              {actionButtons}
            </div>
          </div>
        ) : (
          <>
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-3.5 pr-0.5">
              {filtersBlock}
              {previewCard}
            </div>
            <div className="shrink-0 pt-3 mt-3 border-t border-white/12">{actionButtons}</div>
          </>
        )}
      </div>
    </div>
  );
};
