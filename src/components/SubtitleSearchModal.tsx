import React, { useEffect, useRef, useState } from 'react';
import { Database, Loader2, MessageSquareText, Play, Search, Sparkles, X } from 'lucide-react';
import {
  buildSubtitleIndex,
  getSubtitleIndexStats,
  searchSubtitleAndMoments,
  type SubtitleBuildProgress,
  type SubtitleSearchHit,
} from '../engine/subtitleIndexService';
import { formatDuration } from '../engine/progressService';
import { useCinema } from '../store/useCinemaStore';

interface SubtitleSearchModalProps {
  open: boolean;
  onClose: () => void;
  onJumpToHit: (hit: SubtitleSearchHit) => void;
}

const EXAMPLE_QUERIES = ['名侦探', '桐谷', '停车场', '整蛊', '骗人', '变装'];

export const SubtitleSearchModal: React.FC<SubtitleSearchModalProps> = ({
  open,
  onClose,
  onJumpToHit,
}) => {
  const { isTv, shows, familySocial, showToast } = useCinema();
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SubtitleSearchHit[]>([]);
  const [totalMatched, setTotalMatched] = useState(0);
  const [searching, setSearching] = useState(false);
  const [stats, setStats] = useState({ indexedEpisodes: 0, totalSubtitleEpisodes: 0, totalLines: 0 });
  const [buildProg, setBuildProg] = useState<SubtitleBuildProgress | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    void getSubtitleIndexStats(shows).then(setStats);
  }, [open, shows]);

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
    }, 180);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [familySocial, open, query, shows]);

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
        });
      },
      ctrl.signal
    );
    if (!ctrl.signal.aborted) {
      showToast(`台词索引已更新：已收录 ${finalProg.indexedEpisodes} 集共 ${finalProg.totalLines.toLocaleString()} 条台词`);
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

  return (
    <div
      data-tv-modal="true"
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(8, 14, 24, 0.80)' }}
      onClick={onClose}
    >
      <div
        className={`w-full ${isTv ? 'max-w-4xl' : 'max-w-2xl'} rounded-[28px] border border-white/20 p-5 text-white shadow-2xl backdrop-blur-xl flex flex-col max-h-[88vh] space-y-3.5`}
        style={{ backgroundColor: 'rgba(15, 24, 38, 0.97)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2.5">
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-extrabold text-white flex items-center gap-2">
              <MessageSquareText className="h-5 w-5 text-sky-300 shrink-0" />
              <span>搜台词空降名场面</span>
            </h2>
            <p className="mt-0.5 text-[11px] font-bold text-white/65 tabular-nums">
              已建本地台词索引 {stats.indexedEpisodes}/{stats.totalSubtitleEpisodes} 集（{stats.totalLines.toLocaleString()} 条台词）· 同时搜家庭弹幕名场面
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {stats.totalSubtitleEpisodes > 0 && (
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => void startBuild()}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-extrabold cursor-pointer ${
                  buildProg?.running
                    ? 'border-rose-300/50 bg-rose-500/20 text-rose-100'
                    : 'border-sky-300/45 bg-sky-500/18 text-sky-100 hover:bg-sky-500/28'
                }`}
              >
                {buildProg?.running ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>暂停 ({buildPct}%)</span>
                  </>
                ) : (
                  <>
                    <Database className="h-3.5 w-3.5" />
                    <span>
                      {stats.indexedEpisodes >= stats.totalSubtitleEpisodes ? '索引已满' : '补建台词索引'}
                    </span>
                  </>
                )}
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

        {buildProg?.running && (
          <div className="rounded-2xl border border-sky-300/30 bg-sky-500/12 p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-sky-100 tabular-nums">
              <span className="truncate">正在扫描字幕：{buildProg.currentTitle || '准备中…'}</span>
              <span className="shrink-0 ml-2">
                {buildProg.done}/{buildProg.total}（{buildProg.totalLines.toLocaleString()} 条）
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-white/15 overflow-hidden">
              <div className="h-full rounded-full bg-sky-300 transition-all" style={{ width: `${buildPct}%` }} />
            </div>
          </div>
        )}

        {/* 搜索输入框 */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-white/55" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入记得的一句爆笑台词、人名或梗（支持空格多词，如：名侦探 津田）"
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
          <div className="flex flex-wrap items-center gap-1.5">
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

        {/* 搜索结果列表 */}
        <div className="flex-1 overflow-y-auto space-y-2 pr-1">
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
                点右上角「补建台词索引」把云盘里的外挂 `.zh.srt` 一次性收录进本地缓存（支持断点续建，仅几 MB），以后搜任何一句梗都能直接跳到开说那一秒！
              </p>
            </div>
          ) : hits.length === 0 ? (
            <div className="py-10 text-center space-y-1.5">
              <div className="text-sm font-extrabold text-white">暂未搜到包含「{query}」的台词</div>
              {stats.indexedEpisodes < stats.totalSubtitleEpisodes && (
                <div className="text-xs font-bold text-amber-200/85">
                  提示：还有 {stats.totalSubtitleEpisodes - stats.indexedEpisodes} 集字幕未建索引，点右上角「补建台词索引」可覆盖全库！
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="text-[11px] font-bold text-white/65 px-1 tabular-nums">
                命中 {totalMatched} 条台词{totalMatched > hits.length ? `（展示前 ${hits.length} 条）` : ''}，点任意一条直接空降播放
              </div>
              {hits.map((hit, idx) => (
                <button
                  key={`${hit.fileId}_${hit.timeSec}_${idx}`}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => {
                    onClose();
                    onJumpToHit(hit);
                  }}
                  className="w-full rounded-2xl border border-white/12 bg-white/6 hover:bg-white/14 p-3 text-left transition-colors cursor-pointer flex items-center justify-between gap-3"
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
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
