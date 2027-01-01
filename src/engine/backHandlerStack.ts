import { useEffect, useRef } from 'react';

type BackHandler = () => boolean;

/**
 * 全局弹窗/浮层返回键 LIFO 栈：
 * 无论手机手势返回、投影仪遥控器返回键还是桌面 Esc 键，
 * 永远精准关闭当前最顶层弹窗，避免多个弹窗相互覆盖或直接退出 App。
 */
const modalBackStack: BackHandler[] = [];

export function pushModalBackHandler(handler: BackHandler): () => void {
  modalBackStack.push(handler);
  return () => {
    const idx = modalBackStack.lastIndexOf(handler);
    if (idx >= 0) {
      modalBackStack.splice(idx, 1);
    }
  };
}

export function invokeTopModalBackHandler(): boolean {
  for (let i = modalBackStack.length - 1; i >= 0; i--) {
    const fn = modalBackStack[i];
    if (fn && fn()) {
      return true;
    }
  }
  return false;
}

/**
 * 在弹窗打开时自动向全局返回栈注册关闭处理器，卸载或关闭时自动摘除。
 * 回调存入 ref，不会因为父组件重渲染而频繁出入栈。
 */
export function useModalBackHandler(active: boolean, onBack: () => boolean | void): void {
  const cbRef = useRef(onBack);
  cbRef.current = onBack;

  useEffect(() => {
    if (!active) return;
    return pushModalBackHandler(() => {
      const handled = cbRef.current();
      return handled !== false;
    });
  }, [active]);
}
