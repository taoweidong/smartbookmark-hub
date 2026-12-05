import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBackend, setBackend } from '@/core/backend';
import type { DashboardTab, LinkHealth } from '@/core/types';
import { store } from '@/core/store';
import { collectFolders, findNode, flattenTree } from '@/core/bookmarks';
import { createDemoBackend } from '@/core/demoBackend';
import { defaultSettings, loadSettings, saveSettings } from '@/core/settings';
import { purgeAll } from '@/core/trash';
import type { EditorTarget } from '@/ui/components/BookmarkEditor';
import type { ConfirmRequest } from '@/ui/components/Modal';
import { DRAG_MIME } from '@/ui/components/TreeView';

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number; estimateSize: () => number }) => ({
    getTotalSize: () => opts.count * opts.estimateSize(),
    getVirtualItems: () =>
      Array.from({ length: opts.count }, (_, index) => ({
        index,
        start: index * opts.estimateSize(),
        size: opts.estimateSize(),
        key: index,
      })),
    measure: () => {},
    measureElement: () => {},
    scrollToIndex: () => {},
    scrollToOffset: () => {},
  }),
}));

const { BookmarksView } = await import('./BookmarksView');

function seedStore() {
  const tree = [
    {
      id: '0',
      title: '根',
      children: [
        {
          id: '1',
          title: '书签栏',
          children: [
            {
              id: 'f1',
              title: '工作',
              parentId: '1',
              children: [
                { id: 'b1', title: '项目看板', url: 'https://kanban.example.com/', parentId: 'f1', dateAdded: 1700000001000 },
                { id: 'b2', title: '已下线文档', url: 'https://gone.example.com/', parentId: 'f1', dateAdded: 1700000002000 },
              ],
            },
          ],
        },
      ],
    },
  ];
  store.setState({
    tree,
    folders: collectFolders(tree),
    flat: flattenTree(tree),
    totalCount: 2,
    loading: false,
    settings: defaultSettings(),
  });
}

describe('BookmarksView', () => {
  beforeEach(() => {
    seedStore();
  });

  const renderView = (health: Map<string, LinkHealth> = new Map()) => {
    const onEdit = vi.fn<(target: EditorTarget) => void>();
    const requestConfirm = vi.fn<(request: ConfirmRequest) => void>();
    render(<BookmarksView health={health} onEdit={onEdit} requestConfirm={requestConfirm} />);
    return { onEdit, requestConfirm };
  };

  it('渲染文件夹树与书签行', () => {
    renderView();
    expect(screen.getByRole('tree', { name: '书签文件夹' })).toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: /书签栏/ })).toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: /工作/ })).toBeInTheDocument();
    expect(screen.getByText('项目看板')).toBeInTheDocument();
    expect(screen.getByText('已下线文档')).toBeInTheDocument();
    expect(screen.getByText(/共 2 条/)).toBeInTheDocument();
  });

  it('筛选框按标题过滤行', () => {
    renderView();
    fireEvent.change(screen.getByLabelText('筛选书签'), { target: { value: '看板' } });
    expect(screen.getByText('项目看板')).toBeInTheDocument();
    expect(screen.queryByText('已下线文档')).not.toBeInTheDocument();
  });

  it('按链接状态过滤：只显示已失效', () => {
    const health = new Map<string, LinkHealth>([
      ['https://gone.example.com/', { canonicalUrl: 'https://gone.example.com/', status: 'dead', httpStatus: 404, checkedAt: Date.now() }],
    ]);
    renderView(health);
    fireEvent.change(screen.getByLabelText('链接状态筛选'), { target: { value: 'dead' } });
    expect(screen.getByText('已下线文档')).toBeInTheDocument();
    expect(screen.queryByText('项目看板')).not.toBeInTheDocument();
  });

  it('新建书签触发编辑器，新建文件夹走后端创建', async () => {
    const create = vi.spyOn(getBackend(), 'create');
    const { onEdit } = renderView();

    fireEvent.click(screen.getAllByRole('button', { name: /新建书签/ })[0]);
    expect(onEdit).toHaveBeenCalledWith({ mode: 'create', parentId: '1' });

    fireEvent.click(screen.getByLabelText('新建文件夹'));
    fireEvent.change(screen.getByLabelText('文件夹名称'), { target: { value: '设计参考' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ parentId: '1', title: '设计参考' }));
    await waitFor(() =>
      expect(store.getState().toasts.some((toast) => toast.message === '已新建文件夹')).toBe(true),
    );
  });

  it('全选后批量删除弹出确认框', () => {
    const { requestConfirm } = renderView();
    fireEvent.click(screen.getByRole('button', { name: /全选/ }));
    expect(store.getState().selectedIds).toEqual(['b1', 'b2']);
    expect(screen.getByText('已选 2 项')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    expect(requestConfirm.mock.calls[0][0].title).toBe('删除 2 项');
  });

  it('勾选单个行进入选择集', () => {
    renderView();
    fireEvent.click(screen.getByLabelText('选择 项目看板'));
    expect(store.getState().selectedIds).toEqual(['b1']);
  });

  it('键盘 Space 合成的选择事件同样进入选择集（受控 checkbox 无空 onChange）', async () => {
    const user = userEvent.setup();
    renderView();
    (screen.getByLabelText('选择 项目看板') as HTMLInputElement).focus();
    await user.keyboard(' ');
    expect(store.getState().selectedIds).toEqual(['b1']);
  });
});

describe('选择范围一致性（v2 R5.3）', () => {
  it('切换文件夹后清空选择，移动范围与可见行一致', () => {
    seedStore();
    render(<BookmarksView health={new Map()} onEdit={() => {}} requestConfirm={() => {}} />);

    fireEvent.click(screen.getByLabelText('选择 项目看板'));
    expect(store.getState().selectedIds).toEqual(['b1']);

    fireEvent.click(screen.getByRole('treeitem', { name: /工作/ }));
    expect(store.getState().selectedIds).toEqual([]);
  });
});

describe('批量作用域与移动目标（v3 S7）', () => {
  function backendTree() {
    return [
      {
        id: '0',
        title: '根',
        children: [
          {
            id: '1',
            title: '书签栏',
            children: [
              {
                id: 'f1',
                title: '工作',
                parentId: '1',
                children: [
                  { id: 'f-sub', title: '子目录', parentId: 'f1', children: [] },
                  { id: 'b1', title: '项目看板', url: 'https://kanban.example.com/', parentId: 'f1', dateAdded: 1700000001000 },
                  { id: 'b2', title: '已下线文档', url: 'https://gone.example.com/', parentId: 'f1', dateAdded: 1700000002000 },
                ],
              },
              { id: 'f2', title: '归档', parentId: '1', children: [] },
            ],
          },
        ],
      },
    ];
  }

  async function setup() {
    setBackend(createDemoBackend(backendTree()));
    await store.getState().init();
    const requestConfirm = vi.fn<(request: ConfirmRequest) => void>();
    const view = render(<BookmarksView health={new Map()} onEdit={() => {}} requestConfirm={requestConfirm} />);
    await waitFor(() => expect(screen.getByText('项目看板')).toBeInTheDocument());
    return { requestConfirm, view };
  }

  const rowOf = (title: string) => screen.getByLabelText(`选择 ${title}`).parentElement!;
  const selectAll = () => fireEvent.click(screen.getByRole('button', { name: /全选/ }));

  it('改关键词筛选后选择集立即失效', async () => {
    await setup();
    selectAll();
    expect(store.getState().selectedIds).toEqual(['b1', 'b2']);

    fireEvent.change(screen.getByLabelText('筛选书签'), { target: { value: '看板' } });

    await waitFor(() => expect(store.getState().selectedIds).toEqual([]));
    expect(screen.queryByText(/已选 \d+ 项/)).not.toBeInTheDocument();
  });

  it('改状态筛选与递归开关后选择集同样失效', async () => {
    await setup();
    selectAll();
    fireEvent.change(screen.getByLabelText('链接状态筛选'), { target: { value: 'dead' } });
    await waitFor(() => expect(store.getState().selectedIds).toEqual([]));

    selectAll();
    fireEvent.click(screen.getByRole('button', { name: '含子文件夹' }));
    await waitFor(() => expect(store.getState().selectedIds).toEqual([]));
  });

  it('健康数据刷新使行减少时，横幅与批量操作都只作用于可见行', async () => {
    setBackend(createDemoBackend(backendTree()));
    await store.getState().init();
    const dead: LinkHealth = { canonicalUrl: 'https://gone.example.com/', status: 'dead', httpStatus: 404, checkedAt: Date.now() };
    const both = new Map<string, LinkHealth>([
      ['https://kanban.example.com/', { canonicalUrl: 'https://kanban.example.com/', status: 'dead', httpStatus: 404, checkedAt: Date.now() }],
      ['https://gone.example.com/', dead],
    ]);
    const requestConfirm = vi.fn<(request: ConfirmRequest) => void>();
    const { rerender } = render(<BookmarksView health={both} onEdit={() => {}} requestConfirm={requestConfirm} />);
    await waitFor(() => expect(screen.getByText('项目看板')).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('链接状态筛选'), { target: { value: 'dead' } });
    selectAll();
    expect(store.getState().selectedIds).toEqual(['b1', 'b2']);

    // 复检后 b1 恢复健康：它不再是可见行，但选择集里还留着
    rerender(<BookmarksView health={new Map([['https://gone.example.com/', dead]])} onEdit={() => {}} requestConfirm={requestConfirm} />);

    await waitFor(() => expect(screen.getByText('已选 1 项')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(requestConfirm.mock.calls.at(-1)![0].title).toBe('删除 1 项');
    expect(requestConfirm.mock.calls.at(-1)![0].items![0].title).toBe('已下线文档');
  });

  it('移动与删除作用于同一集合', async () => {
    const { requestConfirm } = await setup();
    fireEvent.click(screen.getByLabelText('选择 项目看板'));

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(requestConfirm.mock.calls.at(-1)![0].title).toBe('删除 1 项');

    const move = vi.spyOn(getBackend(), 'move');
    fireEvent.click(screen.getByRole('button', { name: /移动到…/ }));
    fireEvent.change(screen.getByLabelText('目标文件夹'), { target: { value: 'f2' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '移动' }));
    });

    await waitFor(() => expect(move).toHaveBeenCalledTimes(1));
    expect(move.mock.calls[0][0]).toBe('b1');
    expect(move.mock.calls[0][1]).toMatchObject({ parentId: 'f2' });
  });

  it('目标文件夹被删后重开移动框回退到有效文件夹', async () => {
    await setup();
    fireEvent.click(screen.getByLabelText('选择 项目看板'));
    fireEvent.click(screen.getByRole('button', { name: /移动到…/ }));
    fireEvent.change(screen.getByLabelText('目标文件夹'), { target: { value: 'f2' } });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    await act(async () => {
      await getBackend().removeTree('f2');
      await store.getState().refresh();
    });

    const move = vi.spyOn(getBackend(), 'move');
    fireEvent.click(screen.getByRole('button', { name: /移动到…/ }));
    const select = screen.getByLabelText('目标文件夹') as HTMLSelectElement;
    expect([...select.options].some((option) => option.value === select.value)).toBe(true);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '移动' }));
    });

    await waitFor(() => expect(move).toHaveBeenCalledTimes(1));
    expect(move.mock.calls[0][1]).toMatchObject({ parentId: '1' });
    expect(store.getState().toasts.at(-1)?.tone).toBe('success');
  });

  it('移动失败时保留选择集并提示错误', async () => {
    await setup();
    fireEvent.click(screen.getByLabelText('选择 项目看板'));
    vi.spyOn(getBackend(), 'move').mockRejectedValue(new Error('目标文件夹不存在'));

    fireEvent.click(screen.getByRole('button', { name: /移动到…/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '移动' }));
    });

    await waitFor(() => expect(store.getState().toasts.at(-1)?.tone).toBe('danger'));
    expect(store.getState().selectedIds).toEqual(['b1']);
    expect(screen.getByText('已选 1 项')).toBeInTheDocument();
  });

  it('拖拽到含子文件夹的行时按真实兄弟下标插入', async () => {
    await setup();
    fireEvent.click(screen.getByRole('treeitem', { name: /工作/ }));
    await waitFor(() => expect(screen.getByLabelText('选择 项目看板')).toBeInTheDocument());

    const dataTransfer = { types: [DRAG_MIME], getData: () => 'b2', setData: () => {}, effectAllowed: 'move' };
    await act(async () => {
      fireEvent.drop(rowOf('项目看板'), { dataTransfer });
    });

    await waitFor(() => expect(store.getState().toasts.at(-1)?.message).toBe('已调整位置'));
    const children = findNode(store.getState().tree, 'f1')!.children!.map((node) => node.id);
    expect(children).toEqual(['f-sub', 'b2', 'b1']);
  });

  it('同父拖拽到后面的行时不越过目标行', async () => {
    await setup();
    fireEvent.click(screen.getByRole('treeitem', { name: /工作/ }));
    await waitFor(() => expect(screen.getByLabelText('选择 项目看板')).toBeInTheDocument());

    const dataTransfer = { types: [DRAG_MIME], getData: () => 'b1', setData: () => {}, effectAllowed: 'move' };
    await act(async () => {
      fireEvent.drop(rowOf('已下线文档'), { dataTransfer });
    });

    await waitFor(() => expect(store.getState().toasts.at(-1)?.message).toBe('已调整位置'));
    expect(findNode(store.getState().tree, 'f1')!.children!.map((node) => node.id)).toEqual(['f-sub', 'b1', 'b2']);
  });
});

describe('文件夹撤销失败的可见性（v3 S11）', () => {
  it('批次已被清空时点撤销弹出 danger 提示，而不是 unhandled rejection', async () => {
    setBackend(
      createDemoBackend([
        {
          id: '0',
          title: '根',
          children: [
            {
              id: '1',
              title: '书签栏',
              parentId: '0',
              children: [
                {
                  id: 'f1',
                  title: '工作',
                  parentId: '1',
                  children: [
                    { id: 'b1', title: '项目看板', url: 'https://kanban.example.com/', parentId: 'f1', dateAdded: 1700000001000 },
                  ],
                },
              ],
            },
          ],
        },
      ]),
    );
    await store.getState().init();
    const requestConfirm = vi.fn<(request: ConfirmRequest) => void>();
    render(<BookmarksView health={new Map()} onEdit={() => {}} requestConfirm={requestConfirm} />);
    await waitFor(() => expect(screen.getByText('项目看板')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('treeitem', { name: /工作/ }));
    fireEvent.click(screen.getByRole('button', { name: '删除文件夹' }));
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    await act(async () => {
      await requestConfirm.mock.calls[0][0].onConfirm();
    });

    const toast = store.getState().toasts.find((item) => item.message === '文件夹已移入回收站');
    expect(toast?.undo).toBeTypeOf('function');

    await purgeAll();
    await act(async () => {
      toast!.undo!();
    });

    await waitFor(() =>
      expect(
        store.getState().toasts.some((item) => item.tone === 'danger' && item.message === '回收站中找不到该批次'),
      ).toBe(true),
    );
  });
});

describe('文件夹对话框与拖拽入夹（v3 S12）', () => {
  async function setup() {
    setBackend(
      createDemoBackend([
        {
          id: '0',
          title: '根',
          children: [
            {
              id: '1',
              title: '书签栏',
              children: [
                {
                  id: 'f1',
                  title: '工作',
                  parentId: '1',
                  children: [
                    { id: 'b1', title: '项目看板', url: 'https://kanban.example.com/', parentId: 'f1', dateAdded: 1700000001000 },
                  ],
                },
                { id: 'f2', title: '归档', parentId: '1', children: [] },
              ],
            },
          ],
        },
      ]),
    );
    await store.getState().init();
    const requestConfirm = vi.fn<(request: ConfirmRequest) => void>();
    render(<BookmarksView health={new Map()} onEdit={() => {}} requestConfirm={requestConfirm} />);
    await waitFor(() => expect(screen.getByRole('treeitem', { name: /工作/ })).toBeInTheDocument());
    return requestConfirm;
  }

  function messages(): string[] {
    return store.getState().toasts.map((toast) => toast.message);
  }

  it('重命名对话框预填当前名，保存后树与后端同步', async () => {
    await setup();
    fireEvent.click(screen.getByRole('treeitem', { name: /工作/ }));
    fireEvent.click(screen.getByRole('button', { name: /重命名/ }));

    const input = await screen.findByLabelText('文件夹名称');
    expect(input).toHaveValue('工作');
    expect(screen.getByRole('dialog', { name: '重命名文件夹' })).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '事业' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(messages()).toContain('已重命名'));
    expect(findNode(store.getState().tree, 'f1')?.title).toBe('事业');
    expect(screen.queryByRole('dialog', { name: '重命名文件夹' })).not.toBeInTheDocument();
  });

  it('文件夹名按 Enter 直接提交，空白名时保存禁用', async () => {
    await setup();
    fireEvent.click(screen.getByRole('button', { name: '新建文件夹' }));
    const input = await screen.findByLabelText('文件夹名称');
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();

    fireEvent.change(input, { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();

    fireEvent.change(input, { target: { value: '回车新建' } });
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(messages()).toContain('已新建文件夹'));
    expect(store.getState().flat.some((item) => item.folderPath.includes('回车新建'))).toBe(false);
    expect(collectFolders(store.getState().tree).some((folder) => folder.title === '回车新建')).toBe(true);
  });

  it('新建文件夹失败时透出错误且不留下半成品提示', async () => {
    await setup();
    vi.spyOn(getBackend(), 'create').mockRejectedValue(new Error('书签栏只读'));
    fireEvent.click(screen.getByRole('button', { name: '新建文件夹' }));
    const input = await screen.findByLabelText('文件夹名称');
    fireEvent.change(input, { target: { value: '失败夹' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(messages()).toContain('书签栏只读'));
    expect(messages()).not.toContain('已新建文件夹');
    expect(screen.queryByRole('dialog', { name: '新建文件夹' })).not.toBeInTheDocument();
  });

  it('拖拽书签到左侧文件夹触发移动', async () => {
    await setup();
    fireEvent.click(screen.getByRole('treeitem', { name: /工作/ }));
    await waitFor(() => expect(screen.getByLabelText('选择 项目看板')).toBeInTheDocument());

    const dataTransfer = { types: [DRAG_MIME], getData: () => 'b1', setData: () => {}, effectAllowed: 'move' };
    await act(async () => {
      fireEvent.drop(screen.getByRole('treeitem', { name: /归档/ }), { dataTransfer });
    });
    await waitFor(() => expect(messages()).toContain('已移动'));
    expect(findNode(store.getState().tree, 'f2')?.children?.map((node) => node.id)).toEqual(['b1']);
  });

  it('浏览器原生文件夹不可删除，普通文件夹可删除', async () => {
    const requestConfirm = await setup();
    // 默认停在书签栏（特殊文件夹）
    const remove = screen.getByTitle('浏览器原生文件夹不可删除');
    expect(remove).toBeDisabled();
    fireEvent.click(remove);
    expect(requestConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('treeitem', { name: /工作/ }));
    const enabled = await screen.findByTitle('删除文件夹');
    expect(enabled).toBeEnabled();
    fireEvent.click(enabled);
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    expect(requestConfirm.mock.calls[0][0].title).toBe('删除文件夹「工作」');
  });
});

describe('加入常用组（管理台入口）', () => {
  const GROUP_TABS = [
    { id: 'tab-1', name: '工作', folderIds: [], siteGroups: [{ id: 'g1', name: '开发', bookmarkIds: [] }] },
    { id: 'tab-2', name: '学习', folderIds: [], siteGroups: [{ id: 'g2', name: '课程', bookmarkIds: [] }] },
  ];

  async function setup(tabs: DashboardTab[] = GROUP_TABS) {
    setBackend(
      createDemoBackend([
        {
          id: '0',
          title: '根',
          children: [
            {
              id: '1',
              title: '书签栏',
              children: [
                {
                  id: 'f1',
                  title: '工作',
                  parentId: '1',
                  children: [
                    { id: 'b1', title: '项目看板', url: 'https://kanban.example.com/', parentId: 'f1', dateAdded: 1700000001000 },
                    { id: 'b2', title: '已下线文档', url: 'https://gone.example.com/', parentId: 'f1', dateAdded: 1700000002000 },
                  ],
                },
              ],
            },
          ],
        },
      ]),
    );
    await saveSettings({
      dashboard: { ...defaultSettings().dashboard, seeded: true, tabs, activeTabId: 'tab-1' },
    });
    await store.getState().init();
    render(<BookmarksView health={new Map()} onEdit={() => {}} requestConfirm={() => {}} />);
    await waitFor(() => expect(screen.getByText('项目看板')).toBeInTheDocument());
  }

  const groupsOf = async (tabId: string) =>
    (await loadSettings()).dashboard.tabs.find((tab) => tab.id === tabId)?.siteGroups ?? [];

  it('行操作的星标打开弹窗，行名带页签，加入对应页签的分组后关闭', async () => {
    await setup();

    fireEvent.click(screen.getByRole('button', { name: '加入常用组 项目看板' }));
    const dialog = screen.getByRole('dialog', { name: '加入常用组' });
    expect(within(dialog).getByText(/「项目看板」加入常用组后/)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: /^学习 › 课程，/ }));
    });

    await waitFor(async () => expect((await groupsOf('tab-2'))[0].bookmarkIds).toEqual(['b1']));
    expect((await groupsOf('tab-1'))[0].bookmarkIds).toEqual([]);
    expect(screen.queryByRole('dialog', { name: '加入常用组' })).not.toBeInTheDocument();
  });

  it('批量横幅的「加入常用组…」把所选书签一次加入，并清空选择', async () => {
    await setup();
    fireEvent.click(screen.getByRole('button', { name: /全选/ }));
    expect(screen.getByText('已选 2 项')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '加入常用组…' }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog', { name: '加入常用组' })).getByRole('button', { name: /^工作 › 开发，/ }));
    });

    await waitFor(async () => expect((await groupsOf('tab-1'))[0].bookmarkIds).toEqual(['b1', 'b2']));
    await waitFor(() => expect(store.getState().selectedIds).toEqual([]));
    expect(store.getState().toasts.at(-1)?.message).toBe('已将 2 条书签加入「开发」');
  });

  it('没有勾选任何行时不出现批量加入入口', async () => {
    await setup();
    expect(screen.queryByRole('button', { name: '加入常用组…' })).not.toBeInTheDocument();
  });

  it('已在任一常用组里的书签，行星标显示为已加入', async () => {
    // b1（项目看板）已在「开发」里
    await setup([{ ...GROUP_TABS[0], siteGroups: [{ id: 'g1', name: '开发', bookmarkIds: ['b1'] }] }, GROUP_TABS[1]]);

    expect(screen.getByRole('button', { name: '加入常用组 项目看板' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '加入常用组 已下线文档' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('加入常用组后，行上的星标立即变为已加入', async () => {
    await setup();
    fireEvent.click(screen.getByRole('button', { name: '加入常用组 已下线文档' }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog', { name: '加入常用组' })).getByRole('button', { name: /^工作 › 开发，/ }));
    });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '加入常用组 已下线文档' })).toHaveAttribute('aria-pressed', 'true'),
    );
    expect(screen.getByRole('button', { name: '加入常用组 项目看板' })).toHaveAttribute('aria-pressed', 'false');
  });
});
