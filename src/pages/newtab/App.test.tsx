import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBackend, setBackend } from '@/core/backend';
import { createDemoBackend } from '@/core/demoBackend';
import { SETTINGS_KEY } from '@/core/constants';
import { defaultSettings, loadSettings, saveSettings } from '@/core/settings';
import { store } from '@/core/store';
import type { BookmarkNode, DashboardTab, Settings, SiteGroup } from '@/core/types';
import App from './App';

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
            {
              id: 'f2',
              title: '学习',
              parentId: '1',
              children: [{ id: 'b3', title: 'MDN', url: 'https://developer.mozilla.org/', parentId: 'f2', dateAdded: 1700000003000 }],
            },
          ],
        },
      ],
    },
  ];
}

const TABS: DashboardTab[] = [{ id: 'tab-1', name: '工作', folderIds: ['f1'] }];
const TWO_TABS: DashboardTab[] = [...TABS, { id: 'tab-2', name: '学习', folderIds: ['f2'] }];

async function seedSettings(over: Partial<Settings['dashboard']> = {}) {
  const settings: Settings = {
    ...defaultSettings(),
    dashboard: { ...defaultSettings().dashboard, seeded: true, tabs: TABS, activeTabId: 'tab-1', ...over },
  };
  await getBackend().storageSet(SETTINGS_KEY, settings);
}

async function renderApp() {
  await act(async () => {
    render(<App />);
  });
  await waitFor(() => expect(store.getState().loading).toBe(false));
}

async function click(node: Element) {
  await act(async () => {
    fireEvent.click(node);
  });
}

const dashboard = () => store.getState().settings.dashboard;

beforeEach(async () => {
  window.location.hash = '';
  window.open = vi.fn();
  setBackend(createDemoBackend(seedTree()));
  await seedSettings();
});

afterEach(() => {
  window.location.hash = '';
});

describe('newtab App 渲染', () => {
  it('渲染搜索框、页签、常驻动作与已选文件夹的书签卡片', async () => {
    await renderApp();

    expect(screen.getByRole('combobox', { name: '全局搜索' })).toBeInTheDocument();
    expect(screen.getByRole('tablist', { name: '首页页签' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /工作/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: '视图设置' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: '选择文件夹' })).toBeInTheDocument();
    expect(screen.queryByLabelText('背景样式')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '工作' })).toBeInTheDocument();
    expect(screen.getByLabelText('打开 项目看板')).toBeInTheDocument();
    expect(screen.getByText(/Ctrl\/⌘ \+ K 聚焦搜索/)).toBeInTheDocument();
  });

  it('默认展示行内统计、单行页签摘要与演示模式提示', async () => {
    await renderApp();

    const overview = screen.getByRole('group', { name: '首页概览' });
    expect(within(overview).getByText('书签总数')).toBeInTheDocument();
    expect(within(overview).getByText('链接健康度')).toBeInTheDocument();
    expect(overview.textContent).toMatch(/1 文件夹/);
    expect(overview.textContent).toMatch(/2 书签/);
    expect(screen.getByText(/当前是网页预览模式/)).toBeInTheDocument();
  });

  it('store 中存在错误时渲染错误提示', async () => {
    await renderApp();
    act(() => {
      store.setState({ error: '读取书签失败' });
    });
    expect(screen.getByText('读取书签失败')).toBeInTheDocument();
  });

  it('关闭统计开关后隐藏行内统计', async () => {
    await renderApp();
    await click(screen.getByRole('button', { name: '视图设置' }));
    await click(screen.getByRole('button', { name: '统计' }));

    await waitFor(() => expect(screen.queryByText('书签总数')).not.toBeInTheDocument());
    expect(dashboard().showStats).toBe(false);
  });

  it('点击管理台打开扩展设置页', async () => {
    await renderApp();
    await click(screen.getByRole('button', { name: /管理台/ }));
    expect(window.open).toHaveBeenCalledWith('options.html', '_blank', 'noopener,noreferrer');
  });
});

describe('newtab App 首屏空间与视图栏', () => {
  it('视图栏默认收起，展开后控件可见且状态写盘，再次点击收起', async () => {
    await renderApp();
    const gear = screen.getByRole('button', { name: '视图设置' });
    expect(gear).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('背景样式')).not.toBeInTheDocument();

    await click(gear);
    expect(gear).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('背景样式')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重置视图' })).toBeInTheDocument();
    await waitFor(() => expect(dashboard().viewBarOpen).toBe(true));
    expect((await getBackend().storageGet<Settings>(SETTINGS_KEY))?.dashboard.viewBarOpen).toBe(true);

    await click(gear);
    expect(gear).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('背景样式')).not.toBeInTheDocument();
    await waitFor(() => expect(dashboard().viewBarOpen).toBe(false));
  });

  it('设置里 viewBarOpen 为 true 时首屏直接展开视图栏', async () => {
    await seedSettings({ viewBarOpen: true });
    await renderApp();

    expect(screen.getByRole('button', { name: '视图设置' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('背景样式')).toBeInTheDocument();
  });

  it('视图栏收起时选择文件夹仍常驻可用', async () => {
    await renderApp();
    expect(screen.queryByLabelText('背景样式')).not.toBeInTheDocument();

    await click(screen.getByRole('button', { name: '选择文件夹' }));
    expect(screen.getByRole('dialog', { name: '为「工作」选择文件夹' })).toBeInTheDocument();
  });

  it('问候与日期收敛在概览条的同一个标题里', async () => {
    await renderApp();

    const overview = screen.getByRole('group', { name: '首页概览' });
    const heading = within(overview).getByRole('heading', { level: 1 });
    expect(heading.textContent).toMatch(/夜深了|早上好|上午好|中午好|下午好|晚上好/);
    expect(heading.textContent).toMatch(/\d+ 月 \d+ 日 · 周[日一二三四五六]/);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('其余书签提示点击后聚焦搜索框', async () => {
    await renderApp();
    const input = screen.getByRole('combobox', { name: '全局搜索' });
    expect(input).not.toHaveFocus();

    await click(screen.getByRole('button', { name: /其余 1 条书签/ }));
    expect(input).toHaveFocus();
  });

  it('本页已展示全部书签时不显示其余提示', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: ['f1', 'f2'] }] });
    await renderApp();

    expect(screen.queryByRole('button', { name: /其余/ })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: '首页概览' }).textContent).toMatch(/3 书签/);
  });
});

describe('newtab App 常用网站组', () => {
  // b3（MDN）在学习文件夹 f2 里，不在当前页签所选的 f1 中：适合验证「组内书签计入已展示」
  const GROUPS: SiteGroup[] = [{ id: 'g1', name: '常用站点', bookmarkIds: ['b3'] }];

  it('页签行提供「管理常用网站组」入口', async () => {
    await renderApp();
    expect(screen.getByRole('button', { name: '管理常用网站组' })).toBeInTheDocument();
  });

  it('有网站组时概览摘要显示分组数，组内书签计入已展示', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: ['f1'], siteGroups: GROUPS }] });
    await renderApp();

    const overview = screen.getByRole('group', { name: '首页概览' });
    expect(overview.textContent).toMatch(/1 网站组/);
    expect(overview.textContent).toMatch(/3 书签/);
    expect(screen.queryByRole('button', { name: /其余/ })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '常用站点' })).toBeInTheDocument();
  });

  it('没有网站组时概览摘要保持原有形态，不出现分组数', async () => {
    await renderApp();

    const overview = screen.getByRole('group', { name: '首页概览' });
    expect(overview.textContent).not.toMatch(/网站组/);
    expect(screen.queryByRole('heading', { name: '常用站点' })).not.toBeInTheDocument();
  });

  it('组内成员已在所选文件夹里时不重复计数', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: ['f1'], siteGroups: [{ ...GROUPS[0], bookmarkIds: ['b1', 'b3'] }] }] });
    await renderApp();

    expect(screen.getByRole('group', { name: '首页概览' }).textContent).toMatch(/3 书签/);
    expect(screen.queryByRole('button', { name: /其余/ })).not.toBeInTheDocument();
  });

  it('组内书签被删除后不再计入已展示', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: ['f1'], siteGroups: [{ ...GROUPS[0], bookmarkIds: ['deleted', 'b3'] }] }] });
    await renderApp();

    expect(screen.getByRole('group', { name: '首页概览' }).textContent).toMatch(/3 书签/);
  });

  it('页签只有网站组时直接展示磁贴，不出现文件夹空态', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: [], siteGroups: GROUPS }] });
    await renderApp();

    expect(screen.queryByText('这个页签还没有选择文件夹')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '常用站点' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: '页签内的文件夹' })).not.toBeInTheDocument();
  });

  it('点击磁贴在新标签页打开，首页不被替换', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: ['f1'], siteGroups: GROUPS }] });
    await renderApp();
    const openUrl = vi.spyOn(getBackend(), 'openUrl').mockResolvedValue(undefined);

    await click(screen.getByRole('region', { name: '常用站点' }).querySelector('[aria-label="打开 MDN"]')!);

    expect(openUrl).toHaveBeenCalledWith('https://developer.mozilla.org/', 'newTab');
  });

  it('删除页签的确认框写明会一并移除其网站组', async () => {
    await seedSettings({ tabs: [...TWO_TABS.map((tab) => (tab.id === 'tab-1' ? { ...tab, siteGroups: GROUPS } : tab))] });
    await renderApp();

    await click(screen.getByRole('button', { name: '删除页签 工作' }));

    expect(screen.getByRole('dialog', { name: '删除页签「工作」' }).textContent).toContain('含其中的 1 个常用网站组');
  });

  it('空页签的空态提供「新建常用网站组」入口', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: [] }] });
    await renderApp();

    expect(screen.getByText('这个页签还没有选择文件夹')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新建常用网站组' })).toBeInTheDocument();
  });

  it('页签行入口打开管理弹窗；分区头的编辑入口带上对应分组', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: [], siteGroups: GROUPS }] });
    await renderApp();

    await click(screen.getByRole('button', { name: '管理常用网站组' }));
    const dialog = screen.getByRole('dialog', { name: '常用网站组' });
    expect(within(dialog).getByText(/网站组固定显示在首页「工作」页签顶部/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /^常用站点/ })).toHaveAttribute('aria-current', 'true');

    await click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.queryByRole('dialog', { name: '常用网站组' })).not.toBeInTheDocument();

    await click(within(screen.getByRole('region', { name: '常用站点' })).getByRole('button', { name: '编辑分组 常用站点' }));
    expect(screen.getByLabelText('分组名称')).toHaveValue('常用站点');
    expect(screen.getByLabelText('分组名称')).toHaveFocus();
  });

  it('「添加网站」入口打开管理弹窗并直接聚焦搜索框', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: [], siteGroups: GROUPS }] });
    await renderApp();

    await click(within(screen.getByRole('region', { name: '常用站点' })).getByRole('button', { name: '添加网站' }));

    expect(screen.getByLabelText('分组名称')).toHaveValue('常用站点');
    expect(screen.getByLabelText('搜索书签')).toHaveFocus();
  });

  it('管理弹窗关闭后焦点回到触发它的入口', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: [] }] });
    await renderApp();
    const entry = screen.getByRole('button', { name: '新建常用网站组' });
    entry.focus();

    await click(entry);
    expect(screen.getByLabelText('新分组名称')).toHaveFocus();

    await click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog', { name: '常用网站组' })).not.toBeInTheDocument();
    expect(entry).toHaveFocus();
  });

  it('在管理弹窗里新建分组并保存后，首页立即出现该分组分区', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: [] }] });
    await renderApp();

    await click(screen.getByRole('button', { name: '管理常用网站组' }));
    fireEvent.change(screen.getByLabelText('新分组名称'), { target: { value: '开发常用' } });
    await click(screen.getByRole('button', { name: '新建' }));
    await click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(dashboard().tabs[0].siteGroups).toEqual([expect.objectContaining({ name: '开发常用', bookmarkIds: [] })]),
    );
    expect(screen.queryByRole('dialog', { name: '常用网站组' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '开发常用' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '首页概览' }).textContent).toMatch(/1 网站组/);
  });

  it('卡片上的「加入常用组」把书签加进当前页签的分组，磁贴立即出现', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: ['f1'], siteGroups: [{ ...GROUPS[0], bookmarkIds: [] }] }] });
    await renderApp();

    await click(screen.getByRole('button', { name: '加入常用组 周报文档' }));
    const dialog = screen.getByRole('dialog', { name: '加入常用组' });
    expect(within(dialog).getByText(/「周报文档」加入常用组后/)).toBeInTheDocument();

    await click(within(dialog).getByRole('button', { name: /^常用站点，/ }));

    await waitFor(() => expect(dashboard().tabs[0].siteGroups?.[0].bookmarkIds).toEqual(['b2']));
    expect(screen.queryByRole('dialog', { name: '加入常用组' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: '常用站点' })).getByLabelText('打开 周报文档')).toBeInTheDocument();
    // 卡片上的星标随之变为已加入
    await waitFor(() => expect(screen.getByRole('button', { name: '加入常用组 周报文档' })).toHaveAttribute('aria-pressed', 'true'));
  });

  it('星标入口只列当前页签的分组', async () => {
    await seedSettings({
      tabs: [
        { id: 'tab-1', name: '工作', folderIds: ['f1'], siteGroups: [{ ...GROUPS[0], bookmarkIds: [] }] },
        { id: 'tab-2', name: '学习', folderIds: ['f2'], siteGroups: [{ id: 'g2', name: '课程', bookmarkIds: [] }] },
      ],
    });
    await renderApp();

    await click(screen.getByRole('button', { name: '加入常用组 周报文档' }));

    const dialog = screen.getByRole('dialog', { name: '加入常用组' });
    expect(within(dialog).getByRole('button', { name: /^常用站点，/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /课程/ })).not.toBeInTheDocument();
  });

  it('当前页签还没有分组时，星标入口可直接新建分组并加入', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: ['f1'] }] });
    await renderApp();

    await click(screen.getByRole('button', { name: '加入常用组 项目看板' }));
    fireEvent.change(screen.getByLabelText('新分组名称'), { target: { value: '开发常用' } });
    await click(screen.getByRole('button', { name: '创建并加入' }));

    await waitFor(() =>
      expect(dashboard().tabs[0].siteGroups).toEqual([expect.objectContaining({ name: '开发常用', bookmarkIds: ['b1'] })]),
    );
    expect(screen.getByRole('heading', { name: '开发常用' })).toBeInTheDocument();
  });

  it('只有网站组的页签在页签条上显示星标分组数，而不是 0', async () => {
    await seedSettings({ tabs: [{ id: 'tab-1', name: '工作', folderIds: [], siteGroups: GROUPS }] });
    await renderApp();

    const tab = screen.getByRole('tab', { name: /工作/ });
    expect(within(tab).getByLabelText('1 个常用网站组')).toHaveTextContent('1');
    expect(within(tab).queryByText('0')).not.toBeInTheDocument();
    // 概览条同理：只有网站组时不再写「0 文件夹」
    const overview = screen.getByRole('group', { name: '首页概览' }).textContent;
    expect(overview).toMatch(/1 网站组/);
    expect(overview).not.toMatch(/0 文件夹/);
  });
});

describe('newtab App hash intent', () => {
  it('#q= 会解码查询词、自动搜索并聚焦输入框', async () => {
    vi.useFakeTimers();
    try {
      window.location.hash = '#q=%E9%A1%B9%E7%9B%AE';
      await act(async () => {
        render(<App />);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(80);
      });

      const input = screen.getByRole('combobox', { name: '全局搜索' });
      expect(input).toHaveValue('项目');
      expect(input).toHaveFocus();
      expect(store.getState().query).toBe('项目');
      expect(screen.getByRole('listbox', { name: '搜索结果' })).toBeInTheDocument();
      expect(screen.getAllByRole('option')[0]).toHaveTextContent('项目看板');
    } finally {
      vi.useRealTimers();
    }
  });

  it('#search 只聚焦搜索框，不预填查询词', async () => {
    vi.useFakeTimers();
    try {
      window.location.hash = '#search';
      await act(async () => {
        render(<App />);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(80);
      });

      const input = screen.getByRole('combobox', { name: '全局搜索' });
      expect(input).toHaveValue('');
      expect(input).toHaveFocus();
      expect(store.getState().query).toBe('');
      expect(screen.queryByRole('listbox', { name: '搜索结果' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('没有 hash 时不自动聚焦也不触发搜索', async () => {
    await renderApp();

    const input = screen.getByRole('combobox', { name: '全局搜索' });
    expect(input).toHaveValue('');
    expect(input).not.toHaveFocus();
    expect(store.getState().results).toEqual([]);
  });

  it('无法识别的 hash 按无 intent 处理', async () => {
    window.location.hash = '#unknown';
    await renderApp();

    expect(screen.getByRole('combobox', { name: '全局搜索' })).toHaveValue('');
    expect(store.getState().query).toBe('');
  });

  it('Ctrl+K 与 Ctrl+Shift+F 都能聚焦搜索框', async () => {
    await renderApp();
    const input = screen.getByRole('combobox', { name: '全局搜索' });
    expect(input).not.toHaveFocus();

    await act(async () => {
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    });
    expect(input).toHaveFocus();

    input.blur();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'F', ctrlKey: true, shiftKey: true });
    });
    expect(input).toHaveFocus();
  });
});

describe('newtab App 页签管理', () => {
  it('新建页签弹框在名称为空时禁用创建按钮', async () => {
    await renderApp();
    await click(screen.getByRole('button', { name: '新建页签' }));

    expect(screen.getByRole('dialog', { name: '新建页签' })).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: /创建并选择文件夹/ });
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByLabelText('页签名称'), { target: { value: '   ' } });
    expect(submit).toBeDisabled();
  });

  it('新建页签后自动激活并进入文件夹选择，保存后写回设置与提示', async () => {
    await renderApp();
    await click(screen.getByRole('button', { name: '新建页签' }));
    fireEvent.change(screen.getByLabelText('页签名称'), { target: { value: '娱乐' } });
    await click(screen.getByRole('button', { name: /创建并选择文件夹/ }));

    await waitFor(() => expect(dashboard().tabs).toHaveLength(2));
    const created = dashboard().tabs[1];
    expect(created.name).toBe('娱乐');
    expect(dashboard().activeTabId).toBe(created.id);
    expect(screen.getByRole('dialog', { name: '为「娱乐」选择文件夹' })).toBeInTheDocument();

    await click(screen.getByRole('checkbox', { name: /学习/ }));
    await click(screen.getByRole('button', { name: '保存到页签' }));

    await waitFor(() => expect(dashboard().tabs[1].folderIds).toEqual(['f2']));
    expect(screen.queryByRole('dialog', { name: '为「娱乐」选择文件夹' })).not.toBeInTheDocument();
    expect(store.getState().toasts.at(-1)?.message).toBe('「娱乐」现在展示 1 个文件夹');
    expect(screen.getByRole('heading', { name: '学习' })).toBeInTheDocument();
  });

  it('取消新建页签不会改动设置', async () => {
    await renderApp();
    await click(screen.getByRole('button', { name: '新建页签' }));
    fireEvent.change(screen.getByLabelText('页签名称'), { target: { value: '娱乐' } });
    await click(screen.getByRole('button', { name: '取消' }));

    expect(screen.queryByRole('dialog', { name: '新建页签' })).not.toBeInTheDocument();
    expect(dashboard().tabs).toEqual(TABS);
  });

  it('重命名页签后写回新名称', async () => {
    await renderApp();
    await click(screen.getByRole('button', { name: '重命名页签 工作' }));

    const input = screen.getByLabelText('页签名称');
    expect(input).toHaveValue('工作');
    fireEvent.change(input, { target: { value: '日常' } });
    await click(screen.getByRole('button', { name: /保存名称/ }));

    await waitFor(() => expect(dashboard().tabs[0].name).toBe('日常'));
    expect(screen.queryByRole('dialog', { name: '重命名页签' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /日常/ })).toBeInTheDocument();
    expect((await getBackend().storageGet<Settings>(SETTINGS_KEY))?.dashboard.tabs[0].name).toBe('日常');
  });

  it('重命名为空白时按钮禁用且回车不提交', async () => {
    await renderApp();
    await click(screen.getByRole('button', { name: '重命名页签 工作' }));
    const input = screen.getByLabelText('页签名称');
    fireEvent.change(input, { target: { value: '  ' } });

    const submit = screen.getByRole('button', { name: /保存名称/ });
    expect(submit).toBeDisabled();
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(dashboard().tabs[0].name).toBe('工作');
    expect(screen.getByRole('dialog', { name: '重命名页签' })).toBeInTheDocument();
  });

  it('删除页签确认框取消后保留原配置', async () => {
    await seedSettings({ tabs: TWO_TABS });
    await renderApp();
    await click(screen.getByRole('button', { name: '删除页签 工作' }));

    expect(screen.getByRole('dialog', { name: '删除页签「工作」' })).toBeInTheDocument();
    await click(screen.getByRole('button', { name: '取消' }));

    expect(screen.queryByRole('dialog', { name: '删除页签「工作」' })).not.toBeInTheDocument();
    expect(dashboard().tabs).toEqual(TWO_TABS);
    expect(dashboard().activeTabId).toBe('tab-1');
  });

  it('确认删除页签后移除配置并把激活项回退到第一个页签', async () => {
    await seedSettings({ tabs: TWO_TABS });
    await renderApp();
    await click(screen.getByRole('button', { name: '删除页签 工作' }));
    await click(screen.getByRole('button', { name: '删除页签'}));

    await waitFor(() => expect(dashboard().tabs.map((tab) => tab.id)).toEqual(['tab-2']));
    expect(dashboard().activeTabId).toBe('tab-2');
    expect(screen.queryByRole('dialog', { name: '删除页签「工作」' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /学习/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('确认框打开期间别处改过的页签不会被删除操作覆盖', async () => {
    // 确认框打开后 onConfirm 仍拿着打开那一刻的页签快照：若整体覆盖写回，
    // 期间在管理台（另一个页面）加进网站组的改动会被冲掉
    await seedSettings({ tabs: TWO_TABS });
    await renderApp();
    await click(screen.getByRole('button', { name: '删除页签 工作' }));

    const added: SiteGroup = { id: 'g1', name: '课程', bookmarkIds: ['b3'] };
    await act(async () => {
      await saveSettings({ dashboard: { tabs: [{ ...TWO_TABS[1], siteGroups: [added] }] } });
      store.setState({ settings: await loadSettings() });
    });
    await click(screen.getByRole('button', { name: '删除页签' }));

    await waitFor(() => expect(dashboard().tabs.map((tab) => tab.id)).toEqual(['tab-2']));
    expect(dashboard().tabs[0].siteGroups).toEqual([added]);
    expect((await getBackend().storageGet<Settings>(SETTINGS_KEY))?.dashboard.tabs[0].siteGroups).toEqual([added]);
  });
});

describe('newtab App 文件夹选择与书签编辑', () => {
  it('文件夹选择器全不选后保存，首页回到引导空态', async () => {
    await renderApp();
    await click(screen.getByRole('button', { name: '选择文件夹' }));

    const dialog = screen.getByRole('dialog', { name: '为「工作」选择文件夹' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /工作/ })).toHaveAttribute('aria-checked', 'true');

    await click(screen.getByRole('button', { name: '全不选' }));
    await click(screen.getByRole('button', { name: '保存到页签' }));

    await waitFor(() => expect(dashboard().tabs[0].folderIds).toEqual([]));
    expect(screen.getByText('这个页签还没有选择文件夹')).toBeInTheDocument();
    expect(store.getState().toasts.at(-1)?.message).toBe('「工作」现在展示 0 个文件夹');
  });

  it('文件夹选择器取消后不写回勾选结果', async () => {
    await renderApp();
    await click(screen.getByRole('button', { name: '选择文件夹' }));
    await click(screen.getByRole('checkbox', { name: /学习/ }));
    expect(screen.getByText('已选 2 个')).toBeInTheDocument();

    await click(screen.getByRole('button', { name: '取消' }));
    expect(dashboard().tabs[0].folderIds).toEqual(['f1']);
    expect(screen.queryByRole('dialog', { name: '为「工作」选择文件夹' })).not.toBeInTheDocument();
  });

  it('编辑书签打开详情抽屉，取消删除后书签仍在', async () => {
    await renderApp();
    await click(screen.getByLabelText('编辑 项目看板'));
    expect(screen.getByRole('dialog', { name: '项目看板' })).toBeInTheDocument();

    await click(screen.getByRole('button', { name: '删除'}));
    expect(screen.getByRole('dialog', { name: '删除 1 项' })).toBeInTheDocument();
    expect(screen.getByText('项目看板', { selector: 'span' })).toBeInTheDocument();

    await click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog', { name: '删除 1 项' })).not.toBeInTheDocument();
    expect(store.getState().flat.some((item) => item.id === 'b1')).toBe(true);
    expect(screen.getByLabelText('打开 项目看板')).toBeInTheDocument();
  });

  it('确认删除书签后从首页移除并给出可撤销提示', async () => {
    await renderApp();
    await click(screen.getByLabelText('编辑 项目看板'));
    await click(screen.getByRole('button', { name: '删除'}));
    await click(screen.getByRole('button', { name: '确认删除' }));

    await waitFor(() => expect(store.getState().flat.some((item) => item.id === 'b1')).toBe(false));
    expect(screen.queryByLabelText('打开 项目看板')).not.toBeInTheDocument();
    expect(store.getState().toasts.at(-1)?.message).toBe('已删除 1 项，可在回收站恢复');
    expect(screen.getByRole('button', { name: '撤销' })).toBeInTheDocument();
  });
});