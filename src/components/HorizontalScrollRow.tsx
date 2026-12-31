import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { isDesktopCloud } from '../engine/cloud189';

interface HorizontalScrollRowProps {
  children: React.ReactNode;
  isTv?: boolean;
  className?: string;
  innerRef?: React.MutableRefObject<HTMLDivElement | null>;
  dataTvRow?: boolean;
  /** 投影仪上下切换进入该横向行时，默认选中策略（'first' 表示始终从第 1 张卡片开始选中） */
  dataTvEntry?: 'first';
  /** 是否在桌面端支持鼠标滚轮直接横向滚动（默认 true） */
  wheelHorizontal?: boolean;
  /** 锁定鼠标滚轮仅作用于本横向区域（默认 true：有横向滚动条时，即便滑到最左/最右端也绝不穿透触发页面上下滚动） */
  lockWheel?: boolean;
  /** 精简翻页箭头（适合分类标签等较矮的横向栏） */
  compactArrows?: boolean;
}

/**
 * 桌面端友好的横向滚动容器（同时完全兼容手机触摸与投影仪 TV 遥控器）：
 * - 投影仪 TV 模式：保持原样 data-tv-row，完全不干扰遥控器 60fps 平滑居中滚动
 * - Windows / 桌面端：支持鼠标按住左右拖拽、滚轮横向滚动、左右悬浮翻页箭头，以及细横滚动条
 */
export const HorizontalScrollRow: React.FC<HorizontalScrollRowProps> = ({
  children,
  isTv = false,
  className = '',
  innerRef,
  dataTvRow = true,
  dataTvEntry,
  wheelHorizontal = true,
  lockWheel = true,
  compactArrows = false,
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const localRef = useRef<HTMLDivElement | null>(null);
  const desktop = !isTv && (isDesktopCloud() || (typeof window !== 'undefined' && !window.matchMedia?.('(pointer: coarse)')?.matches));

  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);
  const [hasOverflow, setHasOverflow] = useState(false);
  const [dragging, setDragging] = useState(false);

  const dragRef = useRef({
    down: false,
    moved: false,
    startX: 0,
    startScrollLeft: 0,
  });

  const setMergedRef = useCallback(
    (el: HTMLDivElement | null) => {
      localRef.current = el;
      if (innerRef) innerRef.current = el;
    },
    [innerRef]
  );

  const updateEdges = useCallback(() => {
    const el = localRef.current;
    if (!el || !desktop) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    setHasOverflow(maxScroll > 8);
    setCanLeft(el.scrollLeft > 8);
    setCanRight(maxScroll - el.scrollLeft > 8);
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    updateEdges();
    const el = localRef.current;
    if (!el) return;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateEdges) : null;
    ro?.observe(el);
    const t = window.setTimeout(updateEdges, 250);
    window.addEventListener('resize', updateEdges);
    return () => {
      ro?.disconnect();
      window.clearTimeout(t);
      window.removeEventListener('resize', updateEdges);
    };
  }, [children, desktop, updateEdges]);

  const scrollByPage = (dir: -1 | 1) => {
    const el = localRef.current;
    if (!el) return;
    const step = Math.max(280, Math.round(el.clientWidth * 0.78));
    el.scrollBy({ left: dir * step, behavior: 'smooth' });
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!desktop || e.button !== 0) return;
    const el = localRef.current;
    if (!el) return;
    dragRef.current = {
      down: true,
      moved: false,
      startX: e.clientX,
      startScrollLeft: el.scrollLeft,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!desktop || !dragRef.current.down) return;
    const el = localRef.current;
    if (!el) return;
    const dx = e.clientX - dragRef.current.startX;
    if (!dragRef.current.moved && Math.abs(dx) > 6) {
      dragRef.current.moved = true;
      setDragging(true);
    }
    if (dragRef.current.moved) {
      e.preventDefault();
      el.scrollLeft = dragRef.current.startScrollLeft - dx;
      updateEdges();
    }
  };

  const endDrag = () => {
    if (!dragRef.current.down) return;
    dragRef.current.down = false;
    if (dragRef.current.moved) {
      setDragging(false);
      // 稍后复位 moved，确保紧随其后的 click 事件被捕获拦截，避免拖完误触发点击
      window.setTimeout(() => {
        dragRef.current.moved = false;
      }, 60);
    }
  };

  const handleClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (dragRef.current.moved) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  // 使用原生非 passive wheel 监听（React 合成 onWheel 默认为 passive，调用 preventDefault 无法阻止外层页面上下滚动）
  useEffect(() => {
    if (isTv || !wheelHorizontal) return;
    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    const onNativeWheel = (e: WheelEvent) => {
      const el = localRef.current;
      if (!el) return;

      const rawDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      const pixelDelta =
        e.deltaMode === 1
          ? rawDelta * 32
          : e.deltaMode === 2
            ? rawDelta * Math.max(240, el.clientWidth * 0.85)
            : rawDelta;

      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);

      // 没有出现横向滚动条（内容未超出宽度）时，彻底放行滚轮让外层页面正常上下滚动
      if (maxScroll <= 8) return;

      if (lockWheel) {
        // 锁定模式：存在横向滚动条时，鼠标停留在本区域内滚轮仅控制左右滑动，
        // 即使滑到最左端或最右端也绝不穿透触发整个页面上下滚动
        e.preventDefault();
        e.stopPropagation();
        if (pixelDelta !== 0) {
          const next = Math.max(0, Math.min(maxScroll, el.scrollLeft + pixelDelta * 1.15));
          if (next !== el.scrollLeft) {
            el.scrollLeft = next;
            updateEdges();
          }
        }
        return;
      }

      if (pixelDelta === 0) return;
      const atStart = el.scrollLeft <= 1 && pixelDelta < 0;
      const atEnd = el.scrollLeft >= maxScroll - 1 && pixelDelta > 0;
      // 非锁定模式下，滚到头时放行页面正常上下滚，否则仅横向滚动并阻止页面上下滚动
      if (!atStart && !atEnd) {
        e.preventDefault();
        e.stopPropagation();
        el.scrollLeft = Math.max(0, Math.min(maxScroll, el.scrollLeft + pixelDelta * 1.15));
        updateEdges();
      }
    };

    wrapper.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => {
      wrapper.removeEventListener('wheel', onNativeWheel);
    };
  }, [isTv, wheelHorizontal, lockWheel, updateEdges]);

  if (isTv) {
    return (
      <div
        ref={setMergedRef}
        data-tv-row={dataTvRow ? 'true' : undefined}
        data-tv-entry={dataTvEntry}
        className={className}
      >
        {children}
      </div>
    );
  }

  return (
    <div ref={wrapperRef} className="relative group/hrow">
      <div
        ref={setMergedRef}
        data-hscroll="true"
        data-tv-row={dataTvRow ? 'true' : undefined}
        data-tv-entry={dataTvEntry}
        onScroll={updateEdges}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={endDrag}
        onMouseLeave={endDrag}
        onClickCapture={handleClickCapture}
        onDragStart={(e) => e.preventDefault()}
        className={`${className} ${desktop && hasOverflow ? 'desktop-hscroll select-none' : ''} ${
          lockWheel && hasOverflow ? 'overscroll-x-contain' : ''
        } ${dragging ? 'cursor-grabbing' : desktop && hasOverflow ? 'cursor-grab' : ''}`}
      >
        {children}
      </div>

      {desktop && canLeft && (
        <button
          type="button"
          onClick={() => scrollByPage(-1)}
          aria-label="向左翻页"
          className={`absolute left-1 top-1/2 -translate-y-1/2 z-20 flex items-center justify-center rounded-full border border-white/25 text-white shadow-lg backdrop-blur-md transition-opacity opacity-85 hover:opacity-100 hover:scale-105 cursor-pointer ${
            compactArrows ? 'h-8 w-8' : 'h-10 w-10 left-1.5'
          }`}
          style={{ backgroundColor: 'rgba(16, 26, 38, 0.82)' }}
        >
          <ChevronLeft className={compactArrows ? 'h-4 w-4' : 'h-5 w-5'} />
        </button>
      )}
      {desktop && canRight && (
        <button
          type="button"
          onClick={() => scrollByPage(1)}
          aria-label="向右翻页"
          className={`absolute right-1 top-1/2 -translate-y-1/2 z-20 flex items-center justify-center rounded-full border border-white/25 text-white shadow-lg backdrop-blur-md transition-opacity opacity-85 hover:opacity-100 hover:scale-105 cursor-pointer ${
            compactArrows ? 'h-8 w-8' : 'h-10 w-10 right-1.5'
          }`}
          style={{ backgroundColor: 'rgba(16, 26, 38, 0.82)' }}
        >
          <ChevronRight className={compactArrows ? 'h-4 w-4' : 'h-5 w-5'} />
        </button>
      )}
    </div>
  );
};
