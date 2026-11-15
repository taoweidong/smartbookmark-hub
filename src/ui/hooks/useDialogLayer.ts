import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { isTopLayer, popLayer, pushLayer } from '../popupStack';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Modal 与 Drawer 共用的弹层契约：Esc 只关最顶层、Tab 收敛在面板内、关闭时归还焦点。 */
export function useDialogLayer(
  open: boolean,
  panelRef: RefObject<HTMLElement | null>,
  onClose: () => void,
): void {
  // 用 ref 持有 onClose：父组件的内联回调每次渲染都是新引用，
  // 若进入 effect 依赖会导致弹层栈重排与焦点重抢（v2 R6）
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const layerId = pushLayer();
    const trigger = document.activeElement as HTMLElement | null;
    const onKey = (event: KeyboardEvent) => {
      if (!isTopLayer(layerId)) return;
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (!nodes.length) return;
      const active = document.activeElement;
      const outside = !panel.contains(active);
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && (outside || active === panel || active === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (outside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      popLayer(layerId);
      // 触发元素可能已随列表刷新被移除，对游离节点调用 focus 无意义
      if (trigger?.isConnected) trigger.focus();
    };
  }, [open, panelRef]);
}