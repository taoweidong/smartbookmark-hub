import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { store } from '@/core/store';
import { collectFolders } from '@/core/bookmarks';
import { defaultSettings } from '@/core/settings';
import { getBackend } from '@/core/backend';
import { canonicalUrl } from '@/core/url';
import type { BookmarkNode, FlatBookmark } from '@/core/types';
import { BackgroundLayer } from './BackgroundLayer';
import { Dashboard } from './Dashboard';

function seedTree(): BookmarkNode[] {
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
                { id: 'b1', title: '项目看板', url: 'https://kanban.example.com/', parentId: 'f1', dateAdded: 1700000001000 },
                { id: 'b2', title: '周报文档', url: 'https://docs.example.com/', parentId: 'f1', dateAdded: 1700000002000 },
              ],
            },
          ],
        },
      ],
    },
  ];
}

function seedStore(
  over: {
    folderIds?: string[];
    perFolder?: number;
    sort?: 'default' | 'recent' | 'title' | 'host';
    cardSize?: 'sm' | 'md' | 'lg';
    layout?: 'grid' | 'list';
    tags?: Record<string, string[]>;
  } = {},
) {
  const tree = seedTree();
  store.setState({
    tree,
    folders: collectFolders(tree),
    flat: [
      { id: 'b1', title: '项目看板', url: 'https://kanban.example.com/', parentId: 'f1', folderPath: ['书签栏', '工作'], dateAdded: 1700000001000 },
      { id: 'b2', title: '周报文档', url: 'https://docs.example.com/', parentId: 'f1', folderPath: ['书签栏', '工作'], dateAdded: 1700000002000 },
    ],
    totalCount: 2,
    loading: false,
    error: null,
    settings: {
      ...defaultSettings(),
      tags: over.tags ?? {},
      dashboard: {
        ...defaultSettings().dashboard,
        perFolder: over.perFolder ?? 8,
        sort: over.sort ?? defaultSettings().dashboard.sort,
        cardSize: over.cardSize ?? defaultSettings().dashboard.cardSize,
        layout: over.layout ?? defaultSettings().dashboard.layout,
        tabs: [{ id: 'tab-default', name: '常用', folderIds: over.folderIds ?? [] }],
        activeTabId: 'tab-default',
      },
    },
  });
}

describe('Dashboard', () => {
  it('未选文件夹时渲染引导和选择按钮', () => {
    seedStore();
    const onPickFolders = vi.fn();
    render(<Dashboard folderIds={[]} health={new Map()} onPickFolders={onPickFolders} onEdit={() => {}} />);

    expect(screen.getByText('这个页签还没有选择文件夹')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /选择文件夹/ }));
    expect(onPickFolders).toHaveBeenCalledTimes(1);
  });

  it('loading 时渲染骨架屏', () => {
    seedStore();
    store.setState({ loading: true });
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);
    expect(screen.queryByText('工作')).not.toBeInTheDocument();
    expect(document.querySelector('.skeleton')).not.toBeNull();
  });

  it('勾选文件夹后按分区渲染卡片', () => {
    seedStore({ folderIds: ['f1'] });
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);

    expect(screen.getByRole('heading', { name: '工作' })).toBeInTheDocument();
    expect(screen.getByLabelText('打开 项目看板')).toBeInTheDocument();
    expect(screen.getByLabelText('打开 周报文档')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /批量打开/ })).toBeInTheDocument();
  });

  it('超过每组上限时折叠，点击展开全部', () => {
    seedStore({ folderIds: ['f1'], perFolder: 1 });
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);

    expect(screen.getByLabelText('打开 项目看板')).toBeInTheDocument();
    expect(screen.queryByLabelText('打开 周报文档')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /显示全部 2 条/ }));
    expect(screen.getByLabelText('打开 周报文档')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /收起/ })).toBeInTheDocument();
  });

  it('选中的文件夹被移除后不渲染对应分区', () => {
    seedStore({ folderIds: ['f1'] });
    render(<Dashboard folderIds={['f-missing']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);
    expect(screen.getByText('这个页签还没有选择文件夹')).toBeInTheDocument();
  });
});

describe('Dashboard 排序 / 布局 / 批量打开 / 健康透传 / 滚动联动（v3 残留 #2）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** 卡片容器的可访问名是「打开 标题」，操作按钮是「在新标签页打开 标题」，用前缀区分取容器顺序 */
  const cardOrder = () =>
    screen.getAllByRole('button', { name: /^打开 / }).map((btn) => btn.getAttribute('aria-label')!.slice('打开 '.length));

  function seedSortTree(): BookmarkNode[] {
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
                title: '排序夹',
                parentId: '1',
                children: [
                  { id: 'b1', title: 'gamma', url: 'https://zzz.example.com/', parentId: 'f1', dateAdded: 3000 },
                  { id: 'b2', title: 'alpha', url: 'https://mmm.example.com/', parentId: 'f1', dateAdded: 1000 },
                  { id: 'b3', title: 'beta', url: 'https://aaa.example.com/', parentId: 'f1', dateAdded: 2000 },
                ],
              },
            ],
          },
        ],
      },
    ];
  }

  function seedSortStore(sort: 'default' | 'recent' | 'title' | 'host') {
    const tree = seedSortTree();
    store.setState({
      tree,
      folders: collectFolders(tree),
      flat: [],
      totalCount: 3,
      loading: false,
      error: null,
      settings: {
        ...defaultSettings(),
        dashboard: {
          ...defaultSettings().dashboard,
          perFolder: 8,
          sort,
          tabs: [{ id: 'tab-default', name: '常用', folderIds: ['f1'] }],
          activeTabId: 'tab-default',
        },
      },
    });
  }

  it('recent 按添加时间倒序', () => {
    seedSortStore('recent');
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);
    expect(cardOrder()).toEqual(['gamma', 'beta', 'alpha']);
  });

  it('title 按标题字典序', () => {
    seedSortStore('title');
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);
    expect(cardOrder()).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('host 按 host 字典序', () => {
    seedSortStore('host');
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);
    expect(cardOrder()).toEqual(['beta', 'alpha', 'gamma']);
  });

  it('grid 布局按卡片尺寸给 minmax，list 布局单列', () => {
    seedStore({ folderIds: ['f1'], cardSize: 'sm' });
    const { unmount } = render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);
    const grid = () => document.querySelector('.grid.gap-2\\.5') as HTMLElement;
    expect(grid().style.gridTemplateColumns).toBe('repeat(auto-fill, minmax(176px, 1fr))');
    unmount();

    seedStore({ folderIds: ['f1'], cardSize: 'lg' });
    // 每次渲染各自的 unmount：复用上一次的只会对已卸载的根再卸一次，组件仍挂着，
    // 下一步 seedStore 改 store 时就会在 act 之外触发更新
    const large = render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);
    expect(grid().style.gridTemplateColumns).toBe('repeat(auto-fill, minmax(288px, 1fr))');
    large.unmount();

    seedStore({ folderIds: ['f1'], layout: 'list' });
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);
    expect(grid().style.gridTemplateColumns).toBe('1fr');
  });

  it('空文件夹分区显示空态提示且批量打开禁用', () => {
    const tree = seedTree();
    tree[0].children![0].children![0].children = [];
    store.setState({
      tree,
      folders: collectFolders(tree),
      flat: [],
      totalCount: 0,
      loading: false,
      error: null,
    });
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);
    expect(screen.getByText('这个文件夹是空的，可在管理台里添加书签或取消勾选。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /批量打开/ })).toBeDisabled();
  });

  it('批量打开走统一打开入口，提示数量为实际条数', async () => {
    seedStore({ folderIds: ['f1'] });
    const openUrl = vi.spyOn(getBackend(), 'openUrl').mockResolvedValue(undefined);
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /批量打开/ }));
    });
    expect(openUrl).toHaveBeenCalledTimes(2);
    expect(openUrl.mock.calls.map(([url]) => url)).toEqual(['https://kanban.example.com/', 'https://docs.example.com/']);
    expect(store.getState().toasts.some((toast) => toast.message === '已在新标签页打开 2 个链接')).toBe(true);
  });

  it('超过 10 条时批量打开只开前 10 条', async () => {
    const tree = seedTree();
    const folder = tree[0].children![0].children![0];
    folder.children = Array.from({ length: 12 }, (_, index) => ({
      id: `bulk${index}`,
      title: `页${index}`,
      url: `https://bulk${index}.example.com/`,
      parentId: 'f1',
      dateAdded: 1700000000000 + index,
    }));
    store.setState({ tree, folders: collectFolders(tree), flat: [], totalCount: 12, loading: false, error: null });
    const openUrl = vi.spyOn(getBackend(), 'openUrl').mockResolvedValue(undefined);
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /批量打开/ }));
    });
    expect(openUrl).toHaveBeenCalledTimes(10);
    expect(store.getState().toasts.some((toast) => toast.message === '已在新标签页打开 10 个链接')).toBe(true);
  });

  it('卡片打开与标签/健康状态透传', async () => {
    seedStore({ folderIds: ['f1'], tags: { b1: ['工作'] } });
    const openUrl = vi.spyOn(getBackend(), 'openUrl').mockResolvedValue(undefined);
    const health = new Map([
      [canonicalUrl('https://kanban.example.com/'), { canonicalUrl: canonicalUrl('https://kanban.example.com/'), status: 'dead' as const, checkedAt: Date.now() }],
    ]);
    render(<Dashboard folderIds={['f1']} health={health} onPickFolders={() => {}} onEdit={() => {}} />);
    // 标签徽章是 .font-semibold，避免与分区标题/侧栏项重名
    expect(screen.getByText('工作', { selector: '.font-semibold' })).toBeInTheDocument();
    expect(screen.getByLabelText('链接失效')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByLabelText('打开 项目看板'));
    });
    expect(openUrl).toHaveBeenCalledWith('https://kanban.example.com/', 'newTab');
  });

  it('滚动联动：IO 命中首个可见分区激活侧栏，无可见分区时保持不变', () => {
    seedStore({ folderIds: ['f1'] });
    let ioCallback: ((entries: { isIntersecting: boolean; boundingClientRect: { top: number }; target: Element }[]) => void) | null = null;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: typeof ioCallback) {
          ioCallback = callback;
        }
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);

    const railItem = () => {
      const nav = screen.getByRole('navigation', { name: '页签内的文件夹' });
      return within(nav).getByText('工作').closest('button')!;
    };
    const section = document.querySelector('[data-folder-section]')!;

    act(() => {
      ioCallback!([{ isIntersecting: true, boundingClientRect: { top: 10 }, target: section }]);
    });
    expect(railItem().getAttribute('data-active')).toBe('true');

    act(() => {
      ioCallback!([{ isIntersecting: false, boundingClientRect: { top: 10 }, target: section }]);
    });
    expect(railItem().getAttribute('data-active')).toBe('true');
  });

  it('点击侧栏项滚动到分区并激活', () => {
    seedStore({ folderIds: ['f1'] });
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);
    const nav = screen.getByRole('navigation', { name: '页签内的文件夹' });
    const item = within(nav).getByText('工作').closest('button')!;
    fireEvent.click(item);
    expect(item.getAttribute('data-active')).toBe('true');
    expect(document.getElementById('folder-f1')).not.toBeNull();
  });
});

describe('Dashboard 常用网站组接线', () => {
  const SITES = { tabId: 'tab-default', groups: [{ id: 'g1', name: '常用站点', bookmarkIds: ['b2'] }], onManage: vi.fn() };

  it('网站组分区渲染在文件夹分区之上', () => {
    seedStore({ folderIds: ['f1'] });
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} sites={SITES} />);

    const headings = screen.getAllByRole('heading', { level: 2 }).map((node) => node.textContent);
    expect(headings).toEqual(['常用站点', '工作']);
    expect(within(screen.getByRole('region', { name: '常用站点' })).getByLabelText('打开 周报文档')).toBeInTheDocument();
  });

  it('只有网站组、未选文件夹时不显示空态，也不渲染文件夹导航', () => {
    seedStore();
    render(<Dashboard folderIds={[]} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} sites={SITES} />);

    expect(screen.queryByText('这个页签还没有选择文件夹')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: '页签内的文件夹' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '常用站点' })).toBeInTheDocument();
    expect(screen.getByLabelText('打开 周报文档')).toBeInTheDocument();
  });

  it('空态同时提供「选择文件夹」与「新建常用网站组」两个入口', () => {
    seedStore();
    const onPickFolders = vi.fn();
    const onManage = vi.fn();
    render(
      <Dashboard folderIds={[]} health={new Map()} onPickFolders={onPickFolders} onEdit={() => {}} sites={{ ...SITES, groups: [], onManage }} />,
    );

    expect(screen.getByText('这个页签还没有选择文件夹')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /选择文件夹/ }));
    expect(onPickFolders).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '新建常用网站组' }));
    expect(onManage).toHaveBeenCalledWith();
  });

  it('不传 sites 时保持原行为：空态只有「选择文件夹」', () => {
    seedStore();
    render(<Dashboard folderIds={[]} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} />);

    expect(screen.getByText('这个页签还没有选择文件夹')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '新建常用网站组' })).not.toBeInTheDocument();
  });

  it('传入 onMark 时文件夹卡片出现「加入常用组」并回调该书签', () => {
    seedStore({ folderIds: ['f1'] });
    const onMark = vi.fn<(bookmark: FlatBookmark) => void>();
    render(<Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} onMark={onMark} />);

    fireEvent.click(screen.getByRole('button', { name: '加入常用组 项目看板' }));

    expect(onMark).toHaveBeenCalledWith(expect.objectContaining({ id: 'b1' }));
  });

  it('已在网站组里的书签，卡片星标显示为已加入', () => {
    seedStore({ folderIds: ['f1'] });
    // SITES 的分组里只有 b2（周报文档）
    render(
      <Dashboard folderIds={['f1']} health={new Map()} onPickFolders={() => {}} onEdit={() => {}} onMark={() => {}} sites={SITES} />,
    );

    expect(screen.getByRole('button', { name: '加入常用组 周报文档' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '加入常用组 项目看板' })).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('makeTab', () => {
  it('创建带空文件夹列表的新页签', async () => {
    const { makeTab } = await import('./TabStrip');
    const tab = makeTab('娱乐');
    expect(tab.name).toBe('娱乐');
    expect(tab.folderIds).toEqual([]);
    expect(tab.id).toMatch(/^tab_/);
  });
});

describe('BackgroundLayer', () => {
  it('solid 背景渲染自定义颜色，未选颜色时不渲染', () => {
    const base = defaultSettings();
    act(() => {
      store.setState({ settings: { ...base, dashboard: { ...base.dashboard, background: { type: 'solid', value: '#223355' } } } });
    });
    const { rerender } = render(<BackgroundLayer />);
    const layer = document.querySelector('div.fixed.inset-0.z-0') as HTMLElement | null;
    expect(layer?.style.background).toContain('rgb(34, 51, 85)'); // #223355

    act(() => {
      store.setState({ settings: { ...base, dashboard: { ...base.dashboard, background: { type: 'solid', value: '' } } } });
    });
    rerender(<BackgroundLayer />);
    expect(document.querySelector('div.fixed.inset-0.z-0')).toBeNull();
  });

  it('aurora 背景渲染极光层', () => {
    const base = defaultSettings();
    store.setState({ settings: { ...base, dashboard: { ...base.dashboard, background: { type: 'aurora', value: '' } } } });
    render(<BackgroundLayer />);
    expect(document.querySelector('.aurora-layer')).not.toBeNull();
  });
});
