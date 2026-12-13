/**
 * 安卓投影仪 / TV 遥控器方向键空间焦点导航：
 * - 对带有 [data-tv-row="true"] 的横向列表（季标签 / 剧集排 / 继续观看）：
 *   1. 按左右键严格按 DOM 顺序逐个前进/后退，绝不误跳到上方季标签或来回弹跳
 *   2. 长按（repeat）左右键时同步计算 scrollLeft，消除 smooth 动画坐标滞后导致的回弹
 *   3. 按上下键离开当前横向行，跳入目标横向行时优先落到当前可视区内的上次观看/选中项
 */

type Direction = 'up' | 'down' | 'left' | 'right';

const FOCUSABLE_SELECTOR =
  '[data-tv-focusable="true"], button:not([disabled]):not([tabindex="-1"]), a[href], input:not([disabled]), [tabindex="0"]';

function isVisibleFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return false;
  if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
  const r = el.getBoundingClientRect();
  return r.width > 4 && r.height > 4;
}

function getScope(): ParentNode {
  const modals = Array.from(document.querySelectorAll<HTMLElement>('[data-tv-modal="true"]'));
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
  const prevs = document.querySelectorAll('.tv-focused');
  for (let i = 0; i < prevs.length; i++) {
    if (prevs[i] !== target) prevs[i].classList.remove('tv-focused');
  }
  if (target) target.classList.add('tv-focused');
}

function scrollRowToCenter(row: HTMLElement, el: HTMLElement, instant: boolean): void {
  const maxScroll = Math.max(0, row.scrollWidth - row.clientWidth);
  if (maxScroll <= 0) return;
  const targetLeft = el.offsetLeft + el.offsetWidth / 2 - row.clientWidth / 2;
  const clamped = Math.max(0, Math.min(maxScroll, targetLeft));
  if (instant || typeof row.scrollTo !== 'function') {
    row.scrollLeft = clamped;
  } else {
    row.scrollTo({ left: clamped, behavior: 'smooth' });
  }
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

function scrollVerticallyIntoView(el: HTMLElement, instant: boolean): void {
  const rect = el.getBoundingClientRect();
  const vh = window.innerHeight || 720;
  const container = findVerticalScrollContainer(el);

  if (container) {
    const cr = container.getBoundingClientRect();
    const margin = 48;
    if (rect.top < cr.top + margin) {
      const target = Math.max(0, container.scrollTop + (rect.top - cr.top) - margin);
      if (instant || typeof container.scrollTo !== 'function') container.scrollTop = target;
      else container.scrollTo({ top: target, behavior: 'smooth' });
    } else if (rect.bottom > cr.bottom - margin) {
      const target = Math.max(0, container.scrollTop + (rect.bottom - cr.bottom) + margin);
      if (instant || typeof container.scrollTo !== 'function') container.scrollTop = target;
      else container.scrollTo({ top: target, behavior: 'smooth' });
    }
    return;
  }

  const pageTop = Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0, document.body.scrollTop || 0);
  // 如果焦点回到了页面最顶部区域（例如返回按钮/播放按钮），直接平滑滚回顶展示完整头图
  if (pageTop > 0 && rect.top + pageTop < 260) {
    window.scrollTo({ top: 0, behavior: instant ? 'auto' : 'smooth' });
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    return;
  }
  const margin = 90;
  if (rect.top < margin) {
    const targetY = Math.max(0, pageTop + rect.top - margin);
    window.scrollTo({ top: targetY, behavior: instant ? 'auto' : 'smooth' });
  } else if (rect.bottom > vh - margin) {
    const targetY = Math.max(0, pageTop + rect.bottom - (vh - margin));
    window.scrollTo({ top: targetY, behavior: instant ? 'auto' : 'smooth' });
  }
}

function focusElement(el: HTMLElement, isRepeat: boolean, insideRow?: HTMLElement | null): void {
  el.focus({ preventScroll: true });
  syncFocusedClass(el);
  if (insideRow) {
    scrollRowToCenter(insideRow, el, isRepeat);
  }
  scrollVerticallyIntoView(el, isRepeat);
}

function isElementVisibleInRow(row: HTMLElement, el: HTMLElement): boolean {
  const rr = row.getBoundingClientRect();
  const er = el.getBoundingClientRect();
  return er.right > rr.left + 20 && er.left < rr.right - 20;
}

function pickEntryElementForRow(row: HTMLElement, refX: number): HTMLElement | null {
  const items = getRowFocusables(row);
  if (!items.length) return null;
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
  const list = getAllFocusables();
  if (!list.length) return false;

  const active = document.activeElement as HTMLElement | null;
  if (!active || !list.includes(active)) {
    focusElement(list[0], isRepeat, list[0].closest<HTMLElement>('[data-tv-row="true"]'));
    return true;
  }

  // 若焦点在文本输入框里且按左右键，保留光标移动能力
  if ((active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') && (dir === 'left' || dir === 'right')) {
    return false;
  }

  const currentRow = active.closest<HTMLElement>('[data-tv-row="true"]');

  // 1. 横向选集/分类行内：左右键严格按顺序逐格移动，彻底杜绝跳去上方行或来回弹跳
  if (currentRow && (dir === 'left' || dir === 'right')) {
    const rowItems = getRowFocusables(currentRow);
    const idx = rowItems.indexOf(active);
    if (idx !== -1) {
      if (dir === 'right') {
        if (idx + 1 < rowItems.length) {
          focusElement(rowItems[idx + 1], isRepeat, currentRow);
        }
        // 到最右一集时稳稳停住，不乱跳
        return true;
      }
      if (dir === 'left') {
        if (idx > 0) {
          focusElement(rowItems[idx - 1], isRepeat, currentRow);
          return true;
        }
        // 已经是最左第 1 集：长按左键时稳稳停在第 1 集；松开后再按一次左键可回到左侧导航栏
        if (isRepeat) return true;
        const sidebar = document.querySelector<HTMLElement>('[data-tv-sidebar="true"]');
        if (sidebar) {
          const sideItems = getRowFocusables(sidebar);
          if (sideItems.length > 0) {
            const from = active.getBoundingClientRect();
            const fy = from.top + from.height / 2;
            let bestSide = sideItems[0];
            let bestDy = Infinity;
            for (const s of sideItems) {
              const sr = s.getBoundingClientRect();
              const dy = Math.abs(sr.top + sr.height / 2 - fy);
              if (dy < bestDy) {
                bestDy = dy;
                bestSide = s;
              }
            }
            focusElement(bestSide, false, null);
            return true;
          }
        }
        return true;
      }
    }
  }

  // 2. 通用二维空间导航（上下跨行或非横向行内）
  const from = active.getBoundingClientRect();
  const fx = from.left + from.width / 2;
  const fy = from.top + from.height / 2;
  const inSidebar = Boolean(active.closest('[data-tv-sidebar="true"]'));

  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (const el of list) {
    if (el === active) continue;
    // 在横向行内按上/下时，绝不落到同一行的其他卡片上
    if (currentRow && (dir === 'up' || dir === 'down') && currentRow.contains(el)) {
      continue;
    }
    // 候选元素若在横向行内且当前完全在行视口外，仅当该行还有其他可视项时才跳过（避免整行被误跳过）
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
      if (dy <= 6) continue;
      primary = dy;
      secondary = Math.abs(dx);
    } else {
      if (dy >= -6) continue;
      primary = -dy;
      secondary = Math.abs(dx);
    }

    // 左侧边栏按上下优先留在本栏；主内容区按上下尽量不跑偏进左侧边栏
    const candInSidebar = Boolean(el.closest('[data-tv-sidebar="true"]'));
    let penalty = 0;
    if ((dir === 'up' || dir === 'down') && candInSidebar !== inSidebar) {
      penalty = 600;
    }

    const score = primary + secondary * 2.4 + penalty;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  if (best) {
    const targetRow = best.closest<HTMLElement>('[data-tv-row="true"]');
    if (targetRow && targetRow !== currentRow && (dir === 'up' || dir === 'down')) {
      const picked = pickEntryElementForRow(targetRow, fx) || best;
      focusElement(picked, isRepeat, targetRow);
    } else {
      focusElement(best, isRepeat, targetRow);
    }
    return true;
  }
  return false;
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
      document.documentElement.classList.add('tv-nav-active');
      if (moveFocus(dir, Boolean(e.repeat))) {
        e.preventDefault();
      }
      return;
    }

    if (e.key === 'Escape' || e.key === 'GoBack' || (e.key === 'Backspace' && document.activeElement?.tagName !== 'INPUT')) {
      if (onBack()) {
        e.preventDefault();
      }
    }
  };

  window.addEventListener('focusin', onFocusIn, true);
  window.addEventListener('keydown', onKeyDown);
  return () => {
    window.removeEventListener('focusin', onFocusIn, true);
    window.removeEventListener('keydown', onKeyDown);
  };
}
