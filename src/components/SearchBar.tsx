import React from 'react';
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
 * - TV 模式下输入框、清空按钮与模式切换均可遥控器方向键聚焦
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
  return (
    <div
      className={`bistro-card flex items-center gap-2 ${
        compact ? 'px-3 py-2 rounded-2xl' : 'px-3.5 py-2.5'
      }`}
    >
      <Search className="h-4 w-4 text-white/70 shrink-0" />
      <input
        type="text"
        value={value}
        data-tv-focusable="true"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.preventDefault();
            e.stopPropagation();
            onChange('');
          }
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="flex-1 min-w-0 bg-transparent text-xs md:text-sm font-bold text-white placeholder:text-white/50 outline-none rounded-lg px-1.5 py-1"
      />
      {value && (
        <button
          type="button"
          data-tv-focusable="true"
          onClick={() => onChange('')}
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
