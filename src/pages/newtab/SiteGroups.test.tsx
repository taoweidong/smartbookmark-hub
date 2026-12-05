import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBackend } from '@/core/backend';
import { defaultSettings, loadSettings, saveSettings } from '@/core/settings';
import { MAX_SITES_PER_GROUP, siteGroupsOf } from '@/core/siteGroups';
import { store, useApp } from '@/core/store';
import type { FlatBookmark, SiteGroup, Settings } from '@/core/types';
import { SiteGroups, type ManageField } from './SiteGroups';

const TITLES: Record<string, string> = { b1: '项目看板', b2: '周报文档', b3: 'MDN', b4: 'Figma' };
const FLAT: FlatBookmark[] = Object.keys(TITLES).map((id, index) => ({
  id,
  title: TITLES[id],
  url: `https://${id}.example.com/`,
  parentId: 'f1',
  folderPath: ['书签栏', '工作'],
  dateAdded: 1700000000000 + index,
}));

const GROUPS: SiteGroup[] = [
  { id: 'g1', name: '开发', bookmarkIds: ['b1', 'b2', 'b3'] },
  { id: 'g2', name: '设计', bookmarkIds: ['b4'] },
];

async function seed(groups: SiteGroup[], flat: FlatBookmark[] = FLAT) {
  const base = defaultSettings();
  await saveSettings({
    dashboard: {
      ...base.dashboard,
      seeded: true,
      tabs: [{ id: 'tab-1', name: '常用', folderIds: [], siteGroups: groups }],
      activeTabId: 'tab-1',
    },
  });
  store.setState({ flat, loading: false, settings: await loadSettings() });
}

const persisted = async () => (await loadSettings()).dashboard.tabs[0].siteGroups ?? [];

// 与 Dashboard 的接线一致：分组与书签都从 store 读，写盘后由 store 状态驱动重渲染
function Harness({
  cardSize = 'md',
  onManage = () => {},
}: {
  cardSize?: Settings['dashboard']['cardSize'];
  onManage?(groupId?: string, field?: ManageField): void;
}) {
  const groups = useApp((state) => siteGroupsOf(state.settings.dashboard.tabs[0]));
  return <SiteGroups tabId="tab-1" groups={groups} cardSize={cardSize} onManage={onManage} />;
}

const renderGroups = (props: Parameters<typeof Harness>[0] = {}) => render(<Harness {...props} />);
const region = (name: string) => screen.getByRole('region', { name });
const tile = (title: string) => screen.getByRole('button', { name: `打开 ${title}` });
const headerOf = (name: string) => screen.getByRole('heading', { name }).closest('header')!;
const tilesOf = (name: string) => within(region(name)).queryAllByRole('button', { name: /^打开 / });

async function drag(source: Element, target: Element) {
  fireEvent.dragStart(source);
  fireEvent.dragOver(target);
  await act(async () => {
    fireEvent.drop(target);
  });
  fireEvent.dragEnd(source);
}

beforeEach(async () => {
  await seed(GROUPS);
});

describe('SiteGroups 渲染', () => {
  it('按分组顺序渲染分区与磁贴，已删除的书签直接跳过', async () => {
    await seed([{ id: 'g1', name: '开发', bookmarkIds: ['b3', 'deleted', 'b1'] }]);
    renderGroups();

    const names = screen.getAllByRole('region').map((node) => node.getAttribute('aria-label'));
    expect(names).toEqual(['开发']);
    expect(tilesOf('开发').map((node) => node.getAttribute('aria-label'))).toEqual(['打开 MDN', '打开 项目看板']);
    expect(screen.getByText('2', { selector: '.mono' })).toBeInTheDocument();
  });

  it('空分组保留标题、添加入口与提示', async () => {
    await seed([{ id: 'g1', name: '开发', bookmarkIds: [] }]);
    renderGroups();

    expect(screen.getByRole('heading', { name: '开发' })).toBeInTheDocument();
    expect(within(region('开发')).getByRole('button', { name: '添加网站' })).toBeInTheDocument();
    expect(within(region('开发')).getByText('这个分组还没有网站。')).toBeInTheDocument();
    expect(within(region('开发')).getByRole('button', { name: /批量打开/ })).toBeDisabled();
  });

  it('没有分组时不渲染任何内容', async () => {
    await seed([]);
    const { container } = renderGroups();
    expect(container).toBeEmptyDOMElement();
  });

  it('磁贴网格按卡片档位给 minmax', () => {
    const { unmount } = renderGroups({ cardSize: 'sm' });
    const grid = () => document.querySelector('.site-tile-grid') as HTMLElement;
    expect(grid().style.gridTemplateColumns).toBe('repeat(auto-fill, minmax(84px, 1fr))');
    unmount();

    renderGroups({ cardSize: 'lg' });
    expect(grid().style.gridTemplateColumns).toBe('repeat(auto-fill, minmax(128px, 1fr))');
  });

  it('「添加网站」带着分组 id 打开管理弹窗并要求聚焦搜索框，「编辑」则聚焦分组名称', async () => {
    const onManage = vi.fn<(groupId?: string, field?: ManageField) => void>();
    renderGroups({ onManage });

    await act(async () => {
      fireEvent.click(within(region('开发')).getByRole('button', { name: '添加网站' }));
    });
    await act(async () => {
      fireEvent.click(within(region('设计')).getByRole('button', { name: '编辑分组 设计' }));
    });

    expect(onManage.mock.calls).toEqual([
      ['g1', 'picker'],
      ['g2', 'name'],
    ]);
  });
});

describe('SiteGroups 打开与移除', () => {
  it('点击磁贴走统一打开入口：新标签页', async () => {
    const openUrl = vi.spyOn(getBackend(), 'openUrl').mockResolvedValue(undefined);
    renderGroups();

    await act(async () => {
      fireEvent.click(tile('项目看板'));
    });

    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenCalledWith('https://b1.example.com/', 'newTab');
  });

  it('中键与键盘 Enter 同样打开', async () => {
    const openUrl = vi.spyOn(getBackend(), 'openUrl').mockResolvedValue(undefined);
    renderGroups();
    const node = tile('MDN');

    // fireEvent 没有 auxClick 别名：中键要直接派发 auxclick，button = 1
    await act(async () => {
      node.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    });
    await act(async () => {
      fireEvent.keyDown(node, { key: 'Enter' });
    });

    expect(openUrl).toHaveBeenCalledTimes(2);
  });

  it('磁贴上的「移除」不触发打开，并把书签移出分组', async () => {
    const openUrl = vi.spyOn(getBackend(), 'openUrl').mockResolvedValue(undefined);
    renderGroups();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '从常用组移除 项目看板' }));
    });

    expect(openUrl).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('button', { name: '打开 项目看板' })).not.toBeInTheDocument());
    expect((await persisted())[0].bookmarkIds).toEqual(['b2', 'b3']);
    expect(store.getState().toasts.at(-1)?.message).toBe('已从「开发」移除 项目看板');
  });

  it('批量打开最多前 10 条，并提示实际打开数量', async () => {
    const bulk = Array.from({ length: 12 }, (_, index) => ({ ...FLAT[0], id: `bulk${index}`, title: `页${index}` }));
    await seed([{ id: 'g1', name: '开发', bookmarkIds: bulk.map((item) => item.id) }], bulk);
    const openUrl = vi.spyOn(getBackend(), 'openUrl').mockResolvedValue(undefined);
    renderGroups();

    await act(async () => {
      fireEvent.click(within(region('开发')).getByRole('button', { name: /批量打开/ }));
    });

    expect(openUrl).toHaveBeenCalledTimes(10);
    expect(store.getState().toasts.at(-1)?.message).toBe('已在新标签页打开 10 个链接');
  });
});

describe('SiteGroups 拖拽排布', () => {
  it('拖动中的磁贴带 data-dragging，结束后恢复', async () => {
    renderGroups();
    const source = tile('项目看板');

    fireEvent.dragStart(source);
    expect(source).toHaveAttribute('data-dragging', 'true');
    expect(tile('MDN')).toHaveAttribute('data-dragging', 'false');

    fireEvent.dragEnd(source);
    expect(source).toHaveAttribute('data-dragging', 'false');
  });

  it('落点指示条按方向给出：向后拖在目标右侧，向前拖或跨组在左侧，拖到自身不出现', () => {
    renderGroups();
    const first = tile('项目看板');
    const last = tile('MDN');

    // 开发组顺序为 [项目看板, 周报文档, MDN]
    fireEvent.dragStart(first);
    fireEvent.dragOver(last);
    expect(last).toHaveAttribute('data-drop-side', 'after');

    fireEvent.dragEnd(first);
    fireEvent.dragStart(last);
    fireEvent.dragOver(first);
    expect(first).toHaveAttribute('data-drop-side', 'before');
    expect(last).not.toHaveAttribute('data-drop-side');

    fireEvent.dragEnd(last);
    fireEvent.dragStart(first);
    fireEvent.dragOver(tile('Figma'));
    expect(tile('Figma')).toHaveAttribute('data-drop-side', 'before');

    fireEvent.dragEnd(first);
    fireEvent.dragStart(first);
    fireEvent.dragOver(first);
    expect(first).not.toHaveAttribute('data-drop-side');
  });

  it('目标组已满时不画落点指示条，同组内调序不受容量限制', async () => {
    const full = Array.from({ length: MAX_SITES_PER_GROUP }, (_, index) => `f${index}`);
    const fullFlat = full.map((id, index) => ({ ...FLAT[0], id, title: `页${index}` }));
    await seed(
      [
        { id: 'g1', name: '开发', bookmarkIds: ['b1'] },
        { id: 'g2', name: '设计', bookmarkIds: full },
      ],
      [...FLAT, ...fullFlat],
    );
    renderGroups();

    // 开发 → 设计：设计已满，只高亮目标，不给插入条
    fireEvent.dragStart(tile('项目看板'));
    fireEvent.dragOver(tile('页3'));
    expect(tile('页3')).toHaveAttribute('data-drop-target', 'true');
    expect(tile('页3')).not.toHaveAttribute('data-drop-side');

    // 设计组内部调序照常
    fireEvent.dragEnd(tile('项目看板'));
    fireEvent.dragStart(tile('页0'));
    fireEvent.dragOver(tile('页3'));
    expect(tile('页3')).toHaveAttribute('data-drop-side', 'after');
  });

  it('书签本就在目标组里时拖过去不画指示条：只从来源移除，目标组里的位置不变', async () => {
    // b1（项目看板）同时在两个组里
    await seed([
      { id: 'g1', name: '开发', bookmarkIds: ['b1', 'b2'] },
      { id: 'g2', name: '设计', bookmarkIds: ['b4', 'b1'] },
    ]);
    renderGroups();

    const source = within(region('开发')).getByRole('button', { name: '打开 项目看板' });
    const target = within(region('设计')).getByRole('button', { name: '打开 Figma' });
    fireEvent.dragStart(source);
    fireEvent.dragOver(target);
    expect(target).toHaveAttribute('data-drop-target', 'true');
    expect(target).not.toHaveAttribute('data-drop-side');

    await act(async () => {
      fireEvent.drop(target);
    });
    fireEvent.dragEnd(source);

    const groups = await persisted();
    expect(groups[0].bookmarkIds).toEqual(['b2']);
    expect(groups[1].bookmarkIds).toEqual(['b4', 'b1']);
  });

  it('磁贴与分组标题的悬停提示写明可以拖拽', () => {
    renderGroups();

    expect(tile('项目看板')).toHaveAttribute('title', '项目看板\nhttps://b1.example.com/\n拖拽可调整顺序，或移到其他分组');
    expect(screen.getByRole('heading', { name: '开发' })).toHaveAttribute('title', '拖拽调整分组顺序');
    expect(headerOf('开发')).not.toHaveAttribute('title');
  });

  it('拖到同组另一磁贴上完成调序并写盘', async () => {
    renderGroups();

    await drag(tile('项目看板'), tile('MDN'));

    expect((await persisted())[0].bookmarkIds).toEqual(['b2', 'b3', 'b1']);
  });

  it('拖到另一组的磁贴上跨组移动', async () => {
    renderGroups();

    await drag(tile('项目看板'), tile('Figma'));

    const groups = await persisted();
    expect(groups[0].bookmarkIds).toEqual(['b2', 'b3']);
    expect(groups[1].bookmarkIds).toEqual(['b1', 'b4']);
  });

  it('拖到另一组标题上追加到该组末尾', async () => {
    renderGroups();

    await drag(tile('项目看板'), headerOf('设计'));

    const groups = await persisted();
    expect(groups[0].bookmarkIds).toEqual(['b2', 'b3']);
    expect(groups[1].bookmarkIds).toEqual(['b4', 'b1']);
  });

  it('拖到另一组空白处同样追加到末尾', async () => {
    renderGroups();

    await drag(tile('项目看板'), region('设计'));

    expect((await persisted())[1].bookmarkIds).toEqual(['b4', 'b1']);
  });

  it('拖到自身不写盘', async () => {
    renderGroups();
    const setSpy = vi.spyOn(getBackend(), 'storageSet');

    await drag(tile('项目看板'), tile('项目看板'));

    expect(setSpy).not.toHaveBeenCalled();
    expect((await persisted())[0].bookmarkIds).toEqual(['b1', 'b2', 'b3']);
  });

  it('没有 dragstart 时直接 drop 不改动任何数据', async () => {
    renderGroups();

    await act(async () => {
      fireEvent.drop(tile('Figma'));
    });

    expect((await persisted())[0].bookmarkIds).toEqual(['b1', 'b2', 'b3']);
  });

  it('拖动分组标题到另一分组上完成分组重排', async () => {
    renderGroups();

    await drag(headerOf('开发'), headerOf('设计'));

    expect((await persisted()).map((group) => group.id)).toEqual(['g2', 'g1']);
  });

  it('目标组已满时提示且不移动', async () => {
    const full = Array.from({ length: MAX_SITES_PER_GROUP }, (_, index) => `f${index}`);
    await seed([...GROUPS.slice(0, 1), { id: 'g2', name: '设计', bookmarkIds: full }]);
    renderGroups();

    await drag(tile('项目看板'), headerOf('设计'));

    expect(store.getState().toasts.at(-1)?.message).toBe(`「设计」已满（${MAX_SITES_PER_GROUP} 个），无法移入`);
    expect((await persisted())[0].bookmarkIds).toEqual(['b1', 'b2', 'b3']);
  });
});
