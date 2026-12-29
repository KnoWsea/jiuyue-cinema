import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Award, Star, Trash2, X } from 'lucide-react';
import {
  PRESET_REVIEW_TAGS,
  getEpisodeReviews,
  reviewMapKey,
} from '../engine/familySocialService';
import { useCinema } from '../store/useCinemaStore';

interface EpisodeReviewModalProps {
  open: boolean;
  onClose: () => void;
  fileId: string;
  rootId: string;
  seasonKey: string;
  episodeTitle: string;
  showTitle: string;
}

const STAR_HINTS = ['', '一般般', '还不错', '挺有意思', '强烈推荐', '封神必二刷！'];

export const EpisodeReviewModal: React.FC<EpisodeReviewModalProps> = ({
  open,
  onClose,
  fileId,
  rootId,
  seasonKey,
  episodeTitle,
  showTitle,
}) => {
  const { isTv, accountSession, familySocial, saveEpisodeReview } = useCinema();
  const selfKey = accountSession?.usernameKey || 'family';

  const existingSelf = useMemo(() => {
    return familySocial.reviews[reviewMapKey(selfKey, fileId)] || null;
  }, [familySocial.reviews, fileId, selfKey]);

  const otherReviews = useMemo(() => {
    return getEpisodeReviews(familySocial, fileId).filter((r) => r.authorKey !== selfKey);
  }, [familySocial, fileId, selfKey]);

  const [rating, setRating] = useState(0);
  const [tags, setTags] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const saveBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setRating(existingSelf?.rating || 0);
    setTags(Array.isArray(existingSelf?.tags) ? existingSelf.tags : []);
    setNote(existingSelf?.note || '');
  }, [existingSelf, fileId, open]);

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

  useEffect(() => {
    if (!open || !isTv) return;
    const t = window.setTimeout(() => {
      saveBtnRef.current?.focus({ preventScroll: true });
    }, 50);
    return () => window.clearTimeout(t);
  }, [isTv, open]);

  if (!open) return null;

  const toggleTag = (tag: string) => {
    setTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  const handleSave = () => {
    // 若用户只点了标签未点星星，自动记 5 星方便直进神回精选
    const finalRating = rating > 0 ? rating : tags.length > 0 ? 5 : 0;
    saveEpisodeReview({
      fileId,
      rootId,
      seasonKey,
      rating: finalRating,
      tags,
      note,
    });
    onClose();
  };

  const handleClear = () => {
    saveEpisodeReview({
      fileId,
      rootId,
      seasonKey,
      rating: 0,
      tags: [],
      note: '',
    });
    onClose();
  };

  const hasExisting = Boolean(
    existingSelf && (existingSelf.rating > 0 || existingSelf.tags.length > 0 || existingSelf.note)
  );

  return (
    <div
      data-tv-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.68)' }}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-md rounded-[26px] border border-white/25 p-4 sm:p-5 text-white shadow-2xl backdrop-blur-xl animate-pop-up space-y-4"
        style={{ backgroundColor: 'rgba(16, 26, 38, 0.96)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-amber-400/20 border border-amber-300/40 text-amber-200">
              <Award className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="text-sm sm:text-base font-extrabold text-white">神回收藏 &amp; 打分</div>
              <div className="text-[11px] font-bold text-white/65 truncate">
                {showTitle} · {episodeTitle}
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

        {/* 1-5 星评星 */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-bold text-white/75">
            <span>给这集打个分（≥4星自动收录首页神回）</span>
            <span className="text-amber-300 font-extrabold">
              {rating > 0 ? `${rating} 星 · ${STAR_HINTS[rating]}` : '未打分'}
            </span>
          </div>
          <div data-tv-row="true" className="grid grid-cols-5 gap-2">
            {[1, 2, 3, 4, 5].map((n) => {
              const active = n <= rating;
              return (
                <button
                  key={n}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => setRating(n)}
                  className={`flex flex-col items-center justify-center gap-0.5 rounded-xl border py-2.5 cursor-pointer transition-colors ${
                    active
                      ? 'bg-amber-400/25 border-amber-300/70 text-amber-200'
                      : 'bg-white/8 border-white/15 text-white/55 hover:bg-white/15'
                  }`}
                >
                  <Star className={`h-5 w-5 ${active ? 'fill-current text-amber-300' : ''}`} />
                  <span className="text-[10px] font-extrabold tabular-nums">{n}星</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 神回标签多选 */}
        <div className="space-y-1.5">
          <div className="text-xs font-bold text-white/75">贴个神回标签（可多选）</div>
          <div data-tv-row="true" className="flex flex-wrap gap-1.5">
            {PRESET_REVIEW_TAGS.map((tag) => {
              const active = tags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => toggleTag(tag)}
                  className={`rounded-full px-3 py-1.5 text-xs font-extrabold border cursor-pointer transition-colors ${
                    active
                      ? 'bg-amber-300 text-[#18222F] border-amber-200'
                      : 'bg-white/10 text-white/85 border-white/18 hover:bg-white/18'
                  }`}
                >
                  {tag}
                </button>
              );
            })}
          </div>
        </div>

        {/* 一句话短评（TV 端可选） */}
        {!isTv && (
          <div className="space-y-1">
            <div className="text-xs font-bold text-white/75">一句话记笑点（选填）</div>
            <input
              type="text"
              maxLength={80}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="比如：名侦探津田第一弹，从头笑到尾…"
              className="w-full rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-xs font-medium text-white placeholder:text-white/45 outline-none focus:border-white"
            />
          </div>
        )}

        {/* 其他家人的评价 */}
        {otherReviews.length > 0 && (
          <div className="rounded-2xl border border-white/12 bg-white/6 p-3 space-y-1.5">
            <div className="text-[11px] font-extrabold text-white/75">家人的评价</div>
            {otherReviews.map((r) => (
              <div key={r.authorKey} className="text-xs text-white/90 flex flex-wrap items-center gap-1.5">
                <span className="font-extrabold text-amber-200">{r.author}</span>
                {r.rating > 0 && (
                  <span className="text-[11px] font-extrabold text-amber-300 tabular-nums">
                    {'★'.repeat(r.rating)}
                  </span>
                )}
                {r.tags.map((t) => (
                  <span key={t} className="rounded-md bg-white/12 px-1.5 py-0.5 text-[10px] font-bold">
                    {t}
                  </span>
                ))}
                {r.note && <span className="text-[11px] text-white/75">“{r.note}”</span>}
              </div>
            ))}
          </div>
        )}

        {/* 底部按钮 */}
        <div data-tv-row="true" className="flex items-center gap-2 pt-1">
          <button
            ref={saveBtnRef}
            type="button"
            data-tv-focusable="true"
            onClick={handleSave}
            className="bistro-btn-primary flex-1 py-2.5 text-sm font-extrabold"
          >
            保存收藏
          </button>
          {hasExisting && (
            <button
              type="button"
              data-tv-focusable="true"
              onClick={handleClear}
              className="bistro-btn-soft px-3.5 py-2.5 text-xs font-extrabold inline-flex items-center gap-1 text-white/85"
              title="清除我的评分"
            >
              <Trash2 className="h-3.5 w-3.5" />
              清除
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
