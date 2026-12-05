import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { getBackend } from '@/core/backend';
import { collectFolders } from '@/core/bookmarks';
import { buildEntries } from '@/core/search';
import { defaultSettings, loadSettings, saveSettings } from '@/core/settings';
import { MAX_SITES_PER_GROUP, MAX_SITE_GROUPS_PER_TAB } from '@/core/siteGroups';
import { store } from '@/core/store';
import type { FlatBookmark, SiteGroup } from '@/core/types';

// jsdom 没有布局，真实虚拟滚动一行都渲染不出来：按管理台测试的同款桩铺开全部行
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

const { SiteGroupManager } = await import('./SiteGroupManager');

const TITLES: Record<string, string> = { b1: '项目看板', b2: '周报文档', b3: 'MDN', b4: 'Figma', b5: '知乎' };
const FLAT: FlatBookmark[] = Object.keys(TITLES).map((id, index) => ({
  id,
  title: TITLES[id],
  url: `https://${id}.example.com/`,
  parentId: index < 2 ? 'f1' : 'f2',
  folderPath: index < 2 ? ['书签栏', '工作'] : ['书签栏', '学习'],
  dateAdded: 1700000000000 + index,
}));

const GROUPS: SiteGroup[] = [
  { id: 'g1', name: '开发', bookmarkIds: ['b1', 'b2'] },
  { id: 'g2', name: '设计', bookmarkIds: ['b4'] },
  { id: 'g3', name: '待整理', bookmarkIds: [] },
];

function tree() {
  const leaf = (id: string) => ({ id, title: TITLES[id], url: `https://${id}.example.com/`, parentId: '', dateAdded: 1 });
  return [
    {
      id: '0',
      title: '根',
      children: [
        {
          id: '1',
          title: '书签栏',
          children: [
            { id: 'f1', title: '工作', parentId: '1', children: ['b1', 'b2'].map(leaf) },
            { id: 'f2', title: '学习', parentId: '1', children: ['b3', 'b4', 'b5'].map(leaf) },
          ],
        },
      ],
    },
  ];
}

async function seed(groups: SiteGroup[]) {
  const base = defaultSettings();
  await saveSettings({
    dashboard: {
      ...base.dashboard,
      seeded: true,
      tabs: [{ id: 'tab-1', name: '工作', folderIds: [], siteGroups: groups }],
      activeTabId: 'tab-1',
    },
  });
  store.setState({
    tree: tree(),
    folders: collectFolders(tree()),
    flat: FLAT,
    entries: await buildEntries(FLAT, {}),
    loading: false,
    settings: await loadSettings(),
  });
}

const persisted = async () => (await loadSettings()).dashboard.tabs[0].siteGroups ?? [];

function renderManager(props: Partial<ComponentProps<typeof SiteGroupManager>> = {}) {
  const onClose = vi.fn();
  render(<SiteGroupManager open tabId="tab-1" tabName="工作" onClose={onClose} {...props} />);
  return { onClose };
}

const groupList = () => screen.getByRole('group', { name: '分组列表' });
const memberList = () => screen.getByRole('group', { name: '已添加的网站' });
const picker = () => screen.getByRole('group', { name: '添加书签' });
const groupNames = () =>
  within(groupList())
    .getAllByRole('button')
    .map((node) => node.getAttribute('aria-label')!.split('，')[0]);
const memberOrder = () =>
  within(memberList())
    .getAllByRole('button', { name: /^移除 / })
    .map((node) => node.getAttribute('aria-label')!.slice('移除 '.length));
const save = () =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
  });

beforeEach(async () => {
  await seed(GROUPS);
});

describe('SiteGroupManager 分组增删改', () => {
  it('列出页签已有分组，默认选中第一个', () => {
    renderManager();

    expect(screen.getByRole('dialog', { name: '常用网站组' })).toBeInTheDocument();
    expect(groupNames()).toEqual(['开发', '设计', '待整理']);
    expect(within(groupList()).getByRole('button', { name: /^开发/ })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByLabelText('分组名称')).toHaveValue('开发');
  });

  it('focusGroupId 指定时优先选中该分组', () => {
    renderManager({ focusGroupId: 'g2' });
    expect(screen.getByLabelText('分组名称')).toHaveValue('设计');
  });

  it('从「添加网站」进入时直接聚焦搜索框', () => {
    renderManager({ focusGroupId: 'g1', focusField: 'picker' });
    expect(screen.getByLabelText('分组名称')).toHaveValue('开发');
    expect(screen.getByLabelText('搜索书签')).toHaveFocus();
  });

  it('从「编辑分组」进入时聚焦分组名称', () => {
    renderManager({ focusGroupId: 'g2', focusField: 'name' });
    expect(screen.getByLabelText('分组名称')).toHaveFocus();
  });

  it('成员行显示展示序号，调序后跟着变', async () => {
    renderManager({ focusGroupId: 'g1' });
    // 书签名 → 该行的序号
    const ordinalsOf = () =>
      Object.fromEntries(
        within(memberList())
          .getAllByRole('button', { name: /^移除 / })
          .map((node) => [
            node.getAttribute('aria-label')!.slice('移除 '.length),
            within(node.parentElement!).getByText(/^\d+$/).textContent,
          ]),
      );

    expect(ordinalsOf()).toEqual({ 项目看板: '1', 周报文档: '2' });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '下移 项目看板' }));
    });
    expect(ordinalsOf()).toEqual({ 项目看板: '2', 周报文档: '1' });
  });

  it('还没有分组时提示先新建，不渲染右侧编辑区', async () => {
    await seed([]);
    renderManager();

    expect(screen.getByText('还没有常用网站组，先在左侧新建一个。')).toBeInTheDocument();
    expect(screen.queryByLabelText('分组名称')).not.toBeInTheDocument();
  });

  it('新建分组：回车即加入列表并选中，保存后写盘并关闭', async () => {
    const { onClose } = renderManager({ focusGroupId: 'g3' });
    const input = screen.getByLabelText('新分组名称');

    fireEvent.change(input, { target: { value: '  资讯 ' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });

    expect(groupNames()).toEqual(['开发', '设计', '待整理', '资讯']);
    expect(screen.getByLabelText('分组名称')).toHaveValue('资讯');
    expect(input).toHaveValue('');

    await save();

    expect((await persisted()).map((group) => group.name)).toEqual(['开发', '设计', '待整理', '资讯']);
    expect(store.getState().toasts.at(-1)?.message).toBe('已保存常用网站组');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('取消不写盘', async () => {
    const { onClose } = renderManager();
    fireEvent.change(screen.getByLabelText('新分组名称'), { target: { value: '资讯' } });
    fireEvent.click(screen.getByRole('button', { name: '新建' }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '取消' }));
    });

    expect((await persisted()).map((group) => group.name)).toEqual(['开发', '设计', '待整理']);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('没有改动时保存禁用；改动后提示有未保存的改动', () => {
    renderManager();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('分组名称'), { target: { value: '开发常用' } });

    expect(screen.getByText('有未保存的改动')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled();
  });

  it('改名为空白时保存禁用；保存时名称去首尾空白', async () => {
    renderManager();

    fireEvent.change(screen.getByLabelText('分组名称'), { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('分组名称'), { target: { value: '  开发常用  ' } });
    await save();

    expect((await persisted())[0].name).toBe('开发常用');
  });

  it('上下移动按钮调整分组顺序，首尾禁用', async () => {
    renderManager({ focusGroupId: 'g2' });

    fireEvent.click(screen.getByRole('button', { name: '上移分组 设计' }));
    expect(groupNames()).toEqual(['设计', '开发', '待整理']);
    expect(screen.getByRole('button', { name: '上移分组 设计' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '下移分组 设计' }));
    fireEvent.click(screen.getByRole('button', { name: '下移分组 设计' }));
    expect(groupNames()).toEqual(['开发', '待整理', '设计']);
    expect(screen.getByRole('button', { name: '下移分组 设计' })).toBeDisabled();
  });

  it('删除空分组立即从草稿移除', () => {
    renderManager({ focusGroupId: 'g3' });

    fireEvent.click(screen.getByRole('button', { name: '删除分组 待整理' }));

    expect(groupNames()).toEqual(['开发', '设计']);
    expect(screen.queryByRole('button', { name: '确认删除' })).not.toBeInTheDocument();
  });

  it('删除有网站的分组需二次确认，确认后选中相邻分组', async () => {
    renderManager({ focusGroupId: 'g1' });

    fireEvent.click(screen.getByRole('button', { name: '删除分组 开发' }));
    expect(screen.getByText(/删除分组「开发」/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '取消删除' }));
    expect(groupNames()).toEqual(['开发', '设计', '待整理']);

    fireEvent.click(screen.getByRole('button', { name: '删除分组 开发' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    });

    expect(groupNames()).toEqual(['设计', '待整理']);
    expect(screen.getByLabelText('分组名称')).toHaveValue('设计');
  });

  it('达到页签分组上限时新建入口禁用并说明原因', async () => {
    await seed(
      Array.from({ length: MAX_SITE_GROUPS_PER_TAB }, (_, index) => ({ id: `g${index}`, name: `组${index}`, bookmarkIds: [] })),
    );
    renderManager();

    expect(screen.getByLabelText('新分组名称')).toBeDisabled();
    expect(screen.getByRole('button', { name: '新建' })).toBeDisabled();
    expect(screen.getByText(`每个页签最多 ${MAX_SITE_GROUPS_PER_TAB} 个分组。`)).toBeInTheDocument();
  });

  it('写盘失败时弹窗保留，不提示成功', async () => {
    const { onClose } = renderManager();
    vi.spyOn(getBackend(), 'storageSet').mockRejectedValue(new Error('存储配额已满'));
    fireEvent.change(screen.getByLabelText('分组名称'), { target: { value: '开发常用' } });

    await save();

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '常用网站组' })).toBeInTheDocument();
    expect(store.getState().toasts.at(-1)?.message).toBe('存储配额已满');
  });

  it('保存时清理已被删除的书签 id', async () => {
    await seed([{ id: 'g1', name: '开发', bookmarkIds: ['deleted', 'b1'] }]);
    renderManager();
    fireEvent.change(screen.getByLabelText('分组名称'), { target: { value: '开发常用' } });

    await save();

    expect((await persisted())[0].bookmarkIds).toEqual(['b1']);
  });
});

describe('SiteGroupManager 成员增删与排序', () => {
  it('按标题与拼音首字母搜索书签，勾选即加入当前分组，再点一次移出', async () => {
    renderManager({ focusGroupId: 'g3' });

    fireEvent.change(screen.getByLabelText('搜索书签'), { target: { value: 'zh' } });
    const row = within(picker()).getByRole('checkbox', { name: /知乎/ });
    expect(row).toHaveAttribute('aria-checked', 'false');

    await act(async () => {
      fireEvent.click(row);
    });

    expect(within(memberList()).getByText('知乎')).toBeInTheDocument();
    expect(within(memberList()).getByText(/已添加/)).toHaveTextContent('已添加 1 个网站');

    await act(async () => {
      fireEvent.click(row);
    });

    expect(within(memberList()).queryByText('知乎')).not.toBeInTheDocument();
  });

  it('按文件夹浏览：只列出所选文件夹的书签，有搜索词时下拉禁用', () => {
    renderManager({ focusGroupId: 'g3' });
    const select = screen.getByLabelText('按文件夹浏览');
    expect(within(picker()).getAllByRole('checkbox')).toHaveLength(5);

    fireEvent.change(select, { target: { value: 'f2' } });
    const titles = within(picker()).getAllByRole('checkbox').map((node) => node.textContent);
    expect(titles).toHaveLength(3);
    expect(titles.some((text) => text?.includes('项目看板'))).toBe(false);

    fireEvent.change(screen.getByLabelText('搜索书签'), { target: { value: 'mdn' } });
    expect(select).toBeDisabled();
    expect(within(picker()).getAllByRole('checkbox')).toHaveLength(1);
  });

  it('搜索无结果时给出提示', () => {
    renderManager({ focusGroupId: 'g3' });

    fireEvent.change(screen.getByLabelText('搜索书签'), { target: { value: '不存在的关键词zzz' } });

    expect(within(picker()).getByText('没有匹配的书签。')).toBeInTheDocument();
  });

  it('已在分组里的书签在选择器中显示为已勾选', () => {
    renderManager({ focusGroupId: 'g1' });

    expect(within(picker()).getByRole('checkbox', { name: /项目看板/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(picker()).getByRole('checkbox', { name: /MDN/ })).toHaveAttribute('aria-checked', 'false');
  });

  it('成员可上移、下移、移除，保存后顺序写盘', async () => {
    renderManager({ focusGroupId: 'g1' });

    expect(memberOrder()).toEqual(['项目看板', '周报文档']);
    expect(screen.getByRole('button', { name: '上移 项目看板' })).toBeDisabled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '下移 项目看板' }));
    });
    expect(memberOrder()).toEqual(['周报文档', '项目看板']);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '移除 周报文档' }));
    });
    expect(memberOrder()).toEqual(['项目看板']);

    await save();
    expect((await persisted())[0].bookmarkIds).toEqual(['b1']);
  });

  it('达到每组上限时提示并不再添加', async () => {
    await seed([{ id: 'g1', name: '开发', bookmarkIds: Array.from({ length: MAX_SITES_PER_GROUP }, (_, index) => `bulk${index}`) }]);
    renderManager();

    await act(async () => {
      fireEvent.click(within(picker()).getByRole('checkbox', { name: /项目看板/ }));
    });

    expect(store.getState().toasts.at(-1)?.message).toBe(`「开发」已满（${MAX_SITES_PER_GROUP} 个），不能再添加`);
    expect(within(picker()).getByRole('checkbox', { name: /项目看板/ })).toHaveAttribute('aria-checked', 'false');
  });
});
