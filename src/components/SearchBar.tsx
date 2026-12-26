import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';

interface SearchBarProps {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  isTv?: boolean;
  compact?: boolean;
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
 * - 外层带 data-tv-row="true"，投影仪退出输入法后按方向右键可直接稳稳移到右侧「清空」按钮
 * - 投影仪遥控器支持直接按「菜单键」一键清空搜索内容（无论是否在输入态或光标位置）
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
  const clearBtnRef = useRef<HTMLButtonElement | null>(null);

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

  // 投影仪遥控器「菜单键」快捷一键清空搜索文字（同时兼容原生 MainActivity 透传事件与 WebView keydown）
  useEffect(() => {
    if (!isTv || !value) return;

    const handleNativeMenu = () => {
      const active = document.activeElement;
      const inSearch =
        active === triggerBtnRef.current ||
        active === clearBtnRef.current ||
        active === inputRef.current;
      clearSearch(inSearch);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isTvMenuKeyEvent(e)) return;
      e.preventDefault();
      e.stopPropagation();
      handleNativeMenu();
    };

    window.addEventListener('jyc-tv-menu-key', handleNativeMenu);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('jyc-tv-menu-key', handleNativeMenu);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [clearSearch, isTv, value]);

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
              clearSearch(true);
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
              onChange('');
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
          className="flex-1 min-w-0 bg-transparent text-xs md:text-sm font-bold text-white placeholder:text-white/50 outline-none rounded-lg px-1.5 py-1"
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
            isTv ? 'gap-1 px-2.5 h-7 text-[11px] font-extrabold' : 'h-7 w-7'
          }`}
          aria-label="清空搜索"
          title={isTv ? '清空搜索（也可直接按遥控器菜单键）' : '清空搜索'}
        >
          <X className="h-3.5 w-3.5" />
          {isTv && <span>清空 · 菜单键</span>}
        </button>
      )}
    </div>
  );
};
