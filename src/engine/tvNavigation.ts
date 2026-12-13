/**
 * 安卓投影仪 / TV 遥控器方向键空间焦点导航：
 * 为所有带 [data-tv-focusable="true"]（或普通可见 button/a/input）的元素提供
 * 上/下/左/右空间几何就近寻焦 + 自动居中滚动，配合 CSS :focus-visible 强高亮框。
 */

type Direction = 'up' | 'down' | 'left' | 'right';

function isVisibleFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return false;
  if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
  const r = el.getBoundingClientRect();
  return r.width > 4 && r.height > 4;
}

function getAllFocusables(): HTMLElement[] {
  // 若页面存在打开的弹窗（role="dialog" 且 data-modal="true"），只把焦点限制在顶层弹窗内
  const modals = Array.from(document.querySelectorAll<HTMLElement>('[data-tv-modal="true"]'));
  const scope: ParentNode = modals.length > 0 ? modals[modals.length - 1] : document;
  const nodes = scope.querySelectorAll<HTMLElement>(
    '[data-tv-focusable="true"], button:not([disabled]):not([tabindex="-1"]), a[href], input:not([disabled]), [tabindex="0"]'
  );
  return Array.from(nodes).filter(isVisibleFocusable);
}

function moveFocus(dir: Direction): boolean {
  const list = getAllFocusables();
  if (!list.length) return false;

  const active = document.activeElement as HTMLElement | null;
  if (!active || !list.includes(active)) {
    list[0].focus({ preventScroll: false });
    list[0].scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    return true;
  }

  // 若焦点在文本输入框里且按左右键，保留光标移动能力
  if ((active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') && (dir === 'left' || dir === 'right')) {
    return false;
  }

  const from = active.getBoundingClientRect();
  const fx = from.left + from.width / 2;
  const fy = from.top + from.height / 2;

  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (const el of list) {
    if (el === active) continue;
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

    // 偏向同轴元素（惩罚垂直偏移），让列表和网格移动更符合直觉
    const score = primary + secondary * 2.4;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  if (best) {
    best.focus({ preventScroll: true });
    best.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    return true;
  }
  return false;
}

function syncFocusedClass(target: HTMLElement | null): void {
  const prevs = document.querySelectorAll('.tv-focused');
  for (let i = 0; i < prevs.length; i++) {
    if (prevs[i] !== target) prevs[i].classList.remove('tv-focused');
  }
  if (target) target.classList.add('tv-focused');
}

export function installTvKeyNavigator(onBack: () => boolean): () => void {
  const onFocusIn = (e: FocusEvent) => {
    const el = e.target as HTMLElement | null;
    if (el && el.nodeType === 1) syncFocusedClass(el);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // 播放器界面自己接管方向键（快进/快退/音量/切集）
    if (document.body.dataset.playerActive === 'true') {
      if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'GoBack') {
        if (onBack()) e.preventDefault();
      }
      return;
    }

    let dir: Direction | null = null;
    if (e.key === 'ArrowUp') dir = 'up';
    else if (e.key === 'ArrowDown') dir = 'down';
    else if (e.key === 'ArrowLeft') dir = 'left';
    else if (e.key === 'ArrowRight') dir = 'right';

    if (dir) {
      document.documentElement.classList.add('tv-nav-active');
      if (moveFocus(dir)) {
        syncFocusedClass(document.activeElement as HTMLElement | null);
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
