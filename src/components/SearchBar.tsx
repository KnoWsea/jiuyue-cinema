import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';

interface SearchBarProps {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  isTv?: boolean;
  compact?: boolean;
  rightSlot?: React.ReactNode;
}

function isTvMenuKeyEvent(e: KeyboardEvent | React.KeyboardEvent): boolean {
  const key = e.key;
  const code = (e as KeyboardEvent).keyCode || 0;
  return (
    key === 'ContextMenu' ||
    key === 'Menu' ||
    code === 82 || // Android KEYCODE_MENU
    code === 93 // ContextMenu keyCode
  );
}

/**
 * 统一智能搜索条（手机 APP / 投影仪 TV / Windows EXE 通用）：
 * - 单一搜索框默认同时支持精确匹配（优先置顶）与模糊匹配（多词/去标点/跳字），双引号包裹可强制精确
 * - 投影仪悬停聚焦态与点击确认输入态严格共用同一尺寸/样式（tv-search-field，无缩放跳动）
 * - 外层带 data-tv-row="true"，投影仪退出输入法后按方向右键可直接稳稳移到右侧「清空」按钮
 * - 投影仪遥控器按「菜单键」执行逐字删除（退格，长按可连续删除）；点右侧「清空」按钮一键全部清空
 */
export const SearchBar: React.FC<SearchBarProps> = ({
  value,
  onChange,
  placeholder,
  isTv = false,
  compact = false,
  rightSlot,
}) => {
  const [tvEditing, setTvEditing] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const clearBtnRef = useRef<HTMLButtonElement | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  const clearSearch = useCallback(
    (refocusTrigger: boolean) => {
      onChange('');
      if (isTv) {
        setTvEditing(false);
        if (refocusTrigger) {
          window.setTimeout(() => {
            triggerBtnRef.current?.focus({ preventScroll: true });
          }, 30);
        }
      }
    },
    [isTv, onChange]
  );

  /**
   * 遥控器「菜单键」逐字删除（Backspace 行为）：
   * - 输入态内：删除光标前 1 个字符（若有选区则删选区），并保持光标位置
   * - 非输入态：删除末尾 1 个字符；删空时若光标原在清空按钮上，自动回到搜索框
   */
  const deleteOneChar = useCallback(() => {
    const cur = valueRef.current;
    if (!cur) return;

    const inputEl = inputRef.current;
    if (tvEditing && inputEl && document.activeElement === inputEl) {
      const start = inputEl.selectionStart ?? cur.length;
      const end = inputEl.selectionEnd ?? cur.length;
      let next = cur;
      let nextCaret = start;
      if (start !== end) {
        next = cur.slice(0, start) + cur.slice(end);
        nextCaret = start;
      } else if (start > 0) {
        const leftChars = Array.from(cur.slice(0, start));
        leftChars.pop();
        const newLeft = leftChars.join('');
        next = newLeft + cur.slice(start);
        nextCaret = newLeft.length;
      } else {
        return;
      }
      onChange(next);
      window.setTimeout(() => {
        try {
          inputRef.current?.setSelectionRange(nextCaret, nextCaret);
        } catch {
          // ignore
        }
      }, 0);
      return;
    }

    const chars = Array.from(cur);
    chars.pop();
    const next = chars.join('');
    const wasOnClearBtn = document.activeElement === clearBtnRef.current;
    onChange(next);
    if (!next && isTv && wasOnClearBtn) {
      window.setTimeout(() => {
        triggerBtnRef.current?.focus({ preventScroll: true });
      }, 30);
    }
  }, [isTv, onChange, tvEditing]);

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

  // 投影仪遥控器「菜单键」逐字删除（同时兼容原生 MainActivity 透传事件与 WebView keydown，长按可连续删字）
  useEffect(() => {
    if (!isTv || !value) return;

    const handleNativeMenu = () => {
      deleteOneChar();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isTvMenuKeyEvent(e)) return;
      e.preventDefault();
      e.stopPropagation();
      deleteOneChar();
    };

    window.addEventListener('jyc-tv-menu-key', handleNativeMenu);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('jyc-tv-menu-key', handleNativeMenu);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [deleteOneChar, isTv, value]);

  const finishTvEditing = (refocusTrigger: boolean) => {
    setTvEditing(false);
    if (refocusTrigger) {
      window.setTimeout(() => {
        triggerBtnRef.current?.focus({ preventScroll: true });
      }, 30);
    }
  };

  // 悬停聚焦按钮与点击确认后的输入框严格共用同一套盒模型与高度，切换零尺寸跳动
  const sharedFieldClass =
    'tv-search-field flex-1 min-w-0 h-8 leading-8 text-left bg-transparent text-xs md:text-sm font-bold rounded-lg px-2 py-0 border border-transparent box-border outline-none';

  return (
    <div
      data-tv-row="true"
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
              return;
            }
            if (
              value &&
              (isTvMenuKeyEvent(e) ||
                e.key === 'Delete' ||
                e.key === 'Clear' ||
                e.key === 'Backspace' ||
                e.keyCode === 46 ||
                e.keyCode === 67 ||
                e.keyCode === 8)
            ) {
              e.preventDefault();
              e.stopPropagation();
              deleteOneChar();
            }
          }}
          className={`${sharedFieldClass} truncate cursor-pointer`}
          aria-label={placeholder}
        >
          {value ? (
            <span className="tv-search-value text-white">{value}</span>
          ) : (
            <span className="tv-search-placeholder text-white/55">{placeholder}（按确认键输入）</span>
          )}
        </button>
      ) : (
        <input
          ref={inputRef}
          type="text"
          value={value}
          data-tv-focusable="true"
          onChange={(e) => onChange(e.target.value)}
          onBlur={(e) => {
            if (isTv) {
              const nextFocused = e.relatedTarget as HTMLElement | null;
              setTvEditing(false);
              if (!nextFocused) {
                window.setTimeout(() => {
                  const active = document.activeElement;
                  if (!active || active === document.body || active === document.documentElement) {
                    triggerBtnRef.current?.focus({ preventScroll: true });
                  }
                }, 30);
              }
            }
          }}
          onKeyDown={(e) => {
            if (isTv && value && isTvMenuKeyEvent(e)) {
              e.preventDefault();
              e.stopPropagation();
              deleteOneChar();
              return;
            }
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
          className={`${sharedFieldClass} text-white placeholder:text-white/50`}
        />
      )}

      {value && (
        <button
          ref={clearBtnRef}
          type="button"
          data-tv-focusable="true"
          onClick={() => clearSearch(true)}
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
              e.stopPropagation();
              clearSearch(true);
            }
          }}
          className={`flex items-center justify-center rounded-full bg-white/15 hover:bg-white/25 text-white/90 cursor-pointer shrink-0 ${
            isTv ? 'gap-1 px-2.5 h-8 text-[11px] font-extrabold' : 'h-7 w-7'
          }`}
          aria-label="清空搜索"
          title={isTv ? '清空全部（按遥控器菜单键可逐字删除）' : '清空搜索'}
        >
          <X className="h-3.5 w-3.5" />
          {isTv && <span>清空</span>}
        </button>
      )}

      {rightSlot}
    </div>
  );
};
