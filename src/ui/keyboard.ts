import type { KeyboardEvent } from 'react';

/**
 * 只有事件确实来自容器自身时才响应激活键。
 * role="button"/"tab"/"treeitem" 的容器里嵌套着真实按钮与复选框，
 * 它们的 keydown 会冒泡上来；若不区分来源就 preventDefault，
 * 会取消嵌套控件的原生 Enter/Space 激活，纯键盘用户无法编辑或勾选。
 */
export function isSelfTarget(event: KeyboardEvent<HTMLElement>): boolean {
  return event.target === event.currentTarget;
}

export function isSelfActivation(event: KeyboardEvent<HTMLElement>): boolean {
  return isSelfTarget(event) && (event.key === 'Enter' || event.key === ' ');
}
