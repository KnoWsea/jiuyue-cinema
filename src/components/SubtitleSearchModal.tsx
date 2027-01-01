import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Database,
  Loader2,
  MessageSquareText,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  buildSubtitleIndex,
  getSubtitleIndexStats,
  searchSubtitleAndMoments,
  type SubtitleBuildProgress,
  type SubtitleIndexFailure,
  type SubtitleSearchHit,
} from '../engine/subtitleIndexService';
import { formatDuration } from '../engine/progressService';
import { useModalBackHandler } from '../engine/backHandlerStack';
import { useCinema } from '../store/useCinemaStore';

interface SubtitleSearchModalProps {
  open: boolean;
  onClose: () => void;
  onJumpToHit: (hit: SubtitleSearchHit, meta: { query: string; scrollTop: number; hitKey: string }) => void;
  initialQuery?: string;
  initialScrollTop?: number;
  highlightHitKey?: string | null;
}

const EXAMPLE_QUERIES = ['名侦探', '桐谷', '停车场', '整蛊', '骗人', '变装'];

export const SubtitleSearchModal: React.FC<SubtitleSearchModalProps> = ({
  open,
  onClose,
  onJumpToHit,
  initialQuery,
  initialScrollTop,
  highlightHitKey,
}) => {
  const { isTv, shows, familySocial, showToast, discoverAndScanBackupRoots, discoveringRoots } = useCinema();
  const [query, setQuery] = useState(initialQuery || '');
  const [hits, setHits] = useState<SubtitleSearchHit[]>([]);
  const [totalMatched, setTotalMatched] = useState(0);
  const [searching, setSearching] = useState(false);
  const [stats, setStats] = useState<{
    indexedEpisodes: number;
    totalSubtitleEpisodes: number;
    totalLines: number;
    failedItems: SubtitleIndexFailure[];
  }>({ indexedEpisodes: 0, totalSubtitleEpisodes: 0, totalLines: 0, failedItems: [] });
  const [buildProg, setBuildProg] = useState<SubtitleBuildProgress | null>(null);
  const [failuresExpanded, setFailuresExpanded] = useState(false);
  const [flashHitKey, setFlashHitKey] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const pendingRestoreScrollRef = useRef<number | null>(null);
  const pendingRestoreKeyRef = useRef<string | null>(null);

  useModalBackHandler(open, onClose);

  useEffect(() => {
    if (!open) return;
    if (typeof initialQuery === 'string' && initialQuery.trim()) {
      setQuery(initialQuery);
    }
    if (typeof initialScrollTop === 'number' && initialScrollTop > 0) {
      pendingRestoreScrollRef.current = initialScrollTop;
    }
    if (highlightHitKey) {
      pendingRestoreKeyRef.current = highlightHitKey;
    }
    void getSubtitleIndexStats(shows).then(setStats);
  }, [highlightHitKey, initialQuery, initialScrollTop, open, shows]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (!q) {
      setHits([]);
      setTotalMatched(0);
      return;
    }
    let alive = true;
    const delay = pendingRestoreKeyRef.current ? 10 : 180;
    const t = window.setTimeout(() => {
      setSearching(true);
      void searchSubtitleAndMoments({ query: q, shows, social: familySocial, limit: 80 })
        .then((res) => {
          if (!alive) return;
          setHits(res.hits);
          setTotalMatched(res.totalMatched);
          setStats((prev) => ({
            ...prev,
            indexedEpisodes: res.indexedEpisodes,
            totalSubtitleEpisodes: res.totalSubtitleEpisodes,
          }));
        })
        .finally(() => {
          if (alive) setSearching(false);
        });
    }, delay);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [familySocial, open, query, shows]);

  // 检索结果渲染完后，若是从播放器返回，恢复滚动位置与命中高亮
  useLayoutEffect(() => {
    if (!open || searching || hits.length === 0) return;
    const scrollTarget = pendingRestoreScrollRef.current;
    const keyTarget = pendingRestoreKeyRef.current;
    if (scrollTarget === null && !keyTarget) return;

    pendingRestoreScrollRef.current = null;
    pendingRestoreKeyRef.current = null;

    const apply = () => {
      const box = listRef.current;
      if (box && typeof scrollTarget === 'number' && scrollTarget > 0) {
        box.scrollTop = scrollTarget;
      }
      const btn = keyTarget ? itemRefs.current[keyTarget] : null;
      if (btn && box) {
        const bRect = box.getBoundingClientRect();
        const tRect = btn.getBoundingClientRect();
        if (tRect.top < bRect.top + 8 || tRect.bottom > bRect.bottom - 8) {
          btn.scrollIntoView({ block: 'center' });
        }
        if (isTv) btn.focus({ preventScroll: true });
      }
    };
    apply();
    const raf = window.requestAnimationFrame(apply);
    if (keyTarget && !isTv) setFlashHitKey(keyTarget);
    return () => window.cancelAnimationFrame(raf);
  }, [hits.length, isTv, open, searching]);

  useEffect(() => {
    if (!flashHitKey) return;
    const t = window.setTimeout(() => setFlashHitKey(null), 1100);
    return () => window.clearTimeout(t);
  }, [flashHitKey]);

  if (!open) return null;

  const startBuild = async () => {
    if (buildProg?.running) {
      abortRef.current?.abort();
      setBuildProg((p) => (p ? { ...p, running: false } : null));
      showToast('已暂停台词索引构建（已缓存进度自动保留）');
      return;
    }
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const finalProg = await buildSubtitleIndex(
      shows,
      (p) => {
        setBuildProg(p);
        setStats({
          indexedEpisodes: p.indexedEpisodes,
          totalSubtitleEpisodes: p.total,
          totalLines: p.totalLines,
          failedItems: p.failedItems,
        });
      },
      ctrl.signal
    );
    if (!ctrl.signal.aborted) {
      if (finalProg.failed > 0) {
        const c503 = finalProg.failedItems.filter((f) => f.kind === 'server_503').length;
        const c404 = finalProg.failedItems.filter((f) => f.kind === 'not_found').length;
        setFailuresExpanded(true);
        if (c503 > 0 && c404 > 0) {
          showToast(`已收录 ${finalProg.indexedEpisodes}/${finalProg.total} 集（${c503} 集云盘 503 维护中，${c404} 集请点首页刷新）`);
        } else if (c503 === finalProg.failed) {
          showToast(`已收录 ${finalProg.indexedEpisodes}/${finalProg.total} 集，另 ${c503} 集云盘存储节点暂时维护 (503)`);
        } else if (c404 === finalProg.failed) {
          showToast(`已收录 ${finalProg.indexedEpisodes}/${finalProg.total} 集，另 ${c404} 集云端已变动，请先点首页「刷新」`);
        } else {
          showToast(`已收录 ${finalProg.indexedEpisodes}/${finalProg.total} 集，另 ${finalProg.failed} 集暂无法拉取（已列出明细）`);
        }
      } else {
        setFailuresExpanded(false);
        showToast(`台词索引已满：共收录 ${finalProg.indexedEpisodes} 集 ${finalProg.totalLines.toLocaleString()} 条台词`);
      }
    }
  };

  const renderHighlighted = (text: string) => {
    const tokens = query
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!tokens.length) return text;
    const escaped = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
    return parts.map((part, i) =>
      tokens.some((t) => t.toLowerCase() === part.toLowerCase()) ? (
        <mark key={i} className="rounded bg-amber-300/90 px-0.5 text-[#121C2A] font-extrabold">
          {part}
        </mark>
      ) : (
        <React.Fragment key={i}>{part}</React.Fragment>
      )
    );
  };

  const buildPct =
    buildProg && buildProg.total > 0
      ? Math.min(100, Math.round((buildProg.done / buildProg.total) * 100))
      : 0;

  const failedItems = stats.failedItems || [];
  const failed503Count = failedItems.filter((f) => f.kind === 'server_503').length;
  const failed404Count = failedItems.filter((f) => f.kind === 'not_found').length;
  const missingCount = Math.max(0, stats.totalSubtitleEpisodes - stats.indexedEpisodes);
  const onlyKnownFailuresLeft =
    missingCount > 0 && failedItems.length > 0 && stats.indexedEpisodes + failedItems.length >= stats.totalSubtitleEpisodes;

  const failureSummaryText = (() => {
    if (!failedItems.length) return '';
    if (failed503Count === failedItems.length) {
      return `${failedItems.length} 集所在天翼云盘存储节点暂时维护（503），等云盘恢复后点「重试失败」即可补齐`;
    }
    if (failed404Count === failedItems.length) {
      return `${failedItems.length} 集云端文件已变动/去重，请先关闭后点首页「刷新」同步最新片库`;
    }
    const parts: string[] = [];
    if (failed503Count > 0) parts.push(`${failed503Count} 集云盘 503 节点维护`);
    if (failed404Count > 0) parts.push(`${failed404Count} 集已变动需点首页「刷新」`);
    const other = failedItems.length - failed503Count - failed404Count;
    if (other > 0) parts.push(`${other} 集拉取异常`);
    return `${failedItems.length} 集暂无法收录（${parts.join('，')}）`;
  })();

  return (
    <div
      data-tv-modal="true"
      className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-4"
      style={{ backgroundColor: 'rgba(8, 14, 24, 0.80)' }}
      onClick={onClose}
    >
      <div
        className={`cinema-modal-surface w-full ${isTv ? 'max-w-4xl' : 'max-w-2xl'} max-h-[88vh] rounded-[26px] border border-white/20 p-4 sm:p-5 text-white shadow-2xl backdrop-blur-xl flex flex-col gap-3 overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 固定顶栏（shrink-0，严防长结果列表压扁标题和输入框） */}
        <div className="shrink-0 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <h2 className="text-base sm:text-lg font-extrabold text-white flex items-center gap-2">
                <MessageSquareText className="h-5 w-5 text-sky-300 shrink-0" />
                <span className="truncate">搜台词空降名场面</span>
              </h2>
              <p className="mt-0.5 text-[11px] font-bold text-white/65 tabular-nums leading-snug">
                已建本地台词索引 {stats.indexedEpisodes}/{stats.totalSubtitleEpisodes} 集（{stats.totalLines.toLocaleString()} 条）
                {failedItems.length > 0 ? ` · ${failedItems.length} 集暂不可用` : ''}
                {' · '}同时搜家庭弹幕
              </p>
            </div>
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

          {stats.totalSubtitleEpisodes > 0 && (
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => void startBuild()}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-extrabold cursor-pointer ${
                  buildProg?.running
                    ? 'border-rose-300/50 bg-rose-500/20 text-rose-100'
                    : onlyKnownFailuresLeft
                      ? 'border-amber-300/50 bg-amber-500/18 text-amber-100 hover:bg-amber-500/28'
                      : 'border-sky-300/45 bg-sky-500/18 text-sky-100 hover:bg-sky-500/28'
                }`}
              >
                {buildProg?.running ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>暂停 ({buildPct}%)</span>
                  </>
                ) : onlyKnownFailuresLeft ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>重试失败 ({failedItems.length})</span>
                  </>
                ) : (
                  <>
                    <Database className="h-3.5 w-3.5" />
                    <span>
                      {stats.indexedEpisodes >= stats.totalSubtitleEpisodes ? '台词索引已满' : '补建台词索引'}
                    </span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>

        {buildProg?.running && (
          <div className="shrink-0 rounded-2xl border border-sky-300/30 bg-sky-500/12 p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-sky-100 tabular-nums">
              <span className="truncate">正在扫描字幕：{buildProg.currentTitle || '准备中…'}</span>
              <span className="shrink-0 ml-2">
                {buildProg.done}/{buildProg.total}（{buildProg.totalLines.toLocaleString()} 条
                {buildProg.failed > 0 ? ` · ${buildProg.failed} 失败` : ''}）
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-white/15 overflow-hidden">
              <div className="h-full rounded-full bg-sky-300 transition-all" style={{ width: `${buildPct}%` }} />
            </div>
          </div>
        )}

        {/* 失败剧集透明明细（例如天翼云盘 OBS 503 节点维护或需刷新片库，点击可展开/收起） */}
        {!buildProg?.running && failedItems.length > 0 && (
          <div className="shrink-0 rounded-2xl border border-amber-300/35 bg-amber-500/12 px-3 py-2.5 space-y-2">
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => setFailuresExpanded((v) => !v)}
              className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
            >
              <div className="min-w-0 flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-300 shrink-0 mt-0.5" />
                <span className="text-[11.5px] font-extrabold text-amber-100 leading-snug">
                  {failureSummaryText}
                </span>
              </div>
              <span className="inline-flex items-center gap-0.5 text-[11px] font-bold text-amber-200/85 shrink-0">
                <span>{failuresExpanded ? '收起' : '明细'}</span>
                {failuresExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </span>
            </button>

            {failed404Count > 0 && (
              <div className="flex items-center justify-end pt-0.5">
                <button
                  type="button"
                  data-tv-focusable="true"
                  disabled={discoveringRoots}
                  onClick={() => void discoverAndScanBackupRoots(false)}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300/45 bg-amber-500/20 hover:bg-amber-500/30 px-2.5 py-1 text-[11px] font-extrabold text-amber-100 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`h-3 w-3 ${discoveringRoots ? 'animate-spin' : ''}`} />
                  <span>{discoveringRoots ? '刷新片库中…' : '立即刷新片库同步最新集数'}</span>
                </button>
              </div>
            )}

            {failuresExpanded && (
              <div className="max-h-36 overflow-y-auto overscroll-contain space-y-1.5 pt-1 border-t border-amber-300/20 pr-0.5">
                {failedItems.map((f) => (
                  <div
                    key={f.fileId}
                    className="rounded-xl border border-white/10 bg-white/6 px-2.5 py-1.5 text-[11px] leading-snug"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-extrabold text-white truncate">
                        {f.showTitle} · {f.date || f.seasonLabel}
                      </span>
                      <span className="shrink-0 text-[10px] font-bold text-amber-200/85">
                        {f.reason}
                      </span>
                    </div>
                    <div className="text-[10.5px] font-bold text-white/65 truncate mt-0.5">
                      {f.episodeTitle}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 搜索输入框 */}
        <div className="shrink-0 relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-white/55" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入记得的一句爆笑台词、人名或梗（如：名侦探 津田）"
            className="w-full rounded-2xl border border-white/22 bg-black/35 pl-10 pr-10 py-2.5 text-sm font-bold text-white placeholder:text-white/45 outline-none focus:border-sky-300"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-white/60 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* 快捷词条 */}
        {!query.trim() && (
          <div className="shrink-0 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-bold text-white/55 mr-1">试试搜：</span>
            {EXAMPLE_QUERIES.map((kw) => (
              <button
                key={kw}
                type="button"
                data-tv-focusable="true"
                onClick={() => setQuery(kw)}
                className="rounded-full border border-white/15 bg-white/8 hover:bg-white/16 px-2.5 py-1 text-[11px] font-extrabold text-white/90 cursor-pointer"
              >
                {kw}
              </button>
            ))}
          </div>
        )}

        {/* 搜索结果列表（min-h-0 独立滚动） */}
        <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-2 pr-0.5">
          {searching ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs font-bold text-white/70">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>正在检索台词库…</span>
            </div>
          ) : !query.trim() ? (
            <div className="rounded-2xl border border-white/10 bg-white/4 p-6 text-center space-y-2">
              <Sparkles className="h-7 w-7 text-sky-300 mx-auto" />
              <div className="text-sm font-extrabold text-white">记得哪句台词，直接空降那一秒！</div>
              <p className="text-xs font-bold text-white/65 max-w-md mx-auto leading-relaxed">
                点「补建台词索引」把云盘里的外挂 `.zh.srt` 一次性收录进本地缓存（支持断点续建，仅几 MB），以后搜任何一句梗都能直接跳到开说那一秒！
              </p>
            </div>
          ) : hits.length === 0 ? (
            <div className="py-10 text-center space-y-1.5">
              <div className="text-sm font-extrabold text-white">暂未搜到包含「{query}」的台词</div>
              {missingCount > 0 && !onlyKnownFailuresLeft && (
                <div className="text-xs font-bold text-amber-200/85">
                  提示：还有 {missingCount} 集字幕未建索引，点「补建台词索引」可覆盖全库！
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="text-[11px] font-bold text-white/65 px-1 tabular-nums">
                命中 {totalMatched} 条台词{totalMatched > hits.length ? `（展示前 ${hits.length} 条）` : ''}，点任意一条直接空降播放
              </div>
              {hits.map((hit, idx) => {
                const hitKey = `${hit.fileId}_${hit.timeSec}_${idx}`;
                const highlighted = flashHitKey === hitKey;
                return (
                  <button
                    key={hitKey}
                    ref={(el) => {
                      itemRefs.current[hitKey] = el;
                    }}
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => {
                      const scrollTop = listRef.current?.scrollTop || 0;
                      onClose();
                      onJumpToHit(hit, { query, scrollTop, hitKey });
                    }}
                    className={`w-full rounded-2xl border p-3 text-left transition-colors cursor-pointer flex items-center justify-between gap-3 ${
                      highlighted
                        ? 'border-amber-400/80 bg-amber-400/16 ring-1 ring-amber-400/50'
                        : 'border-white/12 bg-white/6 hover:bg-white/14'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-extrabold tabular-nums ${
                            hit.source === 'moment'
                              ? 'bg-amber-400/25 text-amber-200 border border-amber-300/40'
                              : 'bg-sky-400/25 text-sky-200 border border-sky-300/40'
                          }`}
                        >
                          {hit.source === 'moment' ? `💬 ${hit.author || '家人'}弹幕` : '📝 字幕'} · {formatDuration(hit.timeSec)}
                        </span>
                        <span className="text-[11px] font-extrabold text-white/85 truncate">
                          {hit.showTitle} · {hit.seasonLabel}
                        </span>
                      </div>
                      <div className="text-xs sm:text-sm font-extrabold text-white leading-snug">
                        “{renderHighlighted(hit.text)}”
                      </div>
                      <div className="text-[10.5px] font-bold text-white/55 truncate">
                        {hit.episodeTitle}
                        {hit.date ? ` · ${hit.date}` : ''}
                      </div>
                    </div>
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white text-[#141E2B] shadow">
                      <Play className="h-4 w-4 fill-current ml-0.5" />
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
