import { describe, expect, it, vi } from 'vitest';
import { getBackend } from '@/core/backend';
import { store } from '@/core/store';
import { openWithFeedback } from './openWithFeedback';

describe('openWithFeedback', () => {
  it('一律以 newTab 打开，成功时不弹提示', async () => {
    const openUrl = vi.spyOn(getBackend(), 'openUrl').mockResolvedValue(undefined);
    await openWithFeedback('https://a.example.com/');
    expect(openUrl).toHaveBeenCalledWith('https://a.example.com/', 'newTab');
    expect(store.getState().toasts).toHaveLength(0);
  });

  it('打开失败时弹出 danger 提示并透传错误消息', async () => {
    vi.spyOn(getBackend(), 'openUrl').mockRejectedValue(new Error('标签页创建被拒绝'));
    await expect(openWithFeedback('https://a.example.com/')).resolves.toBeUndefined();
    expect(store.getState().toasts).toEqual([
      expect.objectContaining({ message: '标签页创建被拒绝', tone: 'danger' }),
    ]);
  });

  it('非 Error 拒绝走兜底文案，不产生 unhandled rejection', async () => {
    vi.spyOn(getBackend(), 'openUrl').mockRejectedValue('字符串故障');
    await expect(openWithFeedback('https://a.example.com/')).resolves.toBeUndefined();
    expect(store.getState().toasts[0]).toMatchObject({ message: '打开链接失败', tone: 'danger' });
  });
});