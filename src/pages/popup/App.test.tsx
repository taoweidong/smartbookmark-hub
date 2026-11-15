import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBackend } from '@/core/backend';
import { demoOpened } from '@/core/demoBackend';
import { store } from '@/core/store';
import { buildEntries } from '@/core/search';
import { flattenTree } from '@/core/bookmarks';
import App from './App';

beforeEach(() => {
  window.open = vi.fn();
  const tree = [
    {
      id: '0',
      title: '根',
      children: [
        {
          id: '1',
          title: '书签栏',
          children: [
            { id: 'b1', title: '知乎', url: 'https://www.zhihu.com/', parentId: '1', dateAdded: Date.now() },
            { id: 'b2', title: '掘金', url: 'https://juejin.cn/', parentId: '1', dateAdded: Date.now() - 1000 },
          ],
        },
      ],
    },
  ];
  const flat = flattenTree(tree);
  return buildEntries(flat, {}).then((entries) => {
    store.setState({ tree, flat, entries, totalCount: flat.length, loading: false });
  });
});

describe('popup App', () => {
  it('挂载后自动聚焦搜索框', async () => {
    await act(async () => {
      render(<App />);
    });
    await waitFor(() => expect(screen.getByRole('combobox', { name: '全局搜索' })).toHaveFocus());
  });

  it('渲染三个入口按钮与底部快捷键提示', async () => {
    await act(async () => {
      render(<App />);
    });
    expect(screen.getByRole('button', { name: /收藏当前页/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /管理台/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /打开书签首页/ })).toBeInTheDocument();
    expect(screen.getByText(/Enter 新标签页打开/)).toBeInTheDocument();
  });

  it('展示最近添加的书签并按时间倒序', async () => {
    await act(async () => {
      render(<App />);
    });
    // init 会用 DemoBackend 夹具覆盖 store，这里在其完成后重新注入
    await act(async () => {
      store.setState({
        flat: [
          { id: 'b1', title: '知乎', url: 'https://www.zhihu.com/', parentId: '1', folderPath: ['书签栏'], dateAdded: Date.now() },
          { id: 'b2', title: '掘金', url: 'https://juejin.cn/', parentId: '1', folderPath: ['书签栏'], dateAdded: Date.now() - 1000 },
        ],
        loading: false,
      });
    });
    const rows = screen.getAllByText(/zhihu\.com|juejin\.cn/);
    expect(rows[0].textContent).toContain('zhihu.com');
    expect(rows[1].textContent).toContain('juejin.cn');
  });

  it('搜索书签优先于兜底项出现', async () => {
    vi.useFakeTimers();
    try {
      await act(async () => {
      render(<App />);
    });
      const input = screen.getByRole('combobox', { name: '全局搜索' });
      fireEvent.change(input, { target: { value: '知' } });
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
      const options = screen.getAllByRole('option');
      expect(options.length).toBeGreaterThan(0);
      expect(options[0].textContent).toContain('知乎');
      expect(options[options.length - 1].textContent).toContain('默认搜索引擎');
    } finally {
      vi.useRealTimers();
    }
  });

  it('收藏当前页写入书签并弹出可撤销提示', async () => {
    await act(async () => {
      render(<App />);
    });
    fireEvent.click(screen.getByRole('button', { name: /收藏当前页/ }));

    await waitFor(() => expect(screen.getByText('已收藏到书签栏')).toBeInTheDocument());
    expect(store.getState().flat.some((item) => item.url === 'https://developer.chrome.com/docs/extensions')).toBe(true);
    const button = screen.getByRole('button', { name: '撤销' });
    fireEvent.click(button);
    await waitFor(() =>
      expect(store.getState().flat.every((item) => item.url !== 'https://developer.chrome.com/docs/extensions')).toBe(true),
    );
  });

  it('最近添加的书签点击后在新标签页打开', async () => {
    await act(async () => {
      render(<App />);
    });
    await act(async () => {
      store.setState({
        flat: [
          { id: 'b1', title: '知乎', url: 'https://www.zhihu.com/', parentId: '1', folderPath: ['书签栏'], dateAdded: Date.now() },
        ],
        loading: false,
      });
    });
    demoOpened.length = 0;
    fireEvent.click(screen.getByText('zhihu.com'));
    await waitFor(() =>
      expect(demoOpened).toEqual([{ url: 'https://www.zhihu.com/', disposition: 'newTab' }]),
    );
  });

  it('打开书签首页与打开管理台分别打开对应页面', async () => {
    await act(async () => {
      render(<App />);
    });
    fireEvent.click(screen.getByRole('button', { name: /打开书签首页/ }));
    expect(window.open).toHaveBeenCalledWith('newtab.html', '_blank', 'noopener,noreferrer');
    fireEvent.click(screen.getByRole('button', { name: /管理台/ }));
    expect(window.open).toHaveBeenCalledWith('options.html', '_blank', 'noopener,noreferrer');
    expect(getBackend().kind).toBe('demo');
  });
});

describe('popup App 收藏与展示分支（v3 S12）', () => {
  async function mount() {
    // 先跑完 init：useBootstrap 里的 init 会因 initialized 直接返回，不再覆盖后续注入的状态
    await act(async () => {
      await store.getState().init();
    });
    await act(async () => {
      render(<App />);
    });
  }

  function messages(): string[] {
    return store.getState().toasts.map((toast) => toast.message);
  }

  it('当前标签页不可读或不是网页时给出警告且不写入书签', async () => {
    await mount();
    const before = store.getState().flat.length;
    const currentTab = vi.spyOn(getBackend(), 'currentTab').mockResolvedValue(null);
    fireEvent.click(screen.getByRole('button', { name: /收藏当前页/ }));
    await waitFor(() => expect(messages()).toContain('当前页面不是可收藏的网页'));
    expect(store.getState().flat).toHaveLength(before);

    currentTab.mockResolvedValue({ title: '扩展页', url: 'chrome://extensions/' });
    fireEvent.click(screen.getByRole('button', { name: /收藏当前页/ }));
    await waitFor(() =>
      expect(messages().filter((message) => message === '当前页面不是可收藏的网页')).toHaveLength(2),
    );
    expect(store.getState().flat).toHaveLength(before);
  });

  it('页面无标题时用网址兜底作为书签标题', async () => {
    await mount();
    vi.spyOn(getBackend(), 'currentTab').mockResolvedValue({ title: '', url: 'https://untitled.example.com/' });
    fireEvent.click(screen.getByRole('button', { name: /收藏当前页/ }));
    await waitFor(() => expect(messages()).toContain('已收藏到书签栏'));
    expect(store.getState().flat.find((item) => item.url === 'https://untitled.example.com/')?.title).toBe(
      'https://untitled.example.com/',
    );
  });

  it('收藏失败时分别透出错误消息与通用文案', async () => {
    await mount();
    vi.spyOn(getBackend(), 'currentTab').mockResolvedValue({ title: '页', url: 'https://fail.example.com/' });
    const create = vi.spyOn(getBackend(), 'create').mockRejectedValueOnce(new Error('书签栏只读'));
    fireEvent.click(screen.getByRole('button', { name: /收藏当前页/ }));
    await waitFor(() => expect(messages()).toContain('书签栏只读'));

    create.mockRejectedValueOnce('未知故障');
    fireEvent.click(screen.getByRole('button', { name: /收藏当前页/ }));
    await waitFor(() => expect(messages()).toContain('收藏失败'));
    // 失败后按钮恢复可用，不会永久卡在收藏中
    expect(screen.getByRole('button', { name: /收藏当前页/ })).toBeEnabled();
  });

  it('收藏进行中按钮禁用，重复点击不会发起第二次收藏', async () => {
    await mount();
    let release!: (value: { title: string; url: string }) => void;
    const gate = new Promise<{ title: string; url: string }>((resolve) => {
      release = resolve;
    });
    const currentTab = vi.spyOn(getBackend(), 'currentTab').mockReturnValue(gate);
    const button = screen.getByRole('button', { name: /收藏当前页/ });
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: /收藏中/ })).toBeDisabled();
    fireEvent.click(button);
    expect(currentTab).toHaveBeenCalledTimes(1);

    await act(async () => {
      release({ title: '门控页', url: 'https://gated.example.com/' });
    });
    await waitFor(() => expect(messages()).toContain('已收藏到书签栏'));
  });

  it('关闭历史搜索时头部面包屑不含历史', async () => {
    await mount();
    expect(screen.getByText(/书签 › 历史 › 网页/)).toBeInTheDocument();
    await act(async () => {
      await store.getState().updateSettings({ search: { includeHistory: false } });
    });
    expect(screen.getByText('书签 › 网页')).toBeInTheDocument();
  });

  it('有查询词时收起显示展开按钮，点击后回到结果提示', async () => {
    await mount();
    const input = screen.getByRole('combobox', { name: '全局搜索' });
    fireEvent.change(input, { target: { value: '知乎' } });
    await waitFor(() => expect(screen.getByText(/结果已在上方展开/)).toBeInTheDocument());

    fireEvent.keyDown(input, { key: 'Escape' });
    const expand = await screen.findByRole('button', { name: /展开 \d+ 条结果/ });
    fireEvent.click(expand);
    await waitFor(() => expect(screen.getByText(/结果已在上方展开/)).toBeInTheDocument());
  });

  it('最近搜索词渲染为可点击 chip 并回填查询', async () => {
    await mount();
    await act(async () => {
      await store.getState().updateSettings({ recentQueries: ['知乎', '掘金'] });
    });
    fireEvent.click(screen.getByRole('button', { name: '知乎' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '全局搜索' })).toHaveValue('知乎'));
  });

  it('加载中显示骨架屏，空书签显示引导文案', async () => {
    await mount();
    await act(async () => {
      store.setState({ loading: true });
    });
    expect(document.querySelectorAll('.skeleton')).toHaveLength(4);

    await act(async () => {
      store.setState({ loading: false, flat: [] });
    });
    expect(screen.getByText('还没有书签，先收藏当前页面试试。')).toBeInTheDocument();
  });
});
