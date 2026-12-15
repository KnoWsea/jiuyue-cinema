import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { isDesktopCloud } from '../engine/cloud189';

interface HorizontalScrollRowProps {
  children: React.ReactNode;
  isTv?: boolean;
  className?: string;
  innerRef?: React.MutableRefObject<HTMLDivElement | null>;
  dataTvRow?: boolean;
  /** 是否在桌面端支持鼠标滚轮直接横向滚动（默认 true） */
  wheelHorizontal?: boolean;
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
  wheelHorizontal = true,
  compactArrows = false,
}) => {
  const localRef = useRef<HTMLDivElement | null>(null);
  const desktop = !isTv && (isDesktopCloud() || (typeof window !== 'undefined' && !window.matchMedia?.('(pointer: coarse)')?.matches));

  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);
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

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!desktop || !wheelHorizontal) return;
    const el = localRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    if (maxScroll <= 4) return;
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (delta === 0) return;
    const atStart = el.scrollLeft <= 1 && delta < 0;
    const atEnd = el.scrollLeft >= maxScroll - 1 && delta > 0;
    // 滚到头时放行页面正常上下滚，否则平滑横向滚动
    if (!atStart && !atEnd) {
      e.preventDefault();
      el.scrollLeft += delta * 1.15;
      updateEdges();
    }
  };

  if (isTv) {
    return (
      <div ref={setMergedRef} data-tv-row={dataTvRow ? 'true' : undefined} className={className}>
        {children}
      </div>
    );
  }

  return (
    <div className="relative group/hrow">
      <div
        ref={setMergedRef}
        data-tv-row={dataTvRow ? 'true' : undefined}
        onScroll={updateEdges}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={endDrag}
        onMouseLeave={endDrag}
        onClickCapture={handleClickCapture}
        onWheel={handleWheel}
        onDragStart={(e) => e.preventDefault()}
        className={`${className} ${desktop ? 'desktop-hscroll select-none' : ''} ${
          dragging ? 'cursor-grabbing' : desktop ? 'cursor-grab' : ''
        }`}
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
