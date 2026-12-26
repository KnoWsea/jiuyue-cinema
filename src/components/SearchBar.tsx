import React, { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';

interface SearchBarProps {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  isTv?: boolean;
  compact?: boolean;
}

/**
 * 统一智能搜索条（手机 APP / 投影仪 TV / Windows EXE 通用）：
 * - 单一搜索框默认同时支持精确匹配（优先置顶）与模糊匹配（多词/去标点/跳字），双引号包裹可强制精确
 * - 投影仪 TV 模式下默认渲染为普通按钮：方向键上下经过时仅高亮光标、绝不自动弹出输入法；
 *   只有光标停在搜索框上并按 OK/确认 后才切换为真实 <input> 呼出输入法，输入完成或失焦自动退出输入态。
 */
export const SearchBar: React.FC<SearchBarProps> = ({
  value,
  onChange,
  placeholder,
  isTv = false,
  compact = false,
}) => {
  const [tvEditing, setTvEditing] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!isTv || !tvEditing) return;
    const t = window.setTimeout(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      try {
        const len = el.value.length;
        el.setSelectionRange(len, len);
      } catch {
        // ignore
      }
    }, 20);
    return () => window.clearTimeout(t);
  }, [isTv, tvEditing]);

  const finishTvEditing = (refocusTrigger: boolean) => {
    setTvEditing(false);
    if (refocusTrigger) {
      window.setTimeout(() => {
        triggerBtnRef.current?.focus({ preventScroll: true });
      }, 30);
    }
  };

  return (
    <div
      className={`bistro-card flex items-center gap-2 ${
        compact ? 'px-3 py-2 rounded-2xl' : 'px-3.5 py-2.5'
      }`}
    >
      <Search className="h-4 w-4 text-white/70 shrink-0" />

      {isTv && !tvEditing ? (
        <button
          ref={triggerBtnRef}
          type="button"
          data-tv-focusable="true"
          onClick={() => setTvEditing(true)}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' ||
              e.key === ' ' ||
              e.key === 'Select' ||
              e.keyCode === 13 ||
              e.keyCode === 23 ||
              e.keyCode === 66
            ) {
              e.preventDefault();
              setTvEditing(true);
            }
          }}
          className="flex-1 min-w-0 text-left bg-transparent text-xs md:text-sm font-bold rounded-lg px-2 py-1 truncate cursor-pointer border border-transparent"
          aria-label={placeholder}
        >
          {value ? (
            <span className="text-white">{value}</span>
          ) : (
            <span className="text-white/55">{placeholder}（按确认键输入）</span>
          )}
        </button>
      ) : (
        <input
          ref={inputRef}
          type="text"
          value={value}
          data-tv-focusable="true"
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => {
            if (isTv) setTvEditing(false);
          }}
          onKeyDown={(e) => {
            if (isTv && (e.key === 'Enter' || e.keyCode === 13 || e.keyCode === 66)) {
              e.preventDefault();
              e.stopPropagation();
              inputRef.current?.blur();
              finishTvEditing(true);
              return;
            }
            if (e.key === 'Escape' || e.key === 'GoBack') {
              e.preventDefault();
              e.stopPropagation();
              if (isTv) {
                inputRef.current?.blur();
                finishTvEditing(true);
              } else if (value) {
                onChange('');
              }
            }
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          className="flex-1 min-w-0 bg-transparent text-xs md:text-sm font-bold text-white placeholder:text-white/50 outline-none rounded-lg px-1.5 py-1"
        />
      )}

      {value && (
        <button
          type="button"
          data-tv-focusable="true"
          onClick={() => {
            onChange('');
            if (isTv) setTvEditing(false);
          }}
          className="flex h-7 w-7 items-center justify-center rounded-full bg-white/12 hover:bg-white/25 text-white/85 cursor-pointer shrink-0"
          aria-label="清空搜索"
          title="清空搜索"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
};
