/**
 * 安卓投影仪 / TV 遥控器方向键空间焦点导航（60fps 丝滑优化版）：
 * - 横向行 [data-tv-row="true"] 左右切换：
 *   1. O(1) 兄弟节点直取，不扫全页 DOM、不调用 getBoundingClientRect/getComputedStyle，零强制回流
 *   2. 长按（repeat）85ms 稳态节流（约 12 格/秒），防止遥控器连发洪泛造成卡顿连跳
 *   3. 连续 60fps requestAnimationFrame 缓动滑行 scrollLeft（长按匀速顺滑移动，松手柔和刹停）
 *   4. 长按期间自动挂 html.tv-fast-repeat 关闭重型过渡动画，零橡皮筋拖尾
 */

type Direction = 'up' | 'down' | 'left' | 'right';

const FOCUSABLE_SELECTOR =
  '[data-tv-focusable="true"], button:not([disabled]):not([tabindex="-1"]), a[href], input:not([disabled]), [tabindex="0"]';

const REPEAT_INTERVAL_MS = 85;

let lastFocusedEl: HTMLElement | null = null;
let lastRepeatAt = 0;
let fastRepeatClearTimer: number | null = null;

interface RowScrollAnim {
  target: number;
  rafId: number;
}
const rowAnims = new WeakMap<HTMLElement, RowScrollAnim>();

function isDirectlyFocusable(el: Element | null): el is HTMLElement {
  if (!el || el.nodeType !== 1) return false;
  const h = el as HTMLElement;
  if (h.hasAttribute('disabled') || h.getAttribute('aria-disabled') === 'true') return false;
  if (h.getAttribute('data-tv-focusable') === 'true') return true;
  const tag = h.tagName;
  if (tag === 'BUTTON' && h.getAttribute('tabindex') !== '-1') return true;
  if (tag === 'A' && h.hasAttribute('href')) return true;
  if (tag === 'INPUT') return true;
  return h.getAttribute('tabindex') === '0';
}

function isVisibleFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return false;
  if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
  const r = el.getBoundingClientRect();
  return r.width > 4 && r.height > 4;
}

function getScope(): ParentNode {
  const modals = document.querySelectorAll<HTMLElement>('[data-tv-modal="true"]');
  return modals.length > 0 ? modals[modals.length - 1] : document;
}

function getAllFocusables(): HTMLElement[] {
  const scope = getScope();
  return Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisibleFocusable);
}

function getRowFocusables(row: HTMLElement): HTMLElement[] {
  return Array.from(row.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisibleFocusable);
}

function syncFocusedClass(target: HTMLElement | null): void {
  const prevs = document.getElementsByClassName('tv-focused');
  for (let i = prevs.length - 1; i >= 0; i--) {
    if (prevs[i] !== target) prevs[i].classList.remove('tv-focused');
  }
  if (target) {
    target.classList.add('tv-focused');
  }
  lastFocusedEl = target;
}

function setFastRepeatMode(active: boolean): void {
  if (fastRepeatClearTimer !== null) {
    window.clearTimeout(fastRepeatClearTimer);
    fastRepeatClearTimer = null;
  }
  if (active) {
    document.documentElement.classList.add('tv-fast-repeat');
    fastRepeatClearTimer = window.setTimeout(() => {
      document.documentElement.classList.remove('tv-fast-repeat');
      fastRepeatClearTimer = null;
    }, 180);
  } else {
    document.documentElement.classList.remove('tv-fast-repeat');
  }
}

/**
 * 连续 60fps rAF 缓动滚动横向列表：
 * - 单按时平滑滑向居中
 * - 长按连续切集时不断更新 target，rAF 帧循环无缝匀速跟进，不会像浏览器 smooth 那样每步归零卡顿
 */
function animateRowScrollToCenter(row: HTMLElement, el: HTMLElement): void {
  const maxScroll = Math.max(0, row.scrollWidth - row.clientWidth);
  if (maxScroll <= 0) return;

  const targetLeft = el.offsetLeft + el.offsetWidth / 2 - row.clientWidth / 2;
  const clamped = Math.max(0, Math.min(maxScroll, targetLeft));

  const existing = rowAnims.get(row);
  if (existing) {
    existing.target = clamped;
    return;
  }

  const state: RowScrollAnim = { target: clamped, rafId: 0 };
  const step = () => {
    const cur = row.scrollLeft;
    const diff = state.target - cur;
    if (Math.abs(diff) <= 0.8) {
      row.scrollLeft = state.target;
      rowAnims.delete(row);
      return;
    }
    row.scrollLeft = cur + diff * 0.42;
    state.rafId = window.requestAnimationFrame(step);
  };
  rowAnims.set(row, state);
  state.rafId = window.requestAnimationFrame(step);
}

interface VerticalScrollAnim {
  rafId: number;
  startY: number;
  targetY: number;
  startTime: number;
  duration: number;
}
let pageVerticalAnim: VerticalScrollAnim | null = null;
const containerVerticalAnims = new WeakMap<HTMLElement, VerticalScrollAnim>();

function getPageScrollTop(): number {
  return Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0, document.body.scrollTop || 0);
}

function setPageScrollTop(y: number): void {
  window.scrollTo(0, y);
}

function getPageMaxScrollTop(): number {
  const docH = Math.max(document.documentElement.scrollHeight || 0, document.body.scrollHeight || 0);
  const vh = window.innerHeight || 720;
  return Math.max(0, docH - vh);
}

/**
 * 60fps ease-out cubic 垂直推镜缓动滚动（全版本安卓投影仪 WebView 通用，彻底告别瞬跳硬切）
 */
function animateVerticalScroll(container: HTMLElement | null, targetY: number, durationMs: number): void {
  if (container) {
    const maxY = Math.max(0, container.scrollHeight - container.clientHeight);
    const clampedTarget = Math.max(0, Math.min(maxY, targetY));
    const prev = containerVerticalAnims.get(container);
    if (prev) window.cancelAnimationFrame(prev.rafId);
    const startY = container.scrollTop;
    if (Math.abs(clampedTarget - startY) < 2) {
      container.scrollTop = clampedTarget;
      containerVerticalAnims.delete(container);
      return;
    }
    const anim: VerticalScrollAnim = {
      rafId: 0,
      startY,
      targetY: clampedTarget,
      startTime: performance.now(),
      duration: Math.max(140, durationMs),
    };
    const tick = (now: number) => {
      const t = Math.min(1, (now - anim.startTime) / anim.duration);
      const eased = 1 - Math.pow(1 - t, 3);
      container.scrollTop = anim.startY + (anim.targetY - anim.startY) * eased;
      if (t < 1) {
        anim.rafId = window.requestAnimationFrame(tick);
      } else {
        container.scrollTop = anim.targetY;
        containerVerticalAnims.delete(container);
      }
    };
    containerVerticalAnims.set(container, anim);
    anim.rafId = window.requestAnimationFrame(tick);
    return;
  }

  const maxY = getPageMaxScrollTop();
  const clampedTarget = Math.max(0, Math.min(maxY, targetY));
  if (pageVerticalAnim) {
    // 若已在滑向几乎相同目标，不打断重置，避免抖动
    if (Math.abs(pageVerticalAnim.targetY - clampedTarget) < 6) return;
    window.cancelAnimationFrame(pageVerticalAnim.rafId);
    pageVerticalAnim = null;
  }
  const startY = getPageScrollTop();
  if (Math.abs(clampedTarget - startY) < 42) {
    setPageScrollTop(clampedTarget);
    return;
  }
  const anim: VerticalScrollAnim = {
    rafId: 0,
    startY,
    targetY: clampedTarget,
    startTime: performance.now(),
    duration: Math.max(90, durationMs),
  };
  const tick = (now: number) => {
    const t = Math.min(1, (now - anim.startTime) / anim.duration);
    const eased = 1 - Math.pow(1 - t, 3);
    setPageScrollTop(anim.startY + (anim.targetY - anim.startY) * eased);
    if (t < 1) {
      anim.rafId = window.requestAnimationFrame(tick);
    } else {
      setPageScrollTop(anim.targetY);
      pageVerticalAnim = null;
    }
  };
  pageVerticalAnim = anim;
  anim.rafId = window.requestAnimationFrame(tick);
}

function findVerticalScrollContainer(el: HTMLElement): HTMLElement | null {
  let cur: HTMLElement | null = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const style = getComputedStyle(cur);
    const oy = style.overflowY;
    if ((oy === 'auto' || oy === 'scroll') && cur.scrollHeight > cur.clientHeight + 2) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function scrollVerticallyIntoView(el: HTMLElement, isRepeat: boolean): void {
  const rect = el.getBoundingClientRect();
  const vh = window.innerHeight || 720;
  const container = findVerticalScrollContainer(el);
  const duration = isRepeat ? 90 : 155;

  if (container) {
    const cr = container.getBoundingClientRect();
    const pad = 28;
    if (rect.top >= cr.top + pad && rect.bottom <= cr.bottom - pad) {
      return;
    }
    const absTopInContainer = container.scrollTop + (rect.top - cr.top);
    const target =
      rect.top < cr.top + pad
        ? absTopInContainer - pad
        : absTopInContainer + rect.height - (container.clientHeight - pad);
    animateVerticalScroll(container, target, duration);
    return;
  }

  const pageTop = getPageScrollTop();
  const absTop = rect.top + pageTop;
  const absBottom = rect.bottom + pageTop;
  const pad = 24;

  // 核心防抖：目标元素已经完整处于当前屏幕可视区域内，绝不触发任何垂直滚动！
  if (rect.top >= pad && rect.bottom <= vh - pad) {
    if (pageVerticalAnim) {
      window.cancelAnimationFrame(pageVerticalAnim.rafId);
      pageVerticalAnim = null;
    }
    return;
  }

  // 目标位于首屏范围内：一次性平滑回到 y=0
  if (absBottom <= vh - 8) {
    animateVerticalScroll(null, 0, duration);
    return;
  }

  // 向下移到屏外元素：按最小自然滚动距离露出该元素及下方余量，避免每次微移都把整屏猛推到底
  if (rect.bottom > vh - pad) {
    const minimalReveal = Math.max(0, absBottom - vh + 140);
    const maxTopReveal = Math.max(0, absTop - 44);
    const targetY = Math.min(maxTopReveal, minimalReveal);
    animateVerticalScroll(null, targetY, duration);
    return;
  }

  // 向上移到当前视口上方的元素
  if (rect.top < pad) {
    const targetY = absTop < vh * 0.45 ? 0 : Math.max(0, absTop - 110);
    animateVerticalScroll(null, targetY, duration);
  }
}

function focusElement(
  el: HTMLElement,
  isRepeat: boolean,
  insideRow?: HTMLElement | null,
  skipVerticalScroll = false
): void {
  // 关键保护：老旧安卓 WebView 可能在 focus() 同帧或下一微任务强行硬跳，
  // 先记录滚动位，focus 后同帧立刻锁回原位，再交给 rAF 平滑推镜。
  const prevPageY = getPageScrollTop();
  const prevRowX = insideRow ? insideRow.scrollLeft : 0;

  el.focus({ preventScroll: true });

  if (getPageScrollTop() !== prevPageY) {
    setPageScrollTop(prevPageY);
  }
  if (insideRow && insideRow.scrollLeft !== prevRowX) {
    insideRow.scrollLeft = prevRowX;
  }

  syncFocusedClass(el);
  if (insideRow) {
    animateRowScrollToCenter(insideRow, el);
  }
  if (!skipVerticalScroll) {
    scrollVerticallyIntoView(el, isRepeat);
  } else if (getPageScrollTop() !== prevPageY) {
    setPageScrollTop(prevPageY);
  }
}

function findAdjacentInRowFast(row: HTMLElement, active: HTMLElement, dir: 'left' | 'right'): HTMLElement | null {
  // O(1) 快速路径：active 是 row 的直接子元素（如剧集卡片、季标签、顶栏按钮）
  if (active.parentElement === row) {
    let cur: Element | null = dir === 'right' ? active.nextElementSibling : active.previousElementSibling;
    while (cur) {
      if (isDirectlyFocusable(cur)) return cur;
      // 兼容被包裹在容器 div 内的焦点按钮（如顶栏带进度条/提示气泡的「缓存所有封面」按钮）
      const nested = cur.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      if (nested && isVisibleFocusable(nested)) return nested;
      cur = dir === 'right' ? cur.nextElementSibling : cur.previousElementSibling;
    }
    return null;
  }
  // 兜底路径：嵌套子元素
  const items = getRowFocusables(row);
  const idx = items.indexOf(active);
  if (idx === -1) return null;
  return dir === 'right' ? items[idx + 1] ?? null : items[idx - 1] ?? null;
}

function isElementVisibleInRow(row: HTMLElement, el: HTMLElement): boolean {
  const rr = row.getBoundingClientRect();
  const er = el.getBoundingClientRect();
  return er.right > rr.left + 20 && er.left < rr.right - 20;
}

function pickEntryElementForRow(row: HTMLElement, refX: number): HTMLElement | null {
  const items = getRowFocusables(row);
  if (!items.length) return null;
  // 首页「继续观看」「最近上新」「神回精选」等横向栏：上下切入时固定从第 1 张开始选中
  if (row.getAttribute('data-tv-entry') === 'first') {
    return items[0];
  }
  const visible = items.filter((el) => isElementVisibleInRow(row, el));
  const preferred = visible.find((el) => el.getAttribute('data-tv-preferred') === 'true');
  if (preferred) return preferred;
  const pool = visible.length > 0 ? visible : items;
  let best = pool[0];
  let bestDist = Infinity;
  for (const el of pool) {
    const r = el.getBoundingClientRect();
    const dist = Math.abs(r.left + r.width / 2 - refX);
    if (dist < bestDist) {
      bestDist = dist;
      best = el;
    }
  }
  return best;
}

function moveFocus(dir: Direction, isRepeat: boolean): boolean {
  const active = document.activeElement as HTMLElement | null;

  // 若焦点在文本输入框里且按左右键，保留光标移动能力
  if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') && (dir === 'left' || dir === 'right')) {
    return false;
  }

  // 1. O(1) 零回流高速通道：当前焦点在横向行 [data-tv-row="true"] 内且按左右键
  if (active && (dir === 'left' || dir === 'right')) {
    const currentRow = active.closest<HTMLElement>('[data-tv-row="true"]');
    if (currentRow) {
      const nextEl = findAdjacentInRowFast(currentRow, active, dir);
      if (nextEl) {
        // 横向行内平移：跳过垂直滚动检测，零额外回流，rAF 60fps 连续缓动居中
        focusElement(nextEl, isRepeat, currentRow, true);
        return true;
      }
      // 到达最左或最右端：长按时稳稳停住；最左端单按时若存在桌面侧栏可切回侧栏
      if (dir === 'left' && !isRepeat) {
        const sidebar = document.querySelector<HTMLElement>('[data-tv-sidebar="true"]');
        if (sidebar && sidebar.offsetParent !== null) {
          const sideItems = getRowFocusables(sidebar);
          if (sideItems.length > 0) {
            focusElement(sideItems[0], false, null, false);
            return true;
          }
        }
      }
      return true;
    }
  }

  // 2. 通用二维空间导航（上下跨行采用「最近行优先」算法，绝不跨过紧邻的季分类行直接跳去顶部重新扫描）
  const list = getAllFocusables();
  if (!list.length) return false;

  if (!active || !list.includes(active)) {
    focusElement(list[0], isRepeat, list[0].closest<HTMLElement>('[data-tv-row="true"]'), false);
    return true;
  }

  const currentRow = active.closest<HTMLElement>('[data-tv-row="true"]');
  const from = active.getBoundingClientRect();
  const fx = from.left + from.width / 2;
  const fy = from.top + from.height / 2;
  const inSidebar = Boolean(active.closest('[data-tv-sidebar="true"]'));

  interface Candidate {
    el: HTMLElement;
    primary: number;
    secondary: number;
    sameZone: boolean;
  }
  const candidates: Candidate[] = [];

  for (const el of list) {
    if (el === active) continue;
    if (currentRow && (dir === 'up' || dir === 'down') && currentRow.contains(el)) {
      continue;
    }
    const elRow = el.closest<HTMLElement>('[data-tv-row="true"]');
    if (elRow && elRow !== currentRow && !isElementVisibleInRow(elRow, el)) {
      const hasAnyVisible = getRowFocusables(elRow).some((item) => isElementVisibleInRow(elRow, item));
      if (hasAnyVisible) continue;
    }

    const to = el.getBoundingClientRect();
    const tx = to.left + to.width / 2;
    const ty = to.top + to.height / 2;
    const dx = tx - fx;
    const dy = ty - fy;

    let primary = 0;
    let secondary = 0;
    if (dir === 'right') {
      if (dx <= 6) continue;
      primary = dx;
      secondary = Math.abs(dy);
    } else if (dir === 'left') {
      if (dx >= -6) continue;
      primary = -dx;
      secondary = Math.abs(dy);
    } else if (dir === 'down') {
      if (dy <= 10) continue;
      primary = dy;
      secondary = Math.abs(dx);
    } else {
      if (dy >= -10) continue;
      primary = -dy;
      secondary = Math.abs(dx);
    }

    const candInSidebar = Boolean(el.closest('[data-tv-sidebar="true"]'));
    candidates.push({
      el,
      primary,
      secondary,
      sameZone: candInSidebar === inSidebar,
    });
  }

  if (!candidates.length) return false;

  let best: HTMLElement | null = null;
  if (dir === 'up' || dir === 'down') {
    // 优先保持在同区域（主内容区 / 侧边栏），按垂直最近的一行（48px 容差内）挑选水平最靠近当前光标的一项
    const sameZoneCands = candidates.filter((c) => c.sameZone);
    const pool = sameZoneCands.length > 0 ? sameZoneCands : candidates;
    let minPrimary = Infinity;
    for (const c of pool) {
      if (c.primary < minPrimary) minPrimary = c.primary;
    }
    const band = pool.filter((c) => c.primary <= minPrimary + 48);
    let bestBand = band[0];
    for (const c of band) {
      if (c.secondary < bestBand.secondary - 2 || (Math.abs(c.secondary - bestBand.secondary) <= 2 && c.primary < bestBand.primary)) {
        bestBand = c;
      }
    }
    best = bestBand.el;
  } else {
    let bestScore = Infinity;
    for (const c of candidates) {
      const score = c.primary + c.secondary * 2.4;
      if (score < bestScore) {
        bestScore = score;
        best = c.el;
      }
    }
  }

  if (best) {
    const targetRow = best.closest<HTMLElement>('[data-tv-row="true"]');
    if (targetRow && targetRow !== currentRow && (dir === 'up' || dir === 'down')) {
      const picked = pickEntryElementForRow(targetRow, fx) || best;
      focusElement(picked, isRepeat, targetRow, false);
    } else {
      focusElement(best, isRepeat, targetRow, false);
    }
    return true;
  }
  return false;
}

/**
 * 将焦点切到指定顶部按钮并柔和推镜滚回页面最顶端（同帧锁死 WebView 聚焦抢滚，消除瞬跳）
 */
export function focusAndSmoothScrollToTop(el: HTMLElement | null, durationMs = 340): void {
  if (!el) return;
  const prevPageY = getPageScrollTop();
  el.focus({ preventScroll: true });
  if (getPageScrollTop() !== prevPageY) {
    setPageScrollTop(prevPageY);
  }
  syncFocusedClass(el);
  if (prevPageY > 1) {
    animateVerticalScroll(null, 0, durationMs);
  }
}

export function installTvKeyNavigator(onBack: () => boolean): () => void {
  const onFocusIn = (e: FocusEvent) => {
    const el = e.target as HTMLElement | null;
    if (el && el.nodeType === 1) syncFocusedClass(el);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // 播放器界面：无弹窗/选集抽屉时自己接管方向键；有弹窗/选集抽屉时允许方向键在弹窗内正常移动光标
    if (document.body.dataset.playerActive === 'true') {
      const hasModal = document.querySelectorAll('[data-tv-modal="true"]').length > 0;
      if (!hasModal) {
        if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'GoBack') {
          if (onBack()) e.preventDefault();
        }
        return;
      }
    }

    let dir: Direction | null = null;
    if (e.key === 'ArrowUp') dir = 'up';
    else if (e.key === 'ArrowDown') dir = 'down';
    else if (e.key === 'ArrowLeft') dir = 'left';
    else if (e.key === 'ArrowRight') dir = 'right';

    if (dir) {
      e.preventDefault();
      document.documentElement.classList.add('tv-nav-active');
      const isRepeat = Boolean(e.repeat);
      if (isRepeat) {
        const now = performance.now();
        if (now - lastRepeatAt < REPEAT_INTERVAL_MS) {
          return;
        }
        lastRepeatAt = now;
        setFastRepeatMode(true);
      } else {
        lastRepeatAt = performance.now();
        setFastRepeatMode(false);
      }
      moveFocus(dir, isRepeat);
      return;
    }

    const activeTag = document.activeElement?.tagName;
    if (e.key === 'Escape' || e.key === 'GoBack' || (e.key === 'Backspace' && activeTag !== 'INPUT' && activeTag !== 'TEXTAREA')) {
      if (onBack()) {
        e.preventDefault();
      }
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (
      e.key === 'ArrowUp' ||
      e.key === 'ArrowDown' ||
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowRight'
    ) {
      setFastRepeatMode(false);
    }
  };

  window.addEventListener('focusin', onFocusIn, true);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  return () => {
    window.removeEventListener('focusin', onFocusIn, true);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    setFastRepeatMode(false);
  };
}
