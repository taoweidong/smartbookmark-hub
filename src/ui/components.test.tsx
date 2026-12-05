import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BookmarkNode, FlatBookmark, SearchEntry, SearchResult } from '@/core/types';
import { store } from '@/core/store';
import { getBackend } from '@/core/backend';
import { SearchBox } from './components/SearchBox';
import { ResultList } from './components/ResultList';
import { BookmarkCard } from './components/BookmarkCard';
import { Favicon } from './components/Favicon';
import { TagEditor } from './components/TagEditor';
import { FolderPicker } from './components/FolderPicker';
import { ThemeToggle } from './components/ThemeToggle';
import { Modal, ConfirmDialog } from './components/Modal';
import { DebouncedSlider } from './components/Controls';
import { EmptyState, Progress, StatTile } from './components/Feedback';
import { Toasts } from './components/Toasts';
import { Drawer } from './components/Drawer';
import { TreeView, DRAG_MIME } from './components/TreeView';
import { layerCount, resetLayers } from './popupStack';
import { useSearch, type SearchController } from './hooks/useSearch';
import type { FolderInfo } from '@/core/bookmarks';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  window.open = vi.fn();
});

afterEach(() => {
  // 弹层栈是模块级状态，测试间必须复位
  resetLayers();
});

function entry(over: Partial<SearchEntry>): SearchEntry {
  return {
    id: 'b1',
    title: '知乎',
    url: 'https://www.zhihu.com/',
    parentId: '1',
    folderPath: ['书签栏'],
    dateAdded: Date.now(),
    host: 'zhihu.com',
    canonicalUrl: 'https://zhihu.com/',
    titleLower: '知乎',
    urlLower: 'https://www.zhihu.com/',
    initials: 'zh',
    pinyinFull: 'zhihu',
    tags: [],
    folderLower: '书签栏',
    tagLowers: [],
    ...over,
  };
}

function result(over: Partial<SearchResult>): SearchResult {
  return {
    kind: 'bookmark',
    id: 'b1',
    title: '知乎',
    url: 'https://www.zhihu.com/',
    subtitle: '书签栏 / zhihu.com',
    score: 100,
    matchedOn: '标题',
    ...over,
  };
}

function folder(over: Partial<FolderInfo>): FolderInfo {
  return {
    id: 'f1',
    title: '工作',
    depth: 1,
    path: ['书签栏', '工作'],
    directCount: 3,
    totalCount: 5,
    special: false,
    ...over,
  };
}

describe('TagEditor', () => {
  it('回车添加标签并去空白，重复标签不添加', () => {
    const onChange = vi.fn();
    const { rerender } = render(<TagEditor tags={['前端']} onChange={onChange} />);

    const input = screen.getByLabelText('添加标签');
    fireEvent.change(input, { target: { value: ' react ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith(['前端', 'react']);

    rerender(<TagEditor tags={['前端', 'react']} onChange={onChange} />);
    fireEvent.change(input, { target: { value: '前端' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith(['前端', 'react']);
  });

  it('点 X 移除标签，空输入退格删除最后一个', () => {
    const onChange = vi.fn();
    const { rerender } = render(<TagEditor tags={['a', 'b']} onChange={onChange} />);

    fireEvent.click(screen.getByLabelText('移除标签 a'));
    expect(onChange).toHaveBeenLastCalledWith(['b']);

    rerender(<TagEditor tags={['a', 'b']} onChange={onChange} />);
    const input = screen.getByLabelText('添加标签');
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(onChange).toHaveBeenLastCalledWith(['a']);
  });

  it('常用建议只显示未使用的标签', () => {
    render(<TagEditor tags={['前端']} onChange={() => {}} suggestions={['前端', 'react', '设计']} />);
    const suggestionNames = Array.from(
      screen.getByText('常用').parentElement!.querySelectorAll('button'),
    ).map((button) => button.textContent);
    expect(suggestionNames).toEqual(['react', '设计']);
  });
});

describe('FolderPicker', () => {
  const folders = [
    folder({ id: 'f1', title: '工作', path: ['书签栏', '工作'] }),
    folder({ id: 'f2', title: '学习', path: ['书签栏', '学习'] }),
    folder({ id: 'f3', title: '内网', path: ['书签栏', '内网'], special: true }),
  ];

  it('勾选与取消勾选回调选中集合', () => {
    const onChange = vi.fn();
    const { rerender } = render(<FolderPicker folders={folders} selected={[]} onChange={onChange} />);

    fireEvent.click(screen.getByRole('checkbox', { name: /工作/ }));
    expect(onChange).toHaveBeenLastCalledWith(['f1']);

    rerender(<FolderPicker folders={folders} selected={['f1']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /工作/ }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('按路径筛选文件夹', () => {
    render(<FolderPicker folders={folders} selected={[]} onChange={() => {}} />);
    fireEvent.change(screen.getByLabelText('筛选文件夹'), { target: { value: '学习' } });
    expect(screen.getByRole('checkbox', { name: /学习/ })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /工作/ })).not.toBeInTheDocument();
  });

  it('推荐按钮选中非特殊且有内容的一级文件夹，全不选清空', () => {
    const onChange = vi.fn();
    render(
      <FolderPicker
        folders={[...folders, folder({ id: 'f4', title: '深层', depth: 2, totalCount: 9 })]}
        selected={['f1']}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /推荐/ }));
    expect(onChange).toHaveBeenLastCalledWith(['f1', 'f2']);

    fireEvent.click(screen.getByRole('button', { name: '全不选' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});

describe('ThemeToggle', () => {
  it('点击按 深色 → 浅色 → 跟随系统 循环并持久化', async () => {
    render(<ThemeToggle />);
    expect(screen.getByLabelText(/墨色（深色）/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(store.getState().settings.theme).toBe('light'));
    expect(screen.getByLabelText(/宣纸（浅色）/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(store.getState().settings.theme).toBe('system'));
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(store.getState().settings.theme).toBe('dark'));
  });
});

describe('Modal / ConfirmDialog', () => {
  it('Esc 与点击遮罩都会关闭', () => {
    const onClose = vi.fn();
    render(
      <Modal open title="对话框" onClose={onClose}>
        <p>内容</p>
      </Modal>,
    );

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.mouseDown(screen.getByRole('dialog').parentElement!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('ConfirmDialog 确认执行回调，取消不执行', () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(
      <ConfirmDialog
        request={{ title: '删除 1 项', danger: true, confirmLabel: '确认删除', onConfirm }}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(
      <ConfirmDialog
        request={{ title: '删除 1 项', danger: true, confirmLabel: '确认删除', onConfirm }}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('软删除提示进入回收站', () => {
    render(
      <ConfirmDialog request={{ title: '删除 1 项', recoverable: true, onConfirm: vi.fn() }} onClose={vi.fn()} />,
    );
    expect(screen.getByText('删除的内容会进入回收站，可随时恢复。')).toBeInTheDocument();
  });

  it('未声明可恢复的操作绝不提示「可随时恢复」（v3 S2）', () => {
    render(
      <ConfirmDialog
        request={{
          title: '清空回收站',
          description: '3 项将被永久移除，无法再恢复。',
          onConfirm: vi.fn(),
        }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByText(/可随时恢复/)).not.toBeInTheDocument();
    expect(screen.getByText('3 项将被永久移除，无法再恢复。')).toBeInTheDocument();
  });
});

describe('Feedback 组件', () => {
  it('Progress 显示百分比与 aria 值', () => {
    render(<Progress value={25} max={100} label="正在检测" />);
    expect(screen.getByText('25 / 100 · 25%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
  });

  it('Progress max 为 0 时不产生 NaN', () => {
    render(<Progress value={0} max={0} label="空" />);
    expect(screen.getByText('0 / 0 · 0%')).toBeInTheDocument();
  });

  it('EmptyState 渲染引导与动作按钮', () => {
    const onClick = vi.fn();
    render(
      <EmptyState
        icon={<FolderOpen size={20} />}
        title="还没有选择文件夹"
        description="先勾选一个文件夹。"
        action={
          <button type="button" onClick={onClick}>
            选择文件夹
          </button>
        }
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '选择文件夹' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('StatTile 大数字缩写显示', () => {
    render(<StatTile label="书签总数" value={1234} />);
    expect(screen.getByText('1.2k')).toBeInTheDocument();
  });
});

describe('ResultList', () => {
  it('按 书签 → 历史 → 网页 分组展示，点击回调结果', () => {
    const onPick = vi.fn();
    const onHover = vi.fn();
    const results = [
      result({}),
      result({ kind: 'history', id: 'h1', title: '知乎热榜', score: 30, matchedOn: '历史 · 标题' }),
      result({ kind: 'web', id: 'web', title: '在默认搜索引擎中搜索“知乎”', score: -1 }),
    ];
    render(<ResultList results={results} query="知乎" activeIndex={0} idPrefix="opt" onHover={onHover} onPick={onPick} />);

    const headers = screen.getAllByText(/^(收藏夹|历史记录|网页搜索)$/).map((node) => node.textContent);
    expect(headers).toEqual(['收藏夹', '历史记录', '网页搜索']);
    expect(screen.getAllByRole('option')).toHaveLength(3);
    expect(document.querySelector('mark')?.textContent).toBe('知乎');

    fireEvent.click(screen.getAllByRole('option')[1]);
    expect(onPick).toHaveBeenCalledWith(results[1]);
    fireEvent.mouseEnter(screen.getAllByRole('option')[2]);
    expect(onHover).toHaveBeenCalledWith(2);
  });

  it('active 项带 data-active 标记，每项有唯一 id', () => {
    render(
      <ResultList results={[result({}), result({ id: 'b2', title: '掘金' })]} query="" activeIndex={1} idPrefix="opt" onHover={() => {}} onPick={() => {}} />,
    );
    const active = document.querySelector('[data-active="true"]');
    expect(active?.textContent).toContain('掘金');
    const ids = screen.getAllByRole('option').map((node) => node.id);
    expect(ids).toEqual(['opt-0', 'opt-1']);
    expect(active?.id).toBe('opt-1');
  });
});

describe('Favicon（v3 S12）', () => {
  function withExtensionRuntime<T>(run: () => T): T {
    Object.defineProperty(globalThis, 'chrome', {
      value: { runtime: { id: 'ext-test' } },
      configurable: true,
    });
    try {
      return run();
    } finally {
      delete (globalThis as { chrome?: unknown }).chrome;
    }
  }

  // alt="" 让 img 变成 presentation 角色，只能按标签查
  const img = () => document.querySelector('img');

  it('无扩展 runtime 时回落字母头像', () => {
    render(<Favicon url="https://www.zhihu.com/" title="知乎" />);
    expect(screen.getByText('知')).toBeInTheDocument();
    expect(img()).toBeNull();
  });

  it('标题为空时用网址作头像种子', () => {
    render(<Favicon url="https://www.zhihu.com/" title="" />);
    expect(screen.getByText('H')).toBeInTheDocument();
  });

  it('扩展环境下按尺寸请求 _favicon：小图 32、大图 64', () => {
    withExtensionRuntime(() => {
      const { unmount } = render(<Favicon url="https://www.zhihu.com/" title="知乎" size={20} />);
      const small = img()?.getAttribute('src') ?? '';
      expect(small).toContain('size=32');
      expect(small).toContain(encodeURIComponent('https://www.zhihu.com/'));
      unmount();

      render(<Favicon url="https://www.zhihu.com/" title="知乎" size={48} />);
      expect(img()?.getAttribute('src')).toContain('size=64');
    });
  });

  it('图片加载失败后回落字母头像', () => {
    withExtensionRuntime(() => {
      render(<Favicon url="https://www.zhihu.com/" title="知乎" />);
      fireEvent.error(img()!);
      expect(img()).toBeNull();
      expect(screen.getByText('知')).toBeInTheDocument();
    });
  });
});

describe('BookmarkCard', () => {
  const bookmark: FlatBookmark = {
    id: 'b1',
    title: '知乎',
    url: 'https://www.zhihu.com/',
    parentId: '1',
    folderPath: ['书签栏'],
    dateAdded: Date.now(),
  };

  it('渲染标题、网址与健康状态点', () => {
    render(<BookmarkCard bookmark={bookmark} hue="#f2b33d" status="dead" onOpen={() => {}} />);
    expect(screen.getByLabelText('打开 知乎')).toBeInTheDocument();
    expect(screen.getByText('zhihu.com')).toBeInTheDocument();
    expect(screen.getByLabelText('链接失效')).toBeInTheDocument();
  });

  it('点击、Ctrl 点击与新标签按钮一律走新标签页打开', () => {
    const onOpen = vi.fn();
    render(<BookmarkCard bookmark={bookmark} hue="#f2b33d" onOpen={onOpen} />);
    const card = screen.getByLabelText('打开 知乎');

    fireEvent.click(card, { ctrlKey: false });
    expect(onOpen).toHaveBeenLastCalledWith(bookmark);
    fireEvent.click(card, { ctrlKey: true });
    expect(onOpen).toHaveBeenLastCalledWith(bookmark);

    // 新标签按钮不触发卡片自身的 onOpen
    fireEvent.click(screen.getByLabelText('在新标签页打开 知乎'));
    expect(onOpen).toHaveBeenLastCalledWith(bookmark);
    expect(onOpen).toHaveBeenCalledTimes(3);
  });

  it('编辑、删除与选择回调', () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const onSelect = vi.fn();
    render(
      <BookmarkCard bookmark={bookmark} hue="#f2b33d" tags={['前端']} selectable selected onOpen={() => {}} onEdit={onEdit} onDelete={onDelete} onSelect={onSelect} />,
    );

    expect(screen.getByText('前端')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('编辑 知乎'));
    expect(onEdit).toHaveBeenCalledWith(bookmark);
    fireEvent.click(screen.getByLabelText('删除 知乎'));
    expect(onDelete).toHaveBeenCalledWith(bookmark);
    fireEvent.click(screen.getByLabelText('选择 知乎'));
    expect(onSelect).toHaveBeenCalledWith('b1', true);
  });

  it('传入 onMark 才渲染「加入常用组」，点击回调该书签且不触发打开', () => {
    const onMark = vi.fn();
    const onOpen = vi.fn();
    const { unmount } = render(<BookmarkCard bookmark={bookmark} hue="#f2b33d" onOpen={onOpen} />);
    expect(screen.queryByLabelText('加入常用组 知乎')).not.toBeInTheDocument();
    unmount();

    render(<BookmarkCard bookmark={bookmark} hue="#f2b33d" onOpen={onOpen} onMark={onMark} />);
    fireEvent.click(screen.getByLabelText('加入常用组 知乎'));
    expect(onMark).toHaveBeenCalledWith(bookmark);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('marked 时星标实心并标记为已按下，未 marked 时保持空心', () => {
    const { unmount } = render(<BookmarkCard bookmark={bookmark} hue="#f2b33d" onOpen={() => {}} onMark={() => {}} marked />);
    const pressed = screen.getByLabelText('加入常用组 知乎');
    expect(pressed).toHaveAttribute('aria-pressed', 'true');
    expect(pressed).toHaveAttribute('title', '已在常用组，点击查看或加入其他分组');
    expect(pressed.querySelector('svg')).toHaveAttribute('fill', 'currentColor');
    unmount();

    render(<BookmarkCard bookmark={bookmark} hue="#f2b33d" onOpen={() => {}} onMark={() => {}} />);
    const idle = screen.getByLabelText('加入常用组 知乎');
    expect(idle).toHaveAttribute('aria-pressed', 'false');
    expect(idle.querySelector('svg')).toHaveAttribute('fill', 'none');
  });

  it('键盘 Enter 打开', () => {
    const onOpen = vi.fn();
    render(<BookmarkCard bookmark={bookmark} hue="#f2b33d" onOpen={onOpen} />);
    fireEvent.keyDown(screen.getByLabelText('打开 知乎'), { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledWith(bookmark);
  });

  it('嵌套控件的键盘激活不被卡片吞掉（v3 S4）', () => {
    const onOpen = vi.fn();
    const onEdit = vi.fn();
    const onSelect = vi.fn();
    render(
      <BookmarkCard
        bookmark={bookmark}
        hue="#f2b33d"
        selectable
        onOpen={onOpen}
        onEdit={onEdit}
        onSelect={onSelect}
      />,
    );

    fireEvent.keyDown(screen.getByLabelText('编辑 知乎'), { key: 'Enter' });
    expect(onOpen).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByLabelText('选择 知乎'), { key: ' ' });
    expect(onOpen).not.toHaveBeenCalled();

    // 卡片自身聚焦时行为不变
    fireEvent.keyDown(screen.getByLabelText('打开 知乎'), { key: ' ' });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe('SearchBox + useSearch', () => {
  function Harness({ initialQuery = '' }: { initialQuery?: string }) {
    const search: SearchController = useSearch(initialQuery);
    return (
      <>
        <SearchBox controller={search} />
        <output data-testid="active">{search.activeIndex}</output>
        <output data-testid="open">{String(search.open)}</output>
      </>
    );
  }

  const seedEntries = () => {
    store.setState({
      entries: [
        entry({}),
        entry({ id: 'b2', title: '掘金', url: 'https://juejin.cn/', titleLower: '掘金', urlLower: 'https://juejin.cn/', initials: 'jj', pinyinFull: 'juejin', canonicalUrl: 'https://juejin.cn/', host: 'juejin.cn' }),
      ],
    });
  };

  it('输入防抖 300ms 后才出结果', async () => {
    vi.useFakeTimers();
    try {
      seedEntries();
      render(<Harness />);
      const input = screen.getByRole('combobox', { name: '全局搜索' });

      fireEvent.change(input, { target: { value: '知乎' } });
      expect(store.getState().results).toEqual([]);
      await act(async () => {
        vi.advanceTimersByTime(299);
      });
      expect(store.getState().results).toEqual([]);

      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      expect(store.getState().results.length).toBeGreaterThan(0);
      expect(screen.getByRole('listbox', { name: '搜索结果' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('空输入立即清空结果，不等待防抖', () => {
    vi.useFakeTimers();
    try {
      seedEntries();
      store.setState({ results: [result({})] });
      render(<Harness />);
      const input = screen.getByRole('combobox', { name: '全局搜索' });
      fireEvent.change(input, { target: { value: '知乎' } });
      fireEvent.change(input, { target: { value: '   ' } });
      expect(store.getState().query).toBe('   ');
      expect(store.getState().results).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('↑↓ 循环移动选中项，Enter 调用 openUrl，Esc 关闭面板', async () => {
    vi.useFakeTimers();
    try {
      seedEntries();
      const openUrl = vi.spyOn(getBackend(), 'openUrl').mockResolvedValue(undefined);
      render(<Harness />);
      const input = screen.getByRole('combobox', { name: '全局搜索' });

      fireEvent.change(input, { target: { value: '知' } });
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
      // 书签 2 条 + 网页兜底 1 条
      expect(store.getState().results).toHaveLength(3);

      fireEvent.keyDown(input, { key: 'ArrowDown' });
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(screen.getByTestId('active').textContent).toBe('2');
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(screen.getByTestId('active').textContent).toBe('0');
      fireEvent.keyDown(input, { key: 'ArrowUp' });
      expect(screen.getByTestId('active').textContent).toBe('2');
      fireEvent.keyDown(input, { key: 'ArrowUp' });
      expect(screen.getByTestId('active').textContent).toBe('1');

      fireEvent.keyDown(input, { key: 'Enter' });
      await act(async () => {});
      expect(openUrl).toHaveBeenCalledWith(store.getState().results[1].url, 'newTab');

      fireEvent.keyDown(input, { key: 'Escape' });
      expect(screen.getByTestId('open').textContent).toBe('false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('防抖窗口内回车先冲刷查询，打开当前结果（v2 R5.2）', async () => {
    vi.useFakeTimers();
    try {
      seedEntries();
      const openUrl = vi.spyOn(getBackend(), 'openUrl').mockResolvedValue(undefined);
      render(<Harness />);
      const input = screen.getByRole('combobox', { name: '全局搜索' });
      fireEvent.change(input, { target: { value: '知乎' } });
      fireEvent.keyDown(input, { key: 'Enter' }); // 300ms 防抖未到即回车
      await act(async () => {});
      expect(openUrl).toHaveBeenCalledTimes(1);
      expect(openUrl.mock.calls[0][0]).toBe('https://www.zhihu.com/');
    } finally {
      vi.useRealTimers();
    }
  });

  it('初始查询词立即检索并打开面板', async () => {
    vi.useFakeTimers();
    try {
      seedEntries();
      render(<Harness initialQuery="知乎" />);
      await act(async () => {});
      expect(store.getState().query).toBe('知乎');
      expect(screen.getByTestId('open').textContent).toBe('true');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Toasts', () => {
  it('渲染消息，撤销回调并移除，关闭按钮可单独移除', () => {
    const undo = vi.fn();
    store.getState().pushToast({ message: '已删除 1 项，可在回收站恢复', tone: 'warning', undo });
    store.getState().pushToast({ message: '已导出书签', tone: 'success' });
    render(<Toasts />);

    expect(screen.getByText('已删除 1 项，可在回收站恢复')).toBeInTheDocument();
    expect(screen.getByText('已导出书签')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(store.getState().toasts.some((toast) => toast.message.includes('已删除'))).toBe(false);
    expect(screen.getByText('已导出书签')).toBeInTheDocument();

    fireEvent.click(screen.getAllByLabelText('关闭提示')[0]);
    expect(store.getState().toasts).toHaveLength(0);
    expect(screen.queryByText('已导出书签')).not.toBeInTheDocument();
  });
});

describe('TreeView', () => {
  const tree: BookmarkNode[] = [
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
              children: [
                { id: 'f1a', title: '子目录', children: [{ id: 'b1', title: '页面', url: 'https://a.com/' }] },
              ],
            },
          ],
        },
      ],
    },
  ];

  function setup() {
    const onSelect = vi.fn();
    const onDropInto = vi.fn();
    render(<TreeView tree={tree} activeId="1" onSelect={onSelect} onDropInto={onDropInto} />);
    return { onSelect, onDropInto };
  }

  it('渲染根级文件夹，点击选中', () => {
    const { onSelect } = setup();
    const bar = screen.getByRole('treeitem', { name: /书签栏/ });
    fireEvent.click(bar);
    expect(onSelect).toHaveBeenCalledWith('1');
  });

  it('展开箭头与方向键展开子级，再次收起', () => {
    setup();
    expect(screen.queryByRole('treeitem', { name: /子目录/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '展开 工作' }));
    expect(screen.getByRole('treeitem', { name: /子目录/ })).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('treeitem', { name: /工作/ }), { key: 'ArrowLeft' });
    expect(screen.queryByRole('treeitem', { name: /子目录/ })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('treeitem', { name: /工作/ }), { key: 'ArrowRight' });
    expect(screen.getByRole('treeitem', { name: /子目录/ })).toBeInTheDocument();
  });

  it('展开按钮的 Enter 只展开，不选中树项（v3 S4）', () => {
    const { onSelect } = setup();
    fireEvent.keyDown(screen.getByRole('button', { name: '展开 工作' }), { key: 'Enter' });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('拖放入文件夹时回调 dragId 与目标 id', () => {
    const { onDropInto } = setup();
    fireEvent.click(screen.getByRole('button', { name: '展开 工作' }));
    const target = screen.getByRole('treeitem', { name: /子目录/ });
    fireEvent.drop(target, {
      dataTransfer: { getData: () => 'b1', types: [DRAG_MIME] },
    });
    expect(onDropInto).toHaveBeenCalledWith('b1', 'f1a');
  });

  it('tree 异步加载后根文件夹默认展开（v2 R6）', () => {
    const { rerender } = render(<TreeView tree={[]} activeId="" onSelect={() => {}} onDropInto={() => {}} />);
    rerender(<TreeView tree={tree} activeId="" onSelect={() => {}} onDropInto={() => {}} />);
    expect(screen.getByRole('treeitem', { name: /书签栏/ })).toHaveAttribute('aria-expanded', 'true');
  });

  it('拖到自己身上不回调', () => {
    const { onDropInto } = setup();
    fireEvent.drop(screen.getByRole('treeitem', { name: /工作/ }), {
      dataTransfer: { getData: () => 'f1', types: [DRAG_MIME] },
    });
    expect(onDropInto).not.toHaveBeenCalled();
  });
});

describe('DebouncedSlider 卸载语义（v2 R6）', () => {
  it('定时器已提交后卸载不再重复提交', () => {
    vi.useFakeTimers();
    try {
      const onCommit = vi.fn();
      const { unmount } = render(
        <DebouncedSlider label="测试滑杆" value={5} min={0} max={10} onCommit={onCommit} />,
      );
      fireEvent.change(screen.getByRole('slider', { name: '测试滑杆' }), { target: { value: 7 } });
      vi.advanceTimersByTime(300);
      expect(onCommit).toHaveBeenCalledTimes(1);
      unmount();
      expect(onCommit).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('卸载时仍有挂起的提交则冲刷一次', () => {
    vi.useFakeTimers();
    try {
      const onCommit = vi.fn();
      const { unmount } = render(
        <DebouncedSlider label="冲刷滑杆" value={5} min={0} max={10} onCommit={onCommit} />,
      );
      fireEvent.change(screen.getByRole('slider', { name: '冲刷滑杆' }), { target: { value: 8 } });
      unmount();
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith(8);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('弹层栈稳定性（v2 R6）', () => {
  it('父组件重渲染不重复压栈，也不重抢焦点', () => {
    function Flaky({ tick }: { tick: number }) {
      return (
        <Modal open title={`弹窗${tick}`} onClose={() => {}}>
          <input aria-label="弹层输入框" defaultValue={`v${tick}`} />
        </Modal>
      );
    }
    const { rerender } = render(<Flaky tick={0} />);
    expect(layerCount()).toBe(1);
    expect(document.activeElement).toBe(screen.getByLabelText('弹层输入框'));

    (screen.getByLabelText('弹层输入框') as HTMLInputElement).blur();
    rerender(<Flaky tick={1} />);
    rerender(<Flaky tick={2} />);
    expect(layerCount()).toBe(1);
    expect(document.activeElement).not.toBe(screen.getByLabelText('弹层输入框'));
  });

  it('Drawer 父组件重渲染不重复压栈，也不重抢焦点', () => {
    function FlakyDrawer({ tick }: { tick: number }) {
      return (
        <Drawer open title={`抽屉${tick}`} onClose={() => {}}>
          <input aria-label="抽屉输入框" defaultValue={`v${tick}`} />
        </Drawer>
      );
    }
    const { rerender } = render(<FlakyDrawer tick={0} />);
    const panel = screen.getByRole('dialog');
    expect(layerCount()).toBe(1);
    expect(document.activeElement).toBe(panel);

    (panel as HTMLElement).blur();
    rerender(<FlakyDrawer tick={1} />);
    rerender(<FlakyDrawer tick={2} />);
    expect(layerCount()).toBe(1);
    expect(document.activeElement).not.toBe(panel);
  });
});

describe('弹层栈：Escape 只关最顶层', () => {
  function StackHarness() {
    const [modalOpen, setModalOpen] = useState(true);
    const [drawerOpen, setDrawerOpen] = useState(true);
    return (
      <>
        {modalOpen && (
          <Modal open title="底层弹窗" onClose={() => setModalOpen(false)}>
            底层内容
          </Modal>
        )}
        {drawerOpen && (
          <Drawer open title="顶层抽屉" onClose={() => setDrawerOpen(false)}>
            顶层内容
          </Drawer>
        )}
      </>
    );
  }

  it('Modal 与 Drawer 叠加时，Esc 先关 Drawer 再关 Modal', () => {
    render(<StackHarness />);
    expect(screen.getByText('底层内容')).toBeInTheDocument();
    expect(screen.getByText('顶层内容')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('顶层内容')).not.toBeInTheDocument();
    expect(screen.getByText('底层内容')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('底层内容')).not.toBeInTheDocument();
  });
});

describe('无障碍与焦点管理（v3 S8）', () => {
  function SearchHarness() {
    const search: SearchController = useSearch();
    return (
      <>
        <SearchBox controller={search} />
        <output data-testid="open">{String(search.open)}</output>
      </>
    );
  }

  function seedTwo() {
    store.setState({
      entries: [
        entry({}),
        entry({ id: 'b2', title: '知乎专栏', url: 'https://zhuanlan.zhihu.com/', titleLower: '知乎专栏', urlLower: 'https://zhuanlan.zhihu.com/', canonicalUrl: 'https://zhuanlan.zhihu.com/', host: 'zhuanlan.zhihu.com' }),
      ],
    });
  }

  async function openPanel() {
    seedTwo();
    const view = render(<SearchHarness />);
    const input = screen.getByRole('combobox', { name: '全局搜索' });
    fireEvent.change(input, { target: { value: '知乎' } });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByTestId('open').textContent).toBe('true');
    return { input, view };
  }

  it('上下键后 aria-activedescendant 指向当前选中项，关闭后移除', async () => {
    vi.useFakeTimers();
    try {
      const { input } = await openPanel();
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      const first = screen.getByRole('option', { selected: true });
      expect(first.id).toBeTruthy();
      expect(input).toHaveAttribute('aria-activedescendant', first.id);

      fireEvent.keyDown(input, { key: 'ArrowDown' });
      const second = screen.getByRole('option', { selected: true });
      expect(second.id).not.toBe(first.id);
      expect(input).toHaveAttribute('aria-activedescendant', second.id);
      expect(document.getElementById(input.getAttribute('aria-activedescendant')!)).toBe(second);

      fireEvent.keyDown(input, { key: 'Escape' });
      expect(input).not.toHaveAttribute('aria-activedescendant');
    } finally {
      vi.useRealTimers();
    }
  });

  it('面板打开期间重渲染不重复绑定 document mousedown 监听', async () => {
    vi.useFakeTimers();
    try {
      const addSpy = vi.spyOn(document, 'addEventListener');
      const removeSpy = vi.spyOn(document, 'removeEventListener');
      const { input, view } = await openPanel();
      const downCalls = (spy: typeof addSpy) => spy.mock.calls.filter((call) => call[0] === 'mousedown').length;
      expect(downCalls(addSpy)).toBe(1);
      expect(downCalls(removeSpy)).toBe(0);

      view.rerender(<SearchHarness />);
      view.rerender(<SearchHarness />);
      expect(downCalls(addSpy)).toBe(1);
      expect(downCalls(removeSpy)).toBe(0);

      // 关闭时仍要正常解绑
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(downCalls(removeSpy)).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  function ModalHarness({ open }: { open: boolean }) {
    return (
      <>
        <button type="button">背景按钮</button>
        <Modal open={open} title="对话框" onClose={() => {}}>
          <button type="button">内部操作</button>
        </Modal>
      </>
    );
  }

  it('关闭对话框后焦点归还触发元素', () => {
    const { rerender } = render(<ModalHarness open={false} />);
    const trigger = screen.getByRole('button', { name: '背景按钮' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    rerender(<ModalHarness open />);
    expect(document.activeElement).not.toBe(trigger);

    rerender(<ModalHarness open={false} />);
    expect(document.activeElement).toBe(trigger);
  });

  it('触发元素已被移除时归还焦点不抛错', () => {
    // 触发元素放在 React 树外，手动移除才不会干扰 RTL 的卸载清理
    const trigger = document.createElement('button');
    trigger.type = 'button';
    document.body.append(trigger);
    try {
      trigger.focus();
      const { rerender } = render(<ModalHarness open />);
      expect(document.activeElement).not.toBe(trigger);
      trigger.remove();
      expect(() => rerender(<ModalHarness open={false} />)).not.toThrow();
    } finally {
      trigger.remove();
    }
  });

  it('抽屉关闭后同样归还焦点，Tab 不越界到背景', () => {
    function DrawerHarness({ open }: { open: boolean }) {
      return (
        <>
          <button type="button">背景按钮</button>
          <Drawer open={open} title="详情" onClose={() => {}}>
            <button type="button">抽屉内操作</button>
          </Drawer>
        </>
      );
    }
    const { rerender } = render(<DrawerHarness open={false} />);
    const trigger = screen.getByRole('button', { name: '背景按钮' });
    trigger.focus();
    rerender(<DrawerHarness open />);
    expect(document.activeElement).not.toBe(trigger);

    const inner = screen.getByRole('button', { name: '抽屉内操作' });
    const close = screen.getByRole('button', { name: '关闭详情' });
    inner.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(close);

    // 抽屉打开时焦点落在面板自身，Shift+Tab 也要收敛到面板内最后一项
    screen.getByRole('dialog', { name: '详情' }).focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(inner);

    rerender(<DrawerHarness open={false} />);
    expect(document.activeElement).toBe(trigger);
  });

  it('Tab 与 Shift+Tab 在对话框内循环，不落到背景', () => {
    render(
      <>
        <button type="button">背景按钮</button>
        <Modal open title="对话框" onClose={() => {}}>
          <button type="button">第一个</button>
          <button type="button">最后一个</button>
        </Modal>
      </>,
    );
    const close = screen.getByRole('button', { name: '关闭' });
    const last = screen.getByRole('button', { name: '最后一个' });
    const background = screen.getByRole('button', { name: '背景按钮' });

    last.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(close);

    close.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    // 焦点已在面板内时不干预浏览器的默认 Tab 行为
    const first = screen.getByRole('button', { name: '第一个' });
    first.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    expect(document.activeElement).not.toBe(background);
  });
});
