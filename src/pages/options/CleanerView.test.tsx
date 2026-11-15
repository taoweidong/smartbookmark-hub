import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { getBackend, setBackend } from '@/core/backend';
import { CACHE_PREFIX, cache } from '@/core/cache';
import * as scanModule from '@/core/cleaner/scan';
import { createDemoBackend } from '@/core/demoBackend';
import { store } from '@/core/store';
import { defaultSettings } from '@/core/settings';
import type { BookmarkNode, DeadLinkItem, FlatBookmark, ScanReport } from '@/core/types';
import type { ConfirmRequest } from '@/ui/components/Modal';
import { ConfirmDialog } from '@/ui/components/Modal';
import { CleanerView } from './CleanerView';

function bookmark(id: string, title: string, url: string): FlatBookmark {
  return { id, title, url, parentId: 'f1', folderPath: ['书签栏', '工作'], dateAdded: 1700000000000 };
}

function deadLink(b: FlatBookmark, status: 'dead' | 'blocked' | 'timeout', httpStatus?: number): DeadLinkItem {
  return {
    bookmark: b,
    health: {
      canonicalUrl: b.url,
      status,
      ...(httpStatus ? { httpStatus } : {}),
      checkedAt: Date.now(),
      ...(status === 'dead' ? { message: `HTTP ${httpStatus}` } : {}),
    },
  };
}

async function seedReport(over: Partial<ScanReport> = {}): Promise<ScanReport> {
  const report: ScanReport = {
    id: 'scan-1',
    startedAt: Date.now() - 60_000,
    finishedAt: Date.now(),
    total: 4,
    checked: 4,
    deadLinks: [deadLink(bookmark('b1', '已下线文档', 'https://gone.example.com/'), 'dead', 404)],
    blocked: [deadLink(bookmark('b2', '内网门禁', 'https://intranet.example.com/'), 'blocked', 403)],
    errors: [deadLink(bookmark('b3', '慢速站点', 'https://slow.example.com/'), 'timeout')],
    duplicates: [
      {
        key: 'https://kanban.example.com/',
        reason: 'url',
        items: [bookmark('b4', '项目看板', 'https://kanban.example.com/'), bookmark('b5', '项目看板副本', 'https://kanban.example.com/?utm_source=x')],
        keepId: 'b4',
        similarity: 1,
      },
    ],
    emptyFolders: [{ id: 'f9', title: '空目录', path: ['书签栏', '空目录'] }],
    cursor: 4,
    cancelled: false,
    ...over,
  };
  await cache.set(CACHE_PREFIX.report + report.id, report);
  return report;
}

describe('CleanerView', () => {
  it('加载历史报告并渲染统计与分类页签', async () => {
    await seedReport();
    render(<CleanerView requestConfirm={() => {}} onHealthChanged={() => {}} />);

    await waitFor(() => expect(screen.getByText('已下线文档')).toBeInTheDocument());
    expect(screen.getByText('4/4')).toBeInTheDocument();
    for (const label of ['失效链接', '重复书签', '空文件夹', '访问受限', '检测异常']) {
      expect(screen.getByRole('tab', { name: new RegExp(label) })).toBeInTheDocument();
    }
  });

  it('失效链接页签提供批量清理并弹确认', async () => {
    await seedReport();
    const requestConfirm = vi.fn<(request: ConfirmRequest) => void>();
    render(<CleanerView requestConfirm={requestConfirm} onHealthChanged={() => {}} />);
    await waitFor(() => expect(screen.getByText('已下线文档')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /清理全部 1 条/ }));
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    expect(requestConfirm.mock.calls[0][0].title).toBe('删除 1 项');
    expect(requestConfirm.mock.calls[0][0].danger).toBe(true);
  });

  it('访问受限页签只有说明，不提供删除入口', async () => {
    await seedReport();
    const requestConfirm = vi.fn();
    render(<CleanerView requestConfirm={requestConfirm} onHealthChanged={() => {}} />);
    await waitFor(() => expect(screen.getByText('已下线文档')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('tab', { name: /访问受限/ }));
    expect(screen.getByText('内网门禁')).toBeInTheDocument();
    expect(screen.getByText(/通常意味着需要登录或被限流/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /清理全部/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('删除 内网门禁')).not.toBeInTheDocument();
    expect(requestConfirm).not.toHaveBeenCalled();
  });

  it('重复书签显示同组条目并标记保留项', async () => {
    await seedReport();
    render(<CleanerView requestConfirm={() => {}} onHealthChanged={() => {}} />);
    await waitFor(() => expect(screen.getByText('已下线文档')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('tab', { name: /重复书签/ }));
    expect(screen.getByText('同一网址')).toBeInTheDocument();
    expect(screen.getByText('项目看板')).toBeInTheDocument();
    expect(screen.getByText('项目看板副本')).toBeInTheDocument();
    expect(screen.getByText('保留')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /保留最早，删除其余 1 条/ })).toBeInTheDocument();
  });

  it('空文件夹页签列出路径并可一键清理', async () => {
    await store.getState().init();
    const empty = store.getState().folders.find((folder) => !folder.special && folder.totalCount === 0);
    expect(empty).toBeDefined();
    await seedReport({ emptyFolders: [{ id: empty!.id, title: empty!.title, path: empty!.path }] });
    const requestConfirm = vi.fn();
    render(<CleanerView requestConfirm={requestConfirm} onHealthChanged={() => {}} />);
    await waitFor(() => expect(screen.getByText('已下线文档')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('tab', { name: /空文件夹/ }));
    expect(screen.getByText(empty!.path.join(' / '))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '一键清理' }));
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    expect(requestConfirm.mock.calls[0][0].title).toBe('删除 1 项');
  });

  it('切换到另一份报告更新展示', async () => {
    await seedReport();
    await seedReport({
      id: 'scan-2',
      startedAt: Date.now(),
      deadLinks: [],
      blocked: [],
      errors: [],
      duplicates: [],
      emptyFolders: [],
    });
    render(<CleanerView requestConfirm={() => {}} onHealthChanged={() => {}} />);

    await waitFor(() => expect(screen.getByText('4/4')).toBeInTheDocument());
    // 历史报告按时间倒序，最新一份（scan-2）排在最前
    fireEvent.click(screen.getByText('4 条 · 0 失效'));
    await waitFor(() => expect(screen.getByText('没有发现失效链接。')).toBeInTheDocument());
  });

  it('设置里的扫描参数渲染为滑杆并可调整', async () => {
    await seedReport();
    render(<CleanerView requestConfirm={() => {}} onHealthChanged={() => {}} />);
    await waitFor(() => expect(screen.getByText('已下线文档')).toBeInTheDocument());

    const concurrency = screen.getByRole('slider', { name: '并发请求数' });
    expect((concurrency as HTMLInputElement).value).toBe(String(defaultSettings().scan.concurrency));
    fireEvent.change(concurrency, { target: { value: '8' } });
    await waitFor(() => expect(store.getState().settings.scan.concurrency).toBe(8));
  });
});

describe('报告即时修剪（v2 R6d）', () => {
  it('删除书签后报告对应条目即时移除', async () => {
    await store.getState().init();
    const victim = store.getState().flat[0];
    await cache.set(CACHE_PREFIX.report + 'scan-live', {
      id: 'scan-live',
      startedAt: Date.now(),
      finishedAt: Date.now(),
      total: 1,
      checked: 1,
      deadLinks: [
        {
          bookmark: victim,
          health: { canonicalUrl: victim.url, status: 'dead', httpStatus: 404, checkedAt: Date.now() },
        },
      ],
      blocked: [],
      errors: [],
      duplicates: [],
      emptyFolders: [],
      cursor: 1,
      cancelled: false,
    });

    const requests: ConfirmRequest[] = [];
    render(<CleanerView requestConfirm={(request) => requests.push(request)} onHealthChanged={() => {}} />);
    await waitFor(() => expect(screen.getByText(victim.title)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /清理全部 1 条/ }));
    await act(async () => {
      await requests[0].onConfirm();
    });
    await waitFor(() => expect(screen.queryByText(victim.title)).not.toBeInTheDocument());
  });
});

describe('清理报告一致性（v3 S6）', () => {
  // f-empty 的子节点由用例决定：空数组＝扫描时为空，放入书签＝扫描后新增内容
  function tree(emptyChildren: BookmarkNode[] = []): BookmarkNode[] {
    return [
      {
        id: '0',
        title: '',
        children: [
          {
            id: '1',
            title: '书签栏',
            parentId: '0',
            children: [
              {
                id: 'f-dup',
                title: '工作',
                parentId: '1',
                children: [
                  { id: 'd1', title: '项目看板', url: 'https://kanban.example.com/', parentId: 'f-dup', dateAdded: 1000 },
                  { id: 'd2', title: '项目看板副本', url: 'https://kanban.example.com/?utm_source=x', parentId: 'f-dup', dateAdded: 2000 },
                  { id: 'd3', title: '项目看板三', url: 'https://kanban.example.com/', parentId: 'f-dup', dateAdded: 3000 },
                ],
              },
              { id: 'f-empty', title: '空目录', parentId: '1', children: emptyChildren },
              { id: 'f-empty2', title: '另一个空目录', parentId: '1', children: [] },
            ],
          },
        ],
      },
    ];
  }

  const EMPTY_REF = { id: 'f-empty', title: '空目录', path: ['书签栏', '空目录'] };
  const EMPTY_REF2 = { id: 'f-empty2', title: '另一个空目录', path: ['书签栏', '另一个空目录'] };
  const ADDED: BookmarkNode = { id: 'new', title: '扫描后新增', url: 'https://new.example.com/', parentId: 'f-empty', dateAdded: 9000 };

  async function setup(emptyChildren: BookmarkNode[], over: Partial<ScanReport>) {
    setBackend(createDemoBackend(tree(emptyChildren)));
    await store.getState().init();
    await seedReport({ deadLinks: [], blocked: [], errors: [], duplicates: [], emptyFolders: [], ...over });
    const requests: ConfirmRequest[] = [];
    render(<CleanerView requestConfirm={(request) => requests.push(request)} onHealthChanged={() => {}} />);
    await waitFor(() => expect(screen.getByRole('tab', { name: /空文件夹/ })).toBeInTheDocument());
    return requests;
  }

  function openTab(name: RegExp) {
    fireEvent.click(screen.getByRole('tab', { name }));
  }

  it('keepId 被删后由最早存活项接替，合并重复不再删光整组', async () => {
    setBackend(createDemoBackend(tree()));
    await store.getState().init();
    const items = ['d1', 'd2', 'd3'].map((id) => store.getState().flat.find((item) => item.id === id)!);
    await seedReport({
      deadLinks: [deadLink(items[0], 'dead', 404)],
      duplicates: [{ key: 'https://kanban.example.com/', reason: 'url', items, keepId: 'd1', similarity: 1 }],
      emptyFolders: [],
    });
    const requests: ConfirmRequest[] = [];
    render(<CleanerView requestConfirm={(request) => requests.push(request)} onHealthChanged={() => {}} />);
    await waitFor(() => expect(screen.getByText('项目看板')).toBeInTheDocument());

    // 先清死链：被删的 d1 正是重复组的 keepId
    fireEvent.click(screen.getByRole('button', { name: /清理全部 1 条/ }));
    await act(async () => {
      await requests[0].onConfirm();
    });

    openTab(/重复书签/);
    await waitFor(() => expect(screen.getByRole('button', { name: /保留最早，删除其余 1 条/ })).toBeInTheDocument());
    expect(screen.queryByText('项目看板')).not.toBeInTheDocument();
    expect(screen.getByText('项目看板副本')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /保留最早，删除其余 1 条/ }));
    const merge = requests.at(-1)!;
    expect(merge.title).toBe('删除 1 项');
    expect(merge.items).toHaveLength(2);
    expect(merge.items![0]).toMatchObject({ title: '保留：项目看板副本', tone: 'info' });
    expect(merge.items![1].title).toBe('项目看板三');
  });

  it('空文件夹清理后报告条目与计数同步移除', async () => {
    const requests = await setup([], { emptyFolders: [EMPTY_REF] });
    openTab(/空文件夹/);
    expect(screen.getByText('共 1 个，包含其嵌套子文件夹')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '一键清理' }));
    await act(async () => {
      await requests[0].onConfirm();
    });

    await waitFor(() => expect(screen.getByText('没有空文件夹')).toBeInTheDocument());
    expect(screen.queryByText('书签栏 / 空目录')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '一键清理' })).not.toBeInTheDocument();
  });

  it('扫描后文件夹已非空时一键清理不删除它并给出提示', async () => {
    const requests = await setup([ADDED], { emptyFolders: [EMPTY_REF] });
    openTab(/空文件夹/);

    fireEvent.click(screen.getByRole('button', { name: '一键清理' }));

    expect(requests).toHaveLength(0);
    expect(store.getState().flat.some((item) => item.id === 'new')).toBe(true);
    await waitFor(() => expect(store.getState().toasts.at(-1)?.message).toContain('已不再为空'));
  });

  it('混合场景只清理仍为空的文件夹，非空项跳过并提示', async () => {
    const requests = await setup([ADDED], { emptyFolders: [EMPTY_REF, EMPTY_REF2] });
    openTab(/空文件夹/);

    fireEvent.click(screen.getByRole('button', { name: '一键清理' }));
    expect(requests).toHaveLength(1);
    expect(requests[0].title).toBe('删除 1 项');
    expect(requests[0].items![0].title).toBe('书签栏 / 另一个空目录');

    await act(async () => {
      await requests[0].onConfirm();
    });

    await waitFor(() => expect(screen.queryByText('书签栏 / 另一个空目录')).not.toBeInTheDocument());
    expect(store.getState().folders.some((folder) => folder.id === 'f-empty')).toBe(true);
    expect(store.getState().flat.some((item) => item.id === 'new')).toBe(true);
    expect(store.getState().toasts.some((toast) => toast.message.includes('已不再为空'))).toBe(true);
  });

  it('单个删除按钮同样复检空态', async () => {
    const requests = await setup([ADDED], { emptyFolders: [EMPTY_REF] });
    openTab(/空文件夹/);

    fireEvent.click(screen.getByRole('button', { name: '删除空文件夹 空目录' }));

    expect(requests).toHaveLength(0);
    await waitFor(() => expect(store.getState().toasts.at(-1)?.message).toContain('已不再为空'));
  });
});

describe('清空历史报告的失败可见性（v3 S9）', () => {
  function Harness() {
    const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
    return (
      <>
        <CleanerView requestConfirm={setConfirm} onHealthChanged={() => {}} />
        <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
      </>
    );
  }

  it('底层存储抛错时弹出 danger 提示，报告列表保持不变', async () => {
    await seedReport();
    render(<Harness />);
    await waitFor(() => expect(screen.getByText('已下线文档')).toBeInTheDocument());

    vi.spyOn(cache, 'clear').mockRejectedValue(new Error('IndexedDB 不可用'));
    fireEvent.click(screen.getByLabelText('清空历史报告'));
    // 走真实 ConfirmDialog：它的 .catch(() => {}) 会吞掉异常，错误必须由调用方自己toast
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '清空' }));
    });

    await waitFor(() =>
      expect(store.getState().toasts.some((toast) => toast.tone === 'danger' && toast.message === 'IndexedDB 不可用')).toBe(true),
    );
    expect(screen.getByText('已下线文档')).toBeInTheDocument();
    expect(screen.getByLabelText('清空历史报告')).toBeEnabled();
    expect(await cache.get(CACHE_PREFIX.report + 'scan-1')).toBeDefined();
  });
});

describe('检测流程与权限分支（v3 S12）', () => {
  function messages(): string[] {
    return store.getState().toasts.map((toast) => toast.message);
  }

  function finished(over: Partial<ScanReport> = {}): ScanReport {
    return {
      id: 'scan-new',
      startedAt: Date.now(),
      finishedAt: Date.now(),
      total: 4,
      checked: 4,
      deadLinks: [],
      blocked: [],
      errors: [],
      duplicates: [],
      emptyFolders: [],
      cursor: 4,
      cancelled: false,
      ...over,
    };
  }

  async function mount() {
    await store.getState().init();
    render(<CleanerView requestConfirm={() => {}} onHealthChanged={() => {}} />);
    await act(async () => {});
  }

  it('权限查询失败时按未授予展示授权面板', async () => {
    vi.spyOn(getBackend(), 'hasHostPermission').mockRejectedValue(new Error('权限接口不可用'));
    await mount();
    expect(await screen.findByText('需要网站访问权限')).toBeInTheDocument();
  });

  it('授权成功与被关闭分别给出对应提示', async () => {
    vi.spyOn(getBackend(), 'hasHostPermission').mockResolvedValue(false);
    const request = vi.spyOn(getBackend(), 'requestHostPermission').mockResolvedValue(false);
    await mount();

    fireEvent.click(await screen.findByRole('button', { name: '授予访问权限' }));
    await waitFor(() => expect(messages()).toContain('未授权，重复检测与空文件夹清理仍可使用'));
    expect(screen.getByText('需要网站访问权限')).toBeInTheDocument();

    request.mockResolvedValue(true);
    fireEvent.click(screen.getByRole('button', { name: '授予访问权限' }));
    await waitFor(() => expect(messages()).toContain('已授权，可以开始检测'));
    expect(screen.queryByText('需要网站访问权限')).not.toBeInTheDocument();
  });

  it('检测完成给出统计提示，结束后按钮恢复可再次发起', async () => {
    await seedReport();
    const scan = vi.spyOn(scanModule, 'runScan').mockResolvedValue(finished());
    await mount();

    fireEvent.click(screen.getByRole('button', { name: /开始全面检测/ }));
    await waitFor(() =>
      expect(messages()).toContain('检测完成：0 条失效、0 组重复、0 个空文件夹'),
    );
    expect(scan).toHaveBeenCalledTimes(1);
    expect(scan.mock.calls[0][0].reportId).toBeUndefined();

    const again = await screen.findByRole('button', { name: /开始全面检测/ });
    expect(again).toBeEnabled();
    fireEvent.click(again);
    await waitFor(() => expect(scan).toHaveBeenCalledTimes(2));
  });

  it('检测失败时分别透出错误消息与通用文案', async () => {
    await seedReport();
    const scan = vi.spyOn(scanModule, 'runScan').mockRejectedValueOnce(new Error('网络栈崩溃'));
    await mount();

    fireEvent.click(screen.getByRole('button', { name: /开始全面检测/ }));
    await waitFor(() => expect(messages()).toContain('网络栈崩溃'));

    scan.mockRejectedValueOnce('未知故障');
    fireEvent.click(await screen.findByRole('button', { name: /开始全面检测/ }));
    await waitFor(() => expect(messages()).toContain('检测失败'));
  });

  it('暂停检测中止信号并给出可继续提示', async () => {
    await seedReport();
    let captured: AbortSignal | undefined;
    let finish!: (report: ScanReport) => void;
    const gate = new Promise<ScanReport>((resolve) => {
      finish = resolve;
    });
    vi.spyOn(scanModule, 'runScan').mockImplementation((options) => {
      captured = options.signal;
      return gate;
    });
    await mount();

    fireEvent.click(screen.getByRole('button', { name: /开始全面检测/ }));
    fireEvent.click(await screen.findByRole('button', { name: /暂停检测/ }));
    expect(captured?.aborted).toBe(true);

    await act(async () => {
      finish(finished({ cancelled: true, checked: 2, total: 4, finishedAt: undefined }));
    });
    await waitFor(() => expect(messages()).toContain('已暂停，完成 2/4，可随时继续'));
  });

  it('未完成报告提供继续上次入口，并带上原 reportId', async () => {
    await seedReport({ finishedAt: undefined, checked: 2, total: 4, cancelled: true });
    const scan = vi.spyOn(scanModule, 'runScan').mockResolvedValue(finished());
    await mount();

    fireEvent.click(await screen.findByRole('button', { name: /继续上次（2\/4）/ }));
    await waitFor(() => expect(scan).toHaveBeenCalledTimes(1));
    expect(scan.mock.calls[0][0].reportId).toBe('scan-1');
  });

  it('没有书签时开始检测按钮禁用', async () => {
    await mount();
    await act(async () => {
      store.setState({ flat: [] });
    });
    // 无报告时侧栏与主区各有一个入口，两者都必须禁用
    const buttons = screen.getAllByRole('button', { name: /开始全面检测/ });
    expect(buttons.length).toBeGreaterThan(1);
    for (const button of buttons) expect(button).toBeDisabled();
  });
});
