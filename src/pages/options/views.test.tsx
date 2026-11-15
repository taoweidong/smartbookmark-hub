import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { getBackend } from '@/core/backend';
import { CACHE_PREFIX, cache } from '@/core/cache';
import { store } from '@/core/store';
import * as settings from '@/core/settings';
import { bookmarkService } from '@/core/bookmarks';
import { toJsonBackup } from '@/core/exportHtml';
import { deleteWithUndo, listTrash } from '@/core/trash';
import * as trash from '@/core/trash';
import * as importHtmlModule from '@/core/importHtml';
import type { BookmarkNode, LinkHealth, ScanReport, TrashBatch } from '@/core/types';
import { useHealth } from '@/ui/hooks/useHealth';
import type { ConfirmRequest } from '@/ui/components/Modal';
import { ConfirmDialog } from '@/ui/components/Modal';
import type { EditorTarget } from '@/ui/components/BookmarkEditor';
import { BookmarkEditor } from '@/ui/components/BookmarkEditor';
import { BackupView } from './BackupView';
import { SettingsView } from './SettingsView';
import { demoFetchFor } from './demoScan';
import { TrashPanel } from './TrashPanel';

async function seedStore() {
  await store.getState().init();
}

describe('BookmarkEditor', () => {
  it('新建书签：校验非法网址，成功后关闭抽屉并入库', async () => {
    await seedStore();
    const onClose = vi.fn();
    render(<BookmarkEditor target={{ mode: 'create', parentId: '1' }} onClose={onClose} />);

    const save = screen.getByRole('button', { name: '添加书签' });
    fireEvent.change(screen.getByLabelText('书签标题'), { target: { value: '单元测试页' } });
    fireEvent.change(screen.getByLabelText('书签网址'), { target: { value: 'javascript:alert(1)' } });
    expect(save).toBeDisabled();

    fireEvent.change(screen.getByLabelText('书签网址'), { target: { value: 'https://unit.example.com/' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(store.getState().flat.some((item) => item.url === 'https://unit.example.com/')).toBe(true));
  });

  it('编辑书签：修改标题保存后生效并弹出成功提示', async () => {
    await seedStore();
    const created = await bookmarkService.create({ parentId: '1', title: '旧标题', url: 'https://edit.example.com/' });
    const flat = store.getState().flat;
    const bookmark = flat.find((item) => item.id === created.id) ?? {
      id: created.id,
      title: '旧标题',
      url: 'https://edit.example.com/',
      parentId: '1',
      folderPath: ['书签栏'],
      dateAdded: created.dateAdded ?? 0,
    };

    const onClose = vi.fn();
    render(<BookmarkEditor target={{ mode: 'edit', bookmark }} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: '旧标题' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('书签标题'), { target: { value: '新标题' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(store.getState().toasts.some((toast) => toast.message === '已保存修改')).toBe(true));
    const tree = await getBackend().getTree();
    expect(JSON.stringify(tree)).toContain('新标题');
  });

  it('为新建书签附加标签并写入 settings.tags', async () => {
    await seedStore();
    const onClose = vi.fn();
    render(<BookmarkEditor target={{ mode: 'create', parentId: '1' }} onClose={onClose} />);

    fireEvent.change(screen.getByLabelText('书签标题'), { target: { value: '带标签页' } });
    fireEvent.change(screen.getByLabelText('书签网址'), { target: { value: 'https://tagged.example.com/' } });
    const tagInput = screen.getByLabelText('添加标签');
    fireEvent.change(tagInput, { target: { value: '重要' } });
    fireEvent.keyDown(tagInput, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: '添加书签' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const entry = Object.entries(store.getState().settings.tags).find(([, tags]) => tags.includes('重要'));
      expect(entry).toBeTruthy();
    });
  });

  it('编辑器作为抽屉渲染，删除按钮交由父级处理', async () => {
    await seedStore();
    const created = await bookmarkService.create({ parentId: '1', title: '待删页', url: 'https://del.example.com/' });
    const bookmark = {
      id: created.id,
      title: '待删页',
      url: 'https://del.example.com/',
      parentId: '1',
      folderPath: ['书签栏'],
      dateAdded: created.dateAdded ?? 0,
    };
    const onDelete = vi.fn<(bookmark: { id: string }) => void>();
    render(<BookmarkEditor target={{ mode: 'edit', bookmark } as EditorTarget} onClose={() => {}} onDelete={onDelete} />);

    expect(screen.getByRole('dialog', { name: '待删页' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(onDelete).toHaveBeenCalledWith(expect.objectContaining({ id: created.id }));
  });
});

describe('TrashPanel', () => {
  async function seedTrash() {
    await seedStore();
    const a = await bookmarkService.create({ parentId: '1', title: '回收页', url: 'https://trash.example.com/' });
    return deleteWithUndo([a.id], '单元删除批次');
  }

  it('列出批次，展开可见节点，恢复后批次消失', async () => {
    await seedTrash();
    render(<TrashPanel requestConfirm={() => {}} />);

    await waitFor(() => expect(screen.getByText('单元删除批次')).toBeInTheDocument());
    expect(screen.getByText(/1 批 · 1 项/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /单元删除批次/, expanded: false }));
    expect(screen.getByText('回收页')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /恢复/ }));
    await waitFor(() =>
      expect(store.getState().toasts.some((toast) => toast.message === '已恢复 1 项到原位置')).toBe(true),
    );
    expect(await listTrash()).toHaveLength(0);
    expect(screen.getByText('回收站是空的')).toBeInTheDocument();
  });

  it('永久删除走确认框', async () => {
    await seedTrash();
    const requests: ConfirmRequest[] = [];
    render(<TrashPanel requestConfirm={(request) => requests.push(request)} />);

    await waitFor(() => expect(screen.getByText('单元删除批次')).toBeInTheDocument());
    fireEvent.click(screen.getByLabelText(/永久删除/));
    expect(requests).toHaveLength(1);
    expect(requests[0].title).toBe('永久删除这一批');

    await act(async () => {
      await requests[0].onConfirm();
    });
    await waitFor(async () => expect(await listTrash()).toHaveLength(0));
  });

  it('各批次的永久删除按钮有可区分的无障碍名，且只删对应批次（v3 S8）', async () => {
    await seedStore();
    const a = await bookmarkService.create({ parentId: '1', title: '甲批次页', url: 'https://jia.example.com/' });
    await deleteWithUndo([a.id], '甲批次');
    const b = await bookmarkService.create({ parentId: '1', title: '乙批次页', url: 'https://yi.example.com/' });
    await deleteWithUndo([b.id], '乙批次');

    const requests: ConfirmRequest[] = [];
    render(<TrashPanel requestConfirm={(request) => requests.push(request)} />);
    await waitFor(() => expect(screen.getByText('甲批次')).toBeInTheDocument());

    const labels = screen
      .getAllByRole('button', { name: /永久删除/ })
      .map((node) => node.getAttribute('aria-label') ?? '');
    expect(labels).toHaveLength(2);
    expect(new Set(labels).size).toBe(2);
    expect(labels.some((label) => label.includes('甲批次'))).toBe(true);
    expect(labels.some((label) => label.includes('乙批次'))).toBe(true);

    const restoreLabels = screen
      .getAllByRole('button', { name: /^恢复批次/ })
      .map((node) => node.getAttribute('aria-label') ?? '');
    expect(new Set(restoreLabels).size).toBe(2);

    fireEvent.click(screen.getByLabelText(/^永久删除批次：乙批次/));
    expect(requests).toHaveLength(1);
    await act(async () => {
      await requests[0].onConfirm();
    });
    await waitFor(async () => expect((await listTrash()).map((batch) => batch.label)).toEqual(['甲批次']));
  });

  it('清空与永久删除的确认框都不出现「可随时恢复」（v3 S2）', async () => {
    await seedTrash();
    const requests: ConfirmRequest[] = [];
    render(<TrashPanel requestConfirm={(request) => requests.push(request)} />);
    await waitFor(() => expect(screen.getByText('单元删除批次')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^清空/ }));
    fireEvent.click(screen.getByLabelText(/永久删除/));
    expect(requests).toHaveLength(2);

    for (const request of requests) {
      const { unmount } = render(<ConfirmDialog request={request} onClose={vi.fn()} />);
      expect(screen.queryByText(/可随时恢复/)).not.toBeInTheDocument();
      expect(screen.getByText(/无法再恢复|无法恢复/)).toBeInTheDocument();
      unmount();
    }
  });
});

describe('BackupView', () => {
  it('导出 HTML 触发本地下载并提示', async () => {
    await seedStore();
    const createObjectURL = vi.fn(() => 'blob:mock');
    (URL as { createObjectURL?: unknown }).createObjectURL = createObjectURL;
    render(<BackupView requestConfirm={() => {}} />);

    const button = screen.getByRole('button', { name: /导出 HTML/ });
    fireEvent.click(button);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(store.getState().toasts.some((toast) => toast.message.includes('条书签为标准 HTML'))).toBe(true),
    );
  });

  it('空 HTML 文件给出警告而不进入预览', async () => {
    await seedStore();
    render(<BackupView requestConfirm={() => {}} />);
    const file = new File(['<html><body></body></html>'], 'empty.html', { type: 'text/html' });
    fireEvent.change(screen.getByLabelText('选择 HTML 书签文件'), { target: { files: [file] } });

    await waitFor(() =>
      expect(
        store.getState().toasts.some((toast) => toast.message.includes('文件中没有可导入的书签')),
      ).toBe(true),
    );
    expect(screen.queryByText(/已解析 empty\.html/)).not.toBeInTheDocument();
  });

  it('导入确认框取消后预览仍在，可直接重试（v3 S9）', async () => {
    await seedStore();
    const requests: ConfirmRequest[] = [];
    render(<BackupView requestConfirm={(request) => requests.push(request)} />);
    const html = '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><A HREF="https://keep.example.com/">保留页</A></DL><p>';
    fireEvent.change(screen.getByLabelText('选择 HTML 书签文件'), {
      target: { files: [new File([html], 'keep.html', { type: 'text/html' })] },
    });
    await waitFor(() => expect(screen.getByText(/已解析 keep\.html/)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '预览并导入' }));
    expect(requests).toHaveLength(1);
    // 取消＝不执行 onConfirm，预览必须还在，用户不必重新选文件
    expect(screen.getByText(/已解析 keep\.html/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '预览并导入' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '预览并导入' }));
    expect(requests).toHaveLength(2);
    await act(async () => {
      await requests[1].onConfirm();
    });
    await waitFor(() =>
      expect(store.getState().flat.some((item) => item.url === 'https://keep.example.com/')).toBe(true),
    );
    expect(screen.queryByText(/已解析 keep\.html/)).not.toBeInTheDocument();
  });

  it('JSON 备份恢复：书签重建且标签按新 id 回写', async () => {
    await seedStore();
    const tree: BookmarkNode[] = [{ id: 'n1', title: '备份页', url: 'https://backup.example.com/' }];
    const json = toJsonBackup(tree, { n1: ['重要'] });
    const requests: ConfirmRequest[] = [];
    render(<BackupView requestConfirm={(request) => requests.push(request)} />);

    const file = new File([json], 'backup.json', { type: 'application/json' });
    fireEvent.change(screen.getByLabelText('选择 JSON 备份文件'), { target: { files: [file] } });

    await waitFor(() => expect(requests.length).toBe(1));
    expect(requests[0].title).toBe('从 JSON 备份恢复');

    await act(async () => {
      await requests[0].onConfirm();
    });
    await waitFor(() => expect(store.getState().flat.some((item) => item.url === 'https://backup.example.com/')).toBe(true));
    await waitFor(() => {
      const tagged = Object.values(store.getState().settings.tags).some((tags) => tags.includes('重要'));
      expect(tagged).toBe(true);
    });
  });
});

describe('SettingsView', () => {
  it('切换包含历史记录开关写入设置', async () => {
    await seedStore();
    render(<SettingsView requestConfirm={() => {}} />);
    const initial = store.getState().settings.search.includeHistory;

    fireEvent.click(screen.getByRole('switch', { name: '包含历史记录' }));
    await waitFor(() => expect(store.getState().settings.search.includeHistory).toBe(!initial));
  });

  it('滑杆调整搜索参数并持久化', async () => {
    await seedStore();
    render(<SettingsView requestConfirm={() => {}} />);
    fireEvent.change(screen.getByRole('slider', { name: '历史范围' }), { target: { value: '30' } });
    await waitFor(() => expect(store.getState().settings.search.historyDays).toBe(30));
  });

  it('主题切换写入设置', async () => {
    await seedStore();
    render(<SettingsView requestConfirm={() => {}} />);
    fireEvent.click(screen.getByText('宣纸'));
    await waitFor(() => expect(store.getState().settings.theme).toBe('light'));
  });

  it('权限状态展示并可撤销/授予', async () => {
    await seedStore();
    render(<SettingsView requestConfirm={() => {}} />);

    const revoke = await screen.findByRole('button', { name: '撤销权限' });
    fireEvent.click(revoke);
    await waitFor(() =>
      expect(store.getState().toasts.some((toast) => toast.message === '已撤销网站访问权限')).toBe(true),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: '授予权限' })).toBeInTheDocument());
  });

  it('清除检测缓存走确认框并执行', async () => {
    await seedStore();
    const requests: ConfirmRequest[] = [];
    render(<SettingsView requestConfirm={(request) => requests.push(request)} />);

    fireEvent.click(screen.getByRole('button', { name: /清除检测缓存/ }));
    expect(requests[0].title).toBe('清除检测缓存');
    await act(async () => {
      await requests[0].onConfirm();
    });
    await waitFor(() =>
      expect(store.getState().toasts.some((toast) => toast.message === '检测缓存已清除')).toBe(true),
    );
  });

  it('清除缓存文案覆盖历史报告，并让已挂载的健康视图同步刷新（v3 S9）', async () => {
    await seedStore();
    const health: LinkHealth = {
      canonicalUrl: 'https://dead.example.com/',
      status: 'dead',
      httpStatus: 404,
      checkedAt: Date.now(),
    };
    await cache.set(CACHE_PREFIX.health + health.canonicalUrl, health);
    await cache.set(CACHE_PREFIX.report + 'scan-old', { id: 'scan-old', startedAt: 1 } as ScanReport);

    function HealthProbe() {
      const { health: map } = useHealth();
      return <output data-testid="health-size">{map.size}</output>;
    }
    const requests: ConfirmRequest[] = [];
    render(
      <>
        <HealthProbe />
        <SettingsView requestConfirm={(request) => requests.push(request)} />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('health-size').textContent).toBe('1'));

    fireEvent.click(screen.getByRole('button', { name: /清除检测缓存/ }));
    expect(requests[0].description).toMatch(/报告/);
    await act(async () => {
      await requests[0].onConfirm();
    });

    expect(await cache.get(CACHE_PREFIX.report + 'scan-old')).toBeUndefined();
    await waitFor(() => expect(screen.getByTestId('health-size').textContent).toBe('0'));
  });
});

describe('SettingsView 权限与数据操作分支（v3 S12）', () => {
  function toastMessages(): string[] {
    return store.getState().toasts.map((toast) => toast.message);
  }

  // 权限查询 effect 的 setGranted 在微任务里落地，先 flush 再交互，避免 act 之外更新
  async function renderSettings(onRequest: (request: ConfirmRequest) => void = () => {}) {
    const view = render(<SettingsView requestConfirm={onRequest} />);
    await act(async () => {});
    return view;
  }

  async function confirmFrom(buttonName: RegExp): Promise<ConfirmRequest> {
    const requests: ConfirmRequest[] = [];
    await renderSettings((request) => requests.push(request));
    fireEvent.click(screen.getByRole('button', { name: buttonName }));
    expect(requests).toHaveLength(1);
    return requests[0];
  }

  it('权限查询失败时按未授予展示，而不是卡在未知态', async () => {
    await seedStore();
    vi.spyOn(getBackend(), 'hasHostPermission').mockRejectedValue(new Error('权限查询失败'));
    await renderSettings();

    expect(await screen.findByRole('button', { name: '授予权限' })).toBeInTheDocument();
    expect(screen.getByText(/网站访问权限：未授予/)).toBeInTheDocument();
  });

  it('未授予时展示授予按钮，授予被浏览器拒绝则提示且状态不变', async () => {
    await seedStore();
    vi.spyOn(getBackend(), 'hasHostPermission').mockResolvedValue(false);
    const request = vi.spyOn(getBackend(), 'requestHostPermission').mockResolvedValue(false);
    await renderSettings();

    fireEvent.click(await screen.findByRole('button', { name: '授予权限' }));
    await waitFor(() => expect(toastMessages()).toContain('未授予权限'));
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '授予权限' })).toBeInTheDocument();
    expect(screen.getByText(/网站访问权限：未授予/)).toBeInTheDocument();
  });

  it('授予权限抛异常时提示失败而非静默', async () => {
    await seedStore();
    vi.spyOn(getBackend(), 'hasHostPermission').mockResolvedValue(false);
    vi.spyOn(getBackend(), 'requestHostPermission').mockRejectedValue(new Error('用户取消'));
    await renderSettings();

    fireEvent.click(await screen.findByRole('button', { name: '授予权限' }));
    await waitFor(() => expect(toastMessages()).toContain('申请权限失败'));
  });

  it('撤销返回 false 时保留已授予状态并提示撤销失败', async () => {
    await seedStore();
    vi.spyOn(getBackend(), 'removeHostPermission').mockResolvedValue(false);
    await renderSettings();

    fireEvent.click(await screen.findByRole('button', { name: '撤销权限' }));
    await waitFor(() => expect(toastMessages()).toContain('撤销失败'));
    expect(screen.getByRole('button', { name: '撤销权限' })).toBeInTheDocument();
    expect(screen.getByText(/网站访问权限：已授予/)).toBeInTheDocument();
  });

  it('撤销权限抛异常时提示失败', async () => {
    await seedStore();
    vi.spyOn(getBackend(), 'removeHostPermission').mockRejectedValue(new Error('权限接口不可用'));
    await renderSettings();

    fireEvent.click(await screen.findByRole('button', { name: '撤销权限' }));
    await waitFor(() => expect(toastMessages()).toContain('撤销权限失败'));
  });

  it('恢复默认只重置偏好，标签作为用户数据保留', async () => {
    await seedStore();
    await store.getState().updateSettings({ theme: 'light', tags: { n1: ['重要'] } });
    const request = await confirmFrom(/恢复默认设置/);
    expect(request.danger).toBe(true);

    await act(async () => {
      await request.onConfirm();
    });
    await waitFor(() => expect(toastMessages()).toContain('设置已恢复默认'));
    expect(store.getState().settings.theme).not.toBe('light');
    expect(store.getState().settings.tags).toEqual({ n1: ['重要'] });
  });

  it('恢复默认失败时透出后端错误消息', async () => {
    await seedStore();
    vi.spyOn(settings, 'resetSettings').mockRejectedValue(new Error('存储配额已满'));
    const request = await confirmFrom(/恢复默认设置/);

    await act(async () => {
      await request.onConfirm();
    });
    await waitFor(() => expect(toastMessages()).toContain('存储配额已满'));
  });

  it('恢复默认抛非 Error 时回落到通用文案', async () => {
    await seedStore();
    vi.spyOn(settings, 'resetSettings').mockRejectedValue('未知故障');
    const request = await confirmFrom(/恢复默认设置/);

    await act(async () => {
      await request.onConfirm();
    });
    await waitFor(() => expect(toastMessages()).toContain('恢复默认失败'));
  });

  it('清除缓存失败时透出错误消息，成功路径不受影响', async () => {
    await seedStore();
    const clear = vi.spyOn(cache, 'clear').mockRejectedValueOnce(new Error('IndexedDB 已关闭'));
    const request = await confirmFrom(/清除检测缓存/);

    await act(async () => {
      await request.onConfirm();
    });
    await waitFor(() => expect(toastMessages()).toContain('IndexedDB 已关闭'));
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('清除缓存抛非 Error 时回落到通用文案', async () => {
    await seedStore();
    vi.spyOn(cache, 'clear').mockRejectedValueOnce('未知故障');
    const request = await confirmFrom(/清除检测缓存/);

    await act(async () => {
      await request.onConfirm();
    });
    await waitFor(() => expect(toastMessages()).toContain('清除缓存失败'));
  });

  it('重新打开管理台调用后端 openOptions', async () => {
    await seedStore();
    const openOptions = vi.spyOn(getBackend(), 'openOptions').mockResolvedValue(undefined);
    await renderSettings();

    fireEvent.click(screen.getByRole('button', { name: /重新打开管理台/ }));
    expect(openOptions).toHaveBeenCalledTimes(1);
  });

  it('主色切换写入设置并更新选中态', async () => {
    await seedStore();
    await renderSettings();

    fireEvent.click(screen.getByRole('button', { name: '主色 青金' }));
    await waitFor(() => expect(store.getState().settings.accent).toBe('azure'));
    expect(screen.getByRole('button', { name: '主色 青金' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '主色 鎏金' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('预览模式提示只在 demo 后端下出现', async () => {
    await seedStore();
    const { unmount } = await renderSettings();
    expect(screen.getByText(/当前处于网页预览模式/)).toBeInTheDocument();
    unmount();

    store.setState({ demo: false });
    await renderSettings();
    expect(screen.queryByText(/当前处于网页预览模式/)).not.toBeInTheDocument();
  });

  it('本机数据区块展示当前书签总数', async () => {
    await seedStore();
    await renderSettings();
    const count = store.getState().totalCount;
    expect(screen.getByText(new RegExp(`当前管理 ${count} 条书签`))).toBeInTheDocument();
  });
});

describe('TrashPanel 异常与展示分支（v3 S12）', () => {
  async function seedTrash() {
    await seedStore();
    const a = await bookmarkService.create({ parentId: '1', title: '回收页', url: 'https://trash.example.com/' });
    return deleteWithUndo([a.id], '单元删除批次');
  }

  function messages(): string[] {
    return store.getState().toasts.map((toast) => toast.message);
  }

  it('读取回收站失败时透出错误消息', async () => {
    await seedStore();
    vi.spyOn(trash, 'listTrash').mockRejectedValue(new Error('IndexedDB 不可用'));
    render(<TrashPanel requestConfirm={() => {}} />);
    await waitFor(() => expect(messages()).toContain('IndexedDB 不可用'));
  });

  it('读取回收站抛非 Error 时回落到通用文案', async () => {
    await seedStore();
    vi.spyOn(trash, 'listTrash').mockRejectedValue('未知故障');
    render(<TrashPanel requestConfirm={() => {}} />);
    await waitFor(() => expect(messages()).toContain('回收站读取失败'));
  });

  it('空回收站时清空按钮不可用', async () => {
    await seedStore();
    render(<TrashPanel requestConfirm={() => {}} />);
    await waitFor(() => expect(screen.getByText('回收站是空的')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /^清空/ })).toBeDisabled();
  });

  it('原文件夹已不存在时恢复提示重建数量', async () => {
    await seedStore();
    const folder = await bookmarkService.create({ parentId: '1', title: '临时文件夹' });
    const inner = await bookmarkService.create({
      parentId: folder.id,
      title: '夹内页',
      url: 'https://inner.example.com/',
    });
    await deleteWithUndo([inner.id], '夹内批次');
    await bookmarkService.remove(folder.id);

    render(<TrashPanel requestConfirm={() => {}} />);
    await waitFor(() => expect(screen.getByText('夹内批次')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^恢复批次/ }));
    await waitFor(() =>
      expect(messages()).toContain('已恢复 1 项，原文件夹不存在，重建了 1 个文件夹'),
    );
  });

  it('恢复失败时透出错误消息，非 Error 回落通用文案', async () => {
    await seedTrash();
    vi.spyOn(trash, 'restoreBatch').mockRejectedValueOnce(new Error('恢复中断'));
    render(<TrashPanel requestConfirm={() => {}} />);
    await waitFor(() => expect(screen.getByText('单元删除批次')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^恢复批次/ }));
    await waitFor(() => expect(messages()).toContain('恢复中断'));

    vi.spyOn(trash, 'restoreBatch').mockRejectedValueOnce('未知故障');
    fireEvent.click(screen.getByRole('button', { name: /^恢复批次/ }));
    await waitFor(() => expect(messages()).toContain('恢复失败'));
  });

  it('恢复进行中按钮禁用，重复点击不会发起第二次恢复', async () => {
    await seedTrash();
    let release!: (value: { restored: number; fallback: number }) => void;
    const gate = new Promise<{ restored: number; fallback: number }>((resolve) => {
      release = resolve;
    });
    const restore = vi.spyOn(trash, 'restoreBatch').mockReturnValue(gate);
    render(<TrashPanel requestConfirm={() => {}} />);
    await waitFor(() => expect(screen.getByText('单元删除批次')).toBeInTheDocument());

    const button = screen.getByRole('button', { name: /^恢复批次/ });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(restore).toHaveBeenCalledTimes(1);

    await act(async () => {
      release({ restored: 1, fallback: 0 });
    });
    await waitFor(() => expect(messages()).toContain('已恢复 1 项到原位置'));
    expect(button).toBeEnabled();
  });

  it('清空成功提示并回到空态，失败时分别透出错误与通用文案', async () => {
    await seedTrash();
    const requests: ConfirmRequest[] = [];
    render(<TrashPanel requestConfirm={(request) => requests.push(request)} />);
    await waitFor(() => expect(screen.getByText('单元删除批次')).toBeInTheDocument());

    const purge = vi.spyOn(trash, 'purgeAll').mockRejectedValueOnce(new Error('清空被拒绝'));
    fireEvent.click(screen.getByRole('button', { name: /^清空/ }));
    await act(async () => {
      await requests[0].onConfirm();
    });
    await waitFor(() => expect(messages()).toContain('清空被拒绝'));

    purge.mockRejectedValueOnce('未知故障');
    fireEvent.click(screen.getByRole('button', { name: /^清空/ }));
    await act(async () => {
      await requests[1].onConfirm();
    });
    await waitFor(() => expect(messages()).toContain('清空失败'));

    purge.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: /^清空/ }));
    expect(requests[2].description).toMatch(/1 项将被永久移除/);
    await act(async () => {
      await requests[2].onConfirm();
    });
    await waitFor(() => expect(messages()).toContain('回收站已清空'));
    expect(screen.getByText('回收站是空的')).toBeInTheDocument();
  });

  it('永久删除失败时分别透出错误与通用文案', async () => {
    await seedTrash();
    const requests: ConfirmRequest[] = [];
    render(<TrashPanel requestConfirm={(request) => requests.push(request)} />);
    await waitFor(() => expect(screen.getByText('单元删除批次')).toBeInTheDocument());

    const purge = vi.spyOn(trash, 'purgeBatch').mockRejectedValueOnce(new Error('批次已被清理'));
    fireEvent.click(screen.getByLabelText(/永久删除批次/));
    await act(async () => {
      await requests[0].onConfirm();
    });
    await waitFor(() => expect(messages()).toContain('批次已被清理'));

    purge.mockRejectedValueOnce('未知故障');
    fireEvent.click(screen.getByLabelText(/永久删除批次/));
    await act(async () => {
      await requests[1].onConfirm();
    });
    await waitFor(() => expect(messages()).toContain('删除失败'));
    expect(await listTrash()).toHaveLength(1);
  });

  it('展开后再次点击收起，文件夹与空标题/空路径有兜底展示', async () => {
    await seedStore();
    const batch: TrashBatch = {
      id: 'crafted',
      deletedAt: Date.now(),
      label: '混合批次',
      nodes: [
        {
          id: 'f1',
          title: '',
          parentId: '1',
          parentTitles: [],
          index: 0,
          children: [{ id: 'b1', title: '子页', url: 'https://child.example.com/', parentId: 'f1', parentTitles: [], index: 0 }],
        },
        { id: 'b2', title: '顶层页', url: 'https://top.example.com/', parentId: '1', parentTitles: ['书签栏'], index: 1 },
      ],
    };
    vi.spyOn(trash, 'listTrash').mockResolvedValue([batch]);
    render(<TrashPanel requestConfirm={() => {}} />);
    await waitFor(() => expect(screen.getByText('混合批次')).toBeInTheDocument());
    // countNodes 递归计入子节点：文件夹 + 子页 + 顶层页
    expect(screen.getByText('1 批 · 3 项')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /混合批次/, expanded: false }));
    // 展开视图与递归计数同口径（残留 #1 修复）：3 项 = 3 行，子页不再被文件夹遮挡
    expect(screen.getByText('未命名')).toBeInTheDocument();
    expect(screen.getByText('子页')).toBeInTheDocument();
    expect(screen.getByText('顶层页')).toBeInTheDocument();
    // 路径列只标批次外祖先：顶层两行各有兜底，嵌套的「子页」由缩进表达
    expect(screen.getAllByText('书签栏')).toHaveLength(2);
    const childRow = screen.getByText('子页').closest('li')!;
    expect(childRow.style.paddingLeft).toBe('12px');
    expect(screen.getByText('顶层页').closest('li')!.style.paddingLeft).toBe('0px');

    fireEvent.click(screen.getByRole('button', { name: /混合批次/, expanded: true }));
    expect(screen.queryByText('顶层页')).not.toBeInTheDocument();
  });
});

describe('BackupView 异常与边界分支（v3 S12）', () => {
  const HTML_ONE = '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><A HREF="https://one.example.com/">一页</A></DL><p>';

  function messages(): string[] {
    return store.getState().toasts.map((toast) => toast.message);
  }

  async function pickHtml(name = 'one.html', text = HTML_ONE) {
    fireEvent.change(screen.getByLabelText('选择 HTML 书签文件'), {
      target: { files: [new File([text], name, { type: 'text/html' })] },
    });
    await waitFor(() => expect(screen.getByText(new RegExp(`已解析 ${name.replace('.', '\\.')}`))).toBeInTheDocument());
  }

  it('导出 JSON 触发本地下载并提示', async () => {
    await seedStore();
    const createObjectURL = vi.fn(() => 'blob:mock');
    (URL as { createObjectURL?: unknown }).createObjectURL = createObjectURL;
    render(<BackupView requestConfirm={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /导出 JSON/ }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(messages()).toContain('已导出含标签的 JSON 备份'));
  });

  it('书签总数为 0 时两个导出按钮都不可用', async () => {
    await seedStore();
    store.setState({ totalCount: 0 });
    render(<BackupView requestConfirm={() => {}} />);
    // 内嵌 TrashPanel 的异步加载先落地，避免 act 之外更新
    await act(async () => {});
    expect(screen.getByRole('button', { name: /导出 HTML/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /导出 JSON/ })).toBeDisabled();
  });

  it('HTML 文件读取失败时提示而不进入预览', async () => {
    await seedStore();
    vi.spyOn(File.prototype, 'text').mockRejectedValue(new Error('文件已被移动'));
    render(<BackupView requestConfirm={() => {}} />);

    fireEvent.change(screen.getByLabelText('选择 HTML 书签文件'), {
      target: { files: [new File([HTML_ONE], 'gone.html', { type: 'text/html' })] },
    });
    await waitFor(() => expect(messages()).toContain('无法读取该 HTML 文件'));
    expect(screen.queryByText(/已解析 gone\.html/)).not.toBeInTheDocument();
  });

  it('文件名去掉扩展名后为空时根文件夹名回落到默认', async () => {
    await seedStore();
    render(<BackupView requestConfirm={() => {}} />);
    fireEvent.change(screen.getByLabelText('选择 HTML 书签文件'), {
      target: { files: [new File([HTML_ONE], '.html', { type: 'text/html' })] },
    });

    await waitFor(() => expect(screen.getByLabelText('新建根文件夹名称')).toBeInTheDocument());
    expect((screen.getByLabelText('新建根文件夹名称') as HTMLInputElement).value).toMatch(/^导入 \d{4}/);
  });

  it('根名称清空后导入按钮禁用，取消按钮清除预览', async () => {
    await seedStore();
    render(<BackupView requestConfirm={() => {}} />);
    await pickHtml();

    const nameInput = screen.getByLabelText('新建根文件夹名称');
    fireEvent.change(nameInput, { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: '预览并导入' })).toBeDisabled();

    fireEvent.change(nameInput, { target: { value: '我的导入' } });
    expect(screen.getByRole('button', { name: '预览并导入' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByText(/已解析 one\.html/)).not.toBeInTheDocument();
  });

  it('导入失败保留预览并透出错误，成功后才清除', async () => {
    await seedStore();
    const requests: ConfirmRequest[] = [];
    render(<BackupView requestConfirm={(request) => requests.push(request)} />);
    await pickHtml();

    const doImport = vi.spyOn(importHtmlModule, 'importHtml').mockRejectedValueOnce(new Error('导入中断'));
    fireEvent.click(screen.getByRole('button', { name: '预览并导入' }));
    await act(async () => {
      await requests[0].onConfirm();
    });
    await waitFor(() => expect(messages()).toContain('导入中断'));
    expect(screen.getByText(/已解析 one\.html/)).toBeInTheDocument();

    doImport.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: '预览并导入' }));
    await act(async () => {
      await requests[1].onConfirm();
    });
    await waitFor(() => expect(screen.queryByText(/已解析 one\.html/)).not.toBeInTheDocument());
  });

  it('导入到所选文件夹，确认框描述带上目标文件夹名', async () => {
    await seedStore();
    const target = await bookmarkService.create({ parentId: '1', title: '目标夹' });
    await store.getState().refresh();
    const requests: ConfirmRequest[] = [];
    render(<BackupView requestConfirm={(request) => requests.push(request)} />);
    await pickHtml();

    fireEvent.change(screen.getByLabelText('导入到'), { target: { value: target.id } });
    fireEvent.click(screen.getByRole('button', { name: '预览并导入' }));
    expect(requests[0].description).toContain('「目标夹」');

    await act(async () => {
      await requests[0].onConfirm();
    });
    await waitFor(() => {
      const imported = store.getState().flat.find((item) => item.url === 'https://one.example.com/');
      expect(imported?.folderPath).toContain('目标夹');
    });
  });

  it('目标文件夹不在列表时描述回落到书签栏', async () => {
    await seedStore();
    store.setState({ folders: [] });
    const requests: ConfirmRequest[] = [];
    render(<BackupView requestConfirm={(request) => requests.push(request)} />);
    await pickHtml();

    fireEvent.click(screen.getByRole('button', { name: '预览并导入' }));
    expect(requests[0].description).toContain('「书签栏」');
  });

  it('JSON 解析失败时分别透出错误与通用文案', async () => {
    await seedStore();
    render(<BackupView requestConfirm={() => {}} />);
    const input = screen.getByLabelText('选择 JSON 备份文件');
    const file = new File(['{}'], 'bad.json', { type: 'application/json' });

    const parse = vi.spyOn(importHtmlModule, 'parseJsonBackup').mockImplementationOnce(() => {
      throw new Error('不是 SmartBookmark Hub 的 JSON 备份文件');
    });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(messages()).toContain('不是 SmartBookmark Hub 的 JSON 备份文件'));

    parse.mockImplementationOnce(() => {
      throw '未知故障';
    });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(messages()).toContain('JSON 备份无法解析'));
  });

  it('JSON 恢复跳过根节点并递归重建子树，标签按新 id 回写', async () => {
    await seedStore();
    const tree: BookmarkNode[] = [
      {
        id: '0',
        title: 'root',
        children: [
          {
            id: 'f1',
            title: '备份夹',
            children: [{ id: 'b1', title: '深层页', url: 'https://deep.example.com/' }],
          },
          { id: 'b2', title: '顶层页', url: 'https://top.example.com/' },
        ],
      },
    ];
    const requests: ConfirmRequest[] = [];
    render(<BackupView requestConfirm={(request) => requests.push(request)} />);
    fireEvent.change(screen.getByLabelText('选择 JSON 备份文件'), {
      target: { files: [new File([toJsonBackup(tree, { b1: ['深层'], b2: ['顶层'] })], 'nested.json', { type: 'application/json' })] },
    });
    await waitFor(() => expect(requests).toHaveLength(1));

    await act(async () => {
      await requests[0].onConfirm();
    });
    await waitFor(() => expect(messages()).toContain('JSON 备份已恢复'));

    const flat = store.getState().flat;
    const deep = flat.find((item) => item.url === 'https://deep.example.com/');
    const top = flat.find((item) => item.url === 'https://top.example.com/');
    expect(deep?.folderPath).toContain('备份夹');
    expect(top).toBeTruthy();
    // 根节点 '0' 不重建为实体文件夹
    expect(flat.some((item) => item.title === 'root')).toBe(false);

    const tags = store.getState().settings.tags;
    expect(tags[deep!.id]).toEqual(['深层']);
    expect(tags[top!.id]).toEqual(['顶层']);
    expect(tags.b1).toBeUndefined();
  });
});

describe('demoScan', () => {
  it('按主机名前缀分类状态码，公共站点不被误伤', async () => {
    const fetchImpl = demoFetchFor([
      { id: '1', title: '邮箱', url: 'https://mail.qq.com/', parentId: '1', folderPath: [], dateAdded: 0 },
      { id: '2', title: 'Gmail', url: 'https://gmail.com/', parentId: '1', folderPath: [], dateAdded: 0 },
      { id: '3', title: '死链', url: 'https://dead-link.example.com/', parentId: '1', folderPath: [], dateAdded: 0 },
    ]);
    expect((await fetchImpl('https://mail.qq.com/')).status).toBe(403);
    expect((await fetchImpl('https://gmail.com/')).status).toBe(200);
    expect((await fetchImpl('https://dead-link.example.com/')).status).toBe(404);
  });

  it('尊重取消信号，中止时拒绝请求', async () => {
    const fetchImpl = demoFetchFor([]);
    const controller = new AbortController();
    const pending = fetchImpl('https://a.example.com/', { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow();
  });
});
