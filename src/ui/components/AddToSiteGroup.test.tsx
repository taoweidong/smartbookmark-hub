import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBackend } from '@/core/backend';
import { defaultSettings, loadSettings, saveSettings } from '@/core/settings';
import { MAX_SITES_PER_GROUP, MAX_SITE_GROUPS_PER_TAB } from '@/core/siteGroups';
import { store } from '@/core/store';
import type { FlatBookmark, SiteGroup } from '@/core/types';
import { AddToSiteGroup } from './AddToSiteGroup';
import { Toasts } from './Toasts';

const TITLES: Record<string, string> = { b1: '项目看板', b2: '周报文档', b3: 'MDN', b4: 'Figma' };
const FLAT: FlatBookmark[] = Object.keys(TITLES).map((id, index) => ({
  id,
  title: TITLES[id],
  url: `https://${id}.example.com/`,
  parentId: 'f1',
  folderPath: ['书签栏', '工作'],
  dateAdded: 1700000000000 + index,
}));

const DEV: SiteGroup = { id: 'g1', name: '开发', bookmarkIds: ['b1'] };
const DESIGN: SiteGroup = { id: 'g2', name: '设计', bookmarkIds: [] };
const COURSE: SiteGroup = { id: 'g3', name: '课程', bookmarkIds: [] };

const WORK = { id: 'tab-1', name: '工作', folderIds: [], siteGroups: [DEV, DESIGN] };
const STUDY = { id: 'tab-2', name: '学习', folderIds: [], siteGroups: [COURSE] };

type Tabs = { id: string; name: string; folderIds: string[]; siteGroups?: SiteGroup[] }[];

async function seed(tabs: Tabs, flat: FlatBookmark[] = FLAT) {
  await saveSettings({
    dashboard: { ...defaultSettings().dashboard, seeded: true, tabs, activeTabId: tabs[0]?.id ?? '' },
  });
  store.setState({ flat, loading: false, settings: await loadSettings() });
}

const groupsOf = async (tabId: string) =>
  (await loadSettings()).dashboard.tabs.find((tab) => tab.id === tabId)?.siteGroups ?? [];

function renderPicker(bookmarks: FlatBookmark[], tabs: Tabs, extra: Partial<Parameters<typeof AddToSiteGroup>[0]> = {}) {
  const onClose = vi.fn();
  const onAdded = vi.fn();
  render(
    <>
      <AddToSiteGroup bookmarks={bookmarks} tabs={tabs} onClose={onClose} onAdded={onAdded} {...extra} />
      <Toasts />
    </>,
  );
  return { onClose, onAdded };
}

const dialog = () => screen.getByRole('dialog', { name: '加入常用组' });
const clickIn = async (node: Element) => {
  await act(async () => {
    fireEvent.click(node);
  });
};

beforeEach(async () => {
  await seed([WORK, STUDY]);
});

describe('AddToSiteGroup 选择已有分组', () => {
  it('单页签作用域只列该页签的分组；点选即加入、提示并关闭', async () => {
    const { onClose, onAdded } = renderPicker([FLAT[1]], [WORK]);

    expect(dialog().textContent).toContain('「周报文档」');
    expect(within(dialog()).getAllByRole('button', { name: /个网站$/ })).toHaveLength(2);
    expect(within(dialog()).queryByRole('button', { name: /课程/ })).not.toBeInTheDocument();

    await clickIn(within(dialog()).getByRole('button', { name: /^设计，/ }));

    expect((await groupsOf('tab-1'))[1].bookmarkIds).toEqual(['b2']);
    expect(store.getState().toasts.at(-1)?.message).toBe('已加入「设计」');
    expect(onAdded).toHaveBeenCalledWith('tab-1', 'g2');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('多页签作用域的行名带页签，加入的是对应页签的分组', async () => {
    renderPicker([FLAT[1]], [WORK, STUDY]);

    await clickIn(within(dialog()).getByRole('button', { name: /^学习 › 课程，/ }));

    expect((await groupsOf('tab-2'))[0].bookmarkIds).toEqual(['b2']);
    expect((await groupsOf('tab-1'))[1].bookmarkIds).toEqual([]);
    expect(store.getState().toasts.at(-1)?.message).toBe('已加入「课程」');
  });

  it('批量加入：去重后一次写入，提示实际数量', async () => {
    renderPicker([FLAT[1], FLAT[2], FLAT[1]], [WORK]);

    await clickIn(within(dialog()).getByRole('button', { name: /^设计，/ }));

    expect((await groupsOf('tab-1'))[1].bookmarkIds).toEqual(['b2', 'b3']);
    expect(store.getState().toasts.at(-1)?.message).toBe('已将 2 条书签加入「设计」');
  });

  it('所选书签已全部在组内时该分组置灰，标注已在组内', () => {
    renderPicker([FLAT[0]], [WORK]);

    const row = within(dialog()).getByRole('button', { name: /^开发，/ });
    expect(row).toBeDisabled();
    expect(row.textContent).toContain('已在组内');
  });

  it('Toast 的撤销把刚加入的书签移出分组', async () => {
    renderPicker([FLAT[1]], [WORK]);
    await clickIn(within(dialog()).getByRole('button', { name: /^设计，/ }));
    expect((await groupsOf('tab-1'))[1].bookmarkIds).toEqual(['b2']);

    await clickIn(screen.getByRole('button', { name: '撤销' }));

    expect((await groupsOf('tab-1'))[1].bookmarkIds).toEqual([]);
  });

  it('分组已满时置灰并标注已满', async () => {
    const full = { ...DESIGN, bookmarkIds: Array.from({ length: MAX_SITES_PER_GROUP }, (_, index) => `f${index}`) };
    await seed([{ ...WORK, siteGroups: [DEV, full] }], []);
    renderPicker([FLAT[1]], [{ ...WORK, siteGroups: [DEV, full] }]);

    const row = within(dialog()).getByRole('button', { name: /^设计，/ });
    expect(row).toBeDisabled();
    expect(row.textContent).toContain('已满');
  });

  it('分组只剩部分空位时能放的先放，提示未加入数量', async () => {
    const nearlyFull = { ...DESIGN, bookmarkIds: Array.from({ length: MAX_SITES_PER_GROUP - 1 }, (_, index) => `f${index}`) };
    await seed([{ ...WORK, siteGroups: [DEV, nearlyFull] }]);
    renderPicker([FLAT[1], FLAT[2]], [{ ...WORK, siteGroups: [DEV, nearlyFull] }]);

    await clickIn(within(dialog()).getByRole('button', { name: /^设计，/ }));

    expect((await groupsOf('tab-1'))[1].bookmarkIds).toHaveLength(MAX_SITES_PER_GROUP);
    expect((await groupsOf('tab-1'))[1].bookmarkIds.at(-1)).toBe('b2');
    expect(store.getState().toasts.at(-1)?.message).toBe('「设计」只剩 1 个位置，加入了 1 条，1 条未加入');
  });

  it('所选书签有一部分本来就在组内时只补新增的，不误报未加入', async () => {
    renderPicker([FLAT[0], FLAT[1]], [WORK]); // b1 已在「开发」里

    await clickIn(within(dialog()).getByRole('button', { name: /^开发，/ }));

    expect((await groupsOf('tab-1'))[0].bookmarkIds).toEqual(['b1', 'b2']);
    expect(store.getState().toasts.at(-1)?.message).toBe('已将 2 条书签加入「开发」');
  });

  it('点击时分组已被写满（界面快照已过期）则提示已满，弹窗保留', async () => {
    // 存储里「设计」已满，但传给弹窗的页签快照还差一个位置：行可点，实际放不进去
    const full = { ...DESIGN, bookmarkIds: Array.from({ length: MAX_SITES_PER_GROUP }, (_, index) => `f${index}`) };
    const nearlyFull = { ...DESIGN, bookmarkIds: full.bookmarkIds.slice(0, -1) };
    await seed([{ ...WORK, siteGroups: [DEV, full] }]);
    const { onClose } = renderPicker([FLAT[1]], [{ ...WORK, siteGroups: [DEV, nearlyFull] }]);

    await clickIn(within(dialog()).getByRole('button', { name: /^设计，/ }));

    expect((await groupsOf('tab-1'))[1].bookmarkIds).toHaveLength(MAX_SITES_PER_GROUP);
    expect(store.getState().toasts.at(-1)?.message).toBe(`「设计」已满（${MAX_SITES_PER_GROUP} 个），无法加入`);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('写盘失败时弹窗保留并提示错误', async () => {
    const { onClose } = renderPicker([FLAT[1]], [WORK]);
    vi.spyOn(getBackend(), 'storageSet').mockRejectedValue(new Error('存储配额已满'));

    await clickIn(within(dialog()).getByRole('button', { name: /^设计，/ }));

    expect(onClose).not.toHaveBeenCalled();
    expect(store.getState().toasts.at(-1)?.message).toBe('存储配额已满');
  });
});

describe('AddToSiteGroup 新建分组并加入', () => {
  it('作用域内还没有分组时直接显示新建表单', async () => {
    const empty = { id: 'tab-3', name: '生活', folderIds: [], siteGroups: [] };
    await seed([empty]);
    const { onClose } = renderPicker([FLAT[3]], [empty]);

    expect(within(dialog()).getByText('还没有常用网站组，起个名字创建：')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('新分组名称'), { target: { value: ' 灵感 ' } });
    await clickIn(screen.getByRole('button', { name: '创建并加入' }));

    expect(await groupsOf('tab-3')).toEqual([expect.objectContaining({ name: '灵感', bookmarkIds: ['b4'] })]);
    expect(store.getState().toasts.at(-1)?.message).toBe('已新建分组「灵感」并加入');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('已有分组时表单默认收起，名称为空时不能提交', async () => {
    renderPicker([FLAT[1]], [WORK]);

    expect(screen.queryByLabelText('新分组名称')).not.toBeInTheDocument();
    await clickIn(screen.getByRole('button', { name: '新建分组' }));
    expect(screen.getByRole('button', { name: '创建并加入' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('新分组名称'), { target: { value: '设计灵感' } });
    await clickIn(screen.getByRole('button', { name: '创建并加入' }));

    expect((await groupsOf('tab-1')).map((group) => group.name)).toEqual(['开发', '设计', '设计灵感']);
    expect(store.getState().toasts.at(-1)?.message).toBe('已新建分组「设计灵感」并加入');
  });

  it('多页签时可选择放入哪个页签，只写入所选页签', async () => {
    renderPicker([FLAT[1]], [WORK, STUDY]);

    await clickIn(screen.getByRole('button', { name: '新建分组' }));
    fireEvent.change(screen.getByLabelText('新分组名称'), { target: { value: '前端课' } });
    fireEvent.change(screen.getByLabelText('放入页签'), { target: { value: 'tab-2' } });
    await clickIn(screen.getByRole('button', { name: '创建并加入' }));

    expect(await groupsOf('tab-2')).toEqual([COURSE, expect.objectContaining({ name: '前端课', bookmarkIds: ['b2'] })]);
    expect((await groupsOf('tab-1')).map((group) => group.name)).toEqual(['开发', '设计']);
  });

  it('唯一页签的分组已满时不能新建，并说明上限', async () => {
    const full = Array.from({ length: MAX_SITE_GROUPS_PER_TAB }, (_, index) => ({ id: `g${index}`, name: `组${index}`, bookmarkIds: [] }));
    const tabs = [{ ...WORK, siteGroups: full }];
    await seed(tabs);
    renderPicker([FLAT[1]], tabs);

    const create = screen.getByRole('button', { name: '新建分组' });
    expect(create).toBeDisabled();
    expect(create).toHaveAttribute('title', `「工作」的分组已达上限（${MAX_SITE_GROUPS_PER_TAB} 个）`);
  });

  it('多页签中默认页签已满时可换页签再新建', async () => {
    const full = Array.from({ length: MAX_SITE_GROUPS_PER_TAB }, (_, index) => ({ id: `g${index}`, name: `组${index}`, bookmarkIds: [] }));
    const tabs = [{ ...WORK, siteGroups: full }, STUDY];
    await seed(tabs);
    renderPicker([FLAT[1]], tabs);

    await clickIn(screen.getByRole('button', { name: '新建分组' }));
    fireEvent.change(screen.getByLabelText('新分组名称'), { target: { value: '新入' } });
    expect(screen.getByRole('button', { name: '创建并加入' })).toBeDisabled();
    expect(dialog().textContent).toContain('「工作」的分组已达上限');

    fireEvent.change(screen.getByLabelText('放入页签'), { target: { value: 'tab-2' } });
    await clickIn(screen.getByRole('button', { name: '创建并加入' }));

    expect(await groupsOf('tab-2')).toEqual([COURSE, expect.objectContaining({ name: '新入', bookmarkIds: ['b2'] })]);
  });
});
