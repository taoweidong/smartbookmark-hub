import { describe, expect, it } from 'vitest';
import type { DashboardTab, FlatBookmark, SiteGroup } from './types';
import {
  MAX_SITES_PER_GROUP,
  MAX_SITE_GROUPS_PER_TAB,
  addSiteGroup,
  addSitesToGroup,
  collectSiteGroups,
  indexById,
  makeSiteGroup,
  moveSite,
  moveSiteGroup,
  removeSiteFromGroup,
  removeSiteGroup,
  resolveSites,
  sanitizeSiteGroups,
  shiftSite,
  shiftSiteGroup,
  siteGroupsOf,
  withSiteGroups,
} from './siteGroups';

const group = (id: string, bookmarkIds: string[] = []): SiteGroup => ({ id, name: `组${id}`, bookmarkIds });
const bookmark = (id: string): FlatBookmark => ({
  id,
  title: id,
  url: `https://${id}.example.com/`,
  parentId: '1',
  folderPath: ['书签栏'],
  dateAdded: 0,
});

describe('siteGroupsOf', () => {
  it('旧存档没有 siteGroups 字段时给出空数组', () => {
    expect(siteGroupsOf({})).toEqual([]);
  });

  it('有数据时原样返回同一个数组引用', () => {
    const groups = [group('g1', ['a'])];
    expect(siteGroupsOf({ siteGroups: groups })).toBe(groups);
  });
});

describe('sanitizeSiteGroups', () => {
  it('非数组一律视为非法，交由调用方丢弃该键', () => {
    expect(sanitizeSiteGroups(undefined)).toBeUndefined();
    expect(sanitizeSiteGroups('bad')).toBeUndefined();
    expect(sanitizeSiteGroups({ id: 'g1' })).toBeUndefined();
  });

  it('剔除缺字段的分组，合法分组保留并去重成员、丢弃非字符串 id', () => {
    const raw = [
      { id: 'g1', name: '开发', bookmarkIds: ['a', 'a', 7, 'b'] },
      null,
      { id: '', name: '无 id', bookmarkIds: [] },
      { id: 'g2', name: '缺成员', bookmarkIds: 'bad' },
      { name: '缺 id', bookmarkIds: [] },
    ];
    expect(sanitizeSiteGroups(raw)).toEqual([{ id: 'g1', name: '开发', bookmarkIds: ['a', 'b'] }]);
  });

  it('同一页签内重复的分组 id 只保留首个', () => {
    const raw = [
      { id: 'g1', name: '先', bookmarkIds: ['a'] },
      { id: 'g1', name: '后', bookmarkIds: ['b'] },
    ];
    expect(sanitizeSiteGroups(raw)).toEqual([{ id: 'g1', name: '先', bookmarkIds: ['a'] }]);
  });

  it('合法空数组原样保留（空数组也是合法状态）', () => {
    expect(sanitizeSiteGroups([])).toEqual([]);
  });
});

describe('makeSiteGroup / addSiteGroup', () => {
  it('新建分组带 grp_ 前缀 id、空成员，名称去首尾空白', () => {
    const created = makeSiteGroup('  开发常用  ');
    expect(created.id).toMatch(/^grp_/);
    expect(created.name).toBe('开发常用');
    expect(created.bookmarkIds).toEqual([]);
  });

  it('追加到末尾，空名称时原样返回', () => {
    const base = [group('g1')];
    const next = addSiteGroup(base, '设计');
    expect(next.map((item) => item.id)).toEqual(['g1', next[1].id]);
    expect(next[1].name).toBe('设计');
    expect(addSiteGroup(base, '   ')).toBe(base);
  });

  it('达到页签分组上限后不再追加', () => {
    const full = Array.from({ length: MAX_SITE_GROUPS_PER_TAB }, (_, index) => group(`g${index}`));
    expect(addSiteGroup(full, '新组')).toBe(full);
  });
});

describe('removeSiteGroup', () => {
  it('删除指定分组；分组不存在时原样返回', () => {
    const base = [group('g1'), group('g2')];
    expect(removeSiteGroup(base, 'g1')).toEqual([group('g2')]);
    expect(removeSiteGroup(base, 'ghost')).toBe(base);
  });
});

describe('moveSiteGroup / shiftSiteGroup', () => {
  const ids = (groups: SiteGroup[]) => groups.map((item) => item.id);

  it('拖到后面的分组上落到其位置', () => {
    expect(ids(moveSiteGroup([group('a'), group('b'), group('c')], 'a', 'c'))).toEqual(['b', 'c', 'a']);
  });

  it('拖到前面的分组上落到其位置', () => {
    expect(ids(moveSiteGroup([group('a'), group('b'), group('c')], 'c', 'a'))).toEqual(['c', 'a', 'b']);
  });

  it('拖到自身或任一端不存在时原样返回', () => {
    const base = [group('a'), group('b')];
    expect(moveSiteGroup(base, 'a', 'a')).toBe(base);
    expect(moveSiteGroup(base, 'ghost', 'a')).toBe(base);
    expect(moveSiteGroup(base, 'a', 'ghost')).toBe(base);
  });

  it('上下移动与相邻分组交换，越界时原样返回', () => {
    expect(ids(shiftSiteGroup([group('a'), group('b'), group('c')], 'c', -1))).toEqual(['a', 'c', 'b']);
    expect(ids(shiftSiteGroup([group('a'), group('b'), group('c')], 'a', 1))).toEqual(['b', 'a', 'c']);
    const base = [group('a'), group('b')];
    expect(shiftSiteGroup(base, 'a', -1)).toBe(base);
    expect(shiftSiteGroup(base, 'b', 1)).toBe(base);
  });
});

describe('addSitesToGroup / removeSiteFromGroup', () => {
  it('按传入顺序追加，组内去重', () => {
    const next = addSitesToGroup([group('g1', ['a'])], 'g1', ['b', 'a', 'c', 'b']);
    expect(next[0].bookmarkIds).toEqual(['a', 'b', 'c']);
  });

  it('达到每组上限即停，不丢已写入的部分', () => {
    const full = Array.from({ length: MAX_SITES_PER_GROUP - 1 }, (_, index) => `s${index}`);
    const next = addSitesToGroup([group('g1', full)], 'g1', ['last', 'overflow']);
    expect(next[0].bookmarkIds).toHaveLength(MAX_SITES_PER_GROUP);
    expect(next[0].bookmarkIds.at(-1)).toBe('last');
  });

  it('全部已在组内或分组不存在时原样返回', () => {
    const base = [group('g1', ['a'])];
    expect(addSitesToGroup(base, 'g1', ['a'])).toBe(base);
    expect(addSitesToGroup(base, 'ghost', ['x'])).toBe(base);
  });

  it('移除成员；成员或分组不存在时原样返回', () => {
    expect(removeSiteFromGroup([group('g1', ['a', 'b'])], 'g1', 'a')[0].bookmarkIds).toEqual(['b']);
    const base = [group('g1', ['a'])];
    expect(removeSiteFromGroup(base, 'g1', 'ghost')).toBe(base);
    expect(removeSiteFromGroup(base, 'ghost', 'a')).toBe(base);
  });
});

describe('moveSite（拖拽磁贴）', () => {
  it('组内向后拖落到目标位置', () => {
    const next = moveSite([group('g1', ['a', 'b', 'c'])], { groupId: 'g1', bookmarkId: 'a' }, { groupId: 'g1', bookmarkId: 'c' });
    expect(next[0].bookmarkIds).toEqual(['b', 'c', 'a']);
  });

  it('组内向前拖落到目标位置', () => {
    const next = moveSite([group('g1', ['a', 'b', 'c'])], { groupId: 'g1', bookmarkId: 'c' }, { groupId: 'g1', bookmarkId: 'a' });
    expect(next[0].bookmarkIds).toEqual(['c', 'a', 'b']);
  });

  it('拖到自身、落在同组空白处时原样返回', () => {
    const base = [group('g1', ['a', 'b'])];
    expect(moveSite(base, { groupId: 'g1', bookmarkId: 'a' }, { groupId: 'g1', bookmarkId: 'a' })).toBe(base);
    expect(moveSite(base, { groupId: 'g1', bookmarkId: 'a' }, { groupId: 'g1' })).toBe(base);
  });

  it('跨组拖到目标磁贴上：从来源移除并插入目标位置', () => {
    const next = moveSite(
      [group('g1', ['a', 'b']), group('g2', ['x', 'y'])],
      { groupId: 'g1', bookmarkId: 'a' },
      { groupId: 'g2', bookmarkId: 'y' },
    );
    expect(next[0].bookmarkIds).toEqual(['b']);
    expect(next[1].bookmarkIds).toEqual(['x', 'a', 'y']);
  });

  it('跨组拖到组空白处：追加到目标组末尾', () => {
    const next = moveSite([group('g1', ['a']), group('g2', ['x'])], { groupId: 'g1', bookmarkId: 'a' }, { groupId: 'g2' });
    expect(next[0].bookmarkIds).toEqual([]);
    expect(next[1].bookmarkIds).toEqual(['x', 'a']);
  });

  it('目标组已有该书签时只从来源移除，不重复插入', () => {
    const next = moveSite([group('g1', ['a']), group('g2', ['a', 'x'])], { groupId: 'g1', bookmarkId: 'a' }, { groupId: 'g2' });
    expect(next[0].bookmarkIds).toEqual([]);
    expect(next[1].bookmarkIds).toEqual(['a', 'x']);
  });

  it('目标组已满时不做任何改动', () => {
    const full = Array.from({ length: MAX_SITES_PER_GROUP }, (_, index) => `s${index}`);
    const base = [group('g1', ['a']), group('g2', full)];
    expect(moveSite(base, { groupId: 'g1', bookmarkId: 'a' }, { groupId: 'g2' })).toBe(base);
  });

  it('来源磁贴、来源组或目标组不存在时原样返回', () => {
    const base = [group('g1', ['a']), group('g2', ['x'])];
    expect(moveSite(base, { groupId: 'g1', bookmarkId: 'ghost' }, { groupId: 'g2' })).toBe(base);
    expect(moveSite(base, { groupId: 'ghost', bookmarkId: 'a' }, { groupId: 'g2' })).toBe(base);
    expect(moveSite(base, { groupId: 'g1', bookmarkId: 'a' }, { groupId: 'ghost' })).toBe(base);
  });
});

describe('shiftSite（键盘上下移动）', () => {
  it('与相邻磁贴交换位置', () => {
    const base = [group('g1', ['a', 'b', 'c'])];
    expect(shiftSite(base, 'g1', 'c', -1)[0].bookmarkIds).toEqual(['a', 'c', 'b']);
    expect(shiftSite(base, 'g1', 'a', 1)[0].bookmarkIds).toEqual(['b', 'a', 'c']);
  });

  it('越界或磁贴不存在时原样返回', () => {
    const base = [group('g1', ['a', 'b'])];
    expect(shiftSite(base, 'g1', 'a', -1)).toBe(base);
    expect(shiftSite(base, 'g1', 'b', 1)).toBe(base);
    expect(shiftSite(base, 'g1', 'ghost', 1)).toBe(base);
  });
});

describe('resolveSites / indexById', () => {
  it('按 bookmarkIds 顺序解析，已删除的书签跳过', () => {
    const byId = indexById([bookmark('a'), bookmark('b'), bookmark('c')]);
    expect(resolveSites(['c', 'deleted', 'a'], byId).map((item) => item.id)).toEqual(['c', 'a']);
  });

  it('空输入给出空结果', () => {
    expect(resolveSites([], indexById([bookmark('a')]))).toEqual([]);
    expect(resolveSites(['a'], indexById([]))).toEqual([]);
  });
});

describe('withSiteGroups', () => {
  it('只替换目标页签的网站组，其余页签保持同一引用', () => {
    const other: DashboardTab = { id: 't2', name: '学习', folderIds: [] };
    const tabs: DashboardTab[] = [{ id: 't1', name: '工作', folderIds: ['1'] }, other];

    const next = withSiteGroups(tabs, 't1', (groups) => addSiteGroup(groups, '开发'));

    expect(next[0]).toEqual({ id: 't1', name: '工作', folderIds: ['1'], siteGroups: [expect.objectContaining({ name: '开发' })] });
    expect(next[1]).toBe(other);
  });

  it('页签不存在或变换原样返回时给出同一个页签数组', () => {
    const tabs: DashboardTab[] = [{ id: 't1', name: '工作', folderIds: [] }];
    expect(withSiteGroups(tabs, 'ghost', (groups) => [...groups, group('g1')])).toBe(tabs);
    expect(withSiteGroups(tabs, 't1', (groups) => groups)).toBe(tabs);
  });
});

describe('collectSiteGroups', () => {
  it('按页签顺序汇总所有分组，跳过没有分组的页签', () => {
    const tabs: DashboardTab[] = [
      { id: 't1', name: '工作', folderIds: [], siteGroups: [group('g1'), group('g2')] },
      { id: 't2', name: '学习', folderIds: [] },
      { id: 't3', name: '生活', folderIds: [], siteGroups: [group('g3')] },
    ];
    expect(collectSiteGroups(tabs).map((item) => item.id)).toEqual(['g1', 'g2', 'g3']);
  });

  it('没有分组时给出空数组', () => {
    expect(collectSiteGroups([{ id: 't1', name: '工作', folderIds: [] }])).toEqual([]);
  });
});
