import { getBackend } from '@/core/backend';
import { store } from '@/core/store';

// UI 层统一的打开书签入口：一律新标签页打开，失败不再静默，给出可感知的提示
export async function openWithFeedback(url: string): Promise<void> {
  try {
    await getBackend().openUrl(url, 'newTab');
  } catch (error) {
    store.getState().pushToast({
      message: error instanceof Error ? error.message : '打开链接失败',
      tone: 'danger',
    });
  }
}

/** 分区头「批量打开」的上限：一次开太多标签页既卡又容易误触 */
export const BATCH_OPEN_LIMIT = 10;

/** 文件夹分区与常用网站组分区共用：最多打开前 BATCH_OPEN_LIMIT 条，并提示实际打开数量 */
export function openBatchWithFeedback(items: { url: string }[]): void {
  const opened = items.slice(0, BATCH_OPEN_LIMIT);
  for (const item of opened) void openWithFeedback(item.url);
  store.getState().pushToast({ message: `已在新标签页打开 ${opened.length} 个链接`, tone: 'info' });
}
