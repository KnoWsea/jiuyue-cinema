import React, { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { SearchMode } from '../engine/search';

interface SearchBarProps {
  value: string;
  onChange: (next: string) => void;
  mode: SearchMode;
  onModeChange: (next: SearchMode) => void;
  placeholder: string;
  isTv?: boolean;
  compact?: boolean;
}

/**
 * 统一搜索条（手机 APP / 投影仪 TV / Windows EXE 通用）：
 * - 支持「模糊搜索」（多词/去标点/跳字子序列）与「精确搜索」（严格连续子串）一键切换
 * - 投影仪 TV 模式下默认渲染为普通按钮：方向键上下经过时仅高亮光标、绝不自动弹出输入法；
 *   只有光标停在搜索框上并按 OK/确认 后才切换为真实 <input> 呼出输入法，输入完成或失焦自动退出输入态。
 */
export const SearchBar: React.FC<SearchBarProps> = ({
  value,
  onChange,
  mode,
  onModeChange,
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
      <div
        className="inline-flex items-center rounded-xl bg-white/10 border border-white/15 p-0.5 gap-0.5 shrink-0"
        role="group"
        aria-label="搜索模式"
      >
        {(
          [
            { key: 'fuzzy', label: '模糊' },
            { key: 'exact', label: '精确' },
          ] as const
        ).map((item) => {
          const active = mode === item.key;
          return (
            <button
              key={item.key}
              type="button"
              data-tv-focusable="true"
              onClick={() => onModeChange(item.key)}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-extrabold transition-colors cursor-pointer whitespace-nowrap border ${
                active
                  ? isTv
                    ? 'bg-sky-400/40 border-sky-300/85 text-white'
                    : 'bg-white border-white text-[#18222F]'
                  : 'border-transparent text-white/75 hover:bg-white/12'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>
    </div>
  );
};
