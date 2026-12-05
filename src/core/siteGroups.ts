import { uid } from './format';
import type { DashboardTab, FlatBookmark, SiteGroup } from './types';

/** 每个页签的常用网站组上限：再多就偏离「一页可见」的初衷 */
export const MAX_SITE_GROUPS_PER_TAB = 12;
/** 每组网站数上限：首页不做折叠，成员全量平铺 */
export const MAX_SITES_PER_GROUP = 48;

/** 磁贴在网站组里的位置；bookmarkId 省略表示「该组末尾」 */
export interface SitePosition {
  groupId: string;
  bookmarkId?: string;
}

/** 读取页签的网站组：旧存档没有该字段，统一在这里兜底 */
export function siteGroupsOf(tab: Pick<DashboardTab, 'siteGroups'>): SiteGroup[] {
  return tab.siteGroups ?? [];
}

function isSiteGroup(value: unknown): value is SiteGroup {
  if (!value || typeof value !== 'object') return false;
  const group = value as Partial<SiteGroup>;
  return typeof group.id === 'string' && group.id.length > 0 && typeof group.name === 'string' && Array.isArray(group.bookmarkIds);
}

/**
 * 形状防御：整体非法返回 undefined（调用方据此丢弃该键），否则逐组清洗——
 * 剔除缺字段的分组与重复的分组 id，成员去重并丢弃非字符串 id。
 */
export function sanitizeSiteGroups(raw: unknown): SiteGroup[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SiteGroup[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isSiteGroup(item) || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push({
      id: item.id,
      name: item.name,
      bookmarkIds: [...new Set(item.bookmarkIds.filter((id): id is string => typeof id === 'string'))],
    });
  }
  return out;
}

export function makeSiteGroup(name: string): SiteGroup {
  const trimmed = name.trim();
  return { id: uid('grp'), name: trimmed || '未命名分组', bookmarkIds: [] };
}

/** 追加新组；名称为空白或已达页签上限时原样返回 */
export function addSiteGroup(groups: SiteGroup[], name: string): SiteGroup[] {
  if (!name.trim() || groups.length >= MAX_SITE_GROUPS_PER_TAB) return groups;
  return [...groups, makeSiteGroup(name)];
}

/** 只替换被改动的分组；transform 原样返回时整组保持原引用，便于上层跳过写盘 */
function updateGroup(groups: SiteGroup[], id: string, transform: (group: SiteGroup) => SiteGroup): SiteGroup[] {
  const index = groups.findIndex((group) => group.id === id);
  if (index < 0) return groups;
  const updated = transform(groups[index]);
  if (updated === groups[index]) return groups;
  const next = [...groups];
  next[index] = updated;
  return next;
}

export function removeSiteGroup(groups: SiteGroup[], id: string): SiteGroup[] {
  return groups.some((group) => group.id === id) ? groups.filter((group) => group.id !== id) : groups;
}

/** 把 from 位置的元素摘下插到 to 位置（后端按「先摘除再插入」解释下标，同 TabStrip 拖拽） */
function placed<T>(items: T[], from: number, to: number): T[] {
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** 拖拽分组：source 落到 target 当前所在位置 */
export function moveSiteGroup(groups: SiteGroup[], sourceId: string, targetId: string): SiteGroup[] {
  if (sourceId === targetId) return groups;
  const from = groups.findIndex((group) => group.id === sourceId);
  const to = groups.findIndex((group) => group.id === targetId);
  if (from < 0 || to < 0) return groups;
  return placed(groups, from, to);
}

/** 键盘上下移动分组，越界时原样返回 */
export function shiftSiteGroup(groups: SiteGroup[], id: string, offset: -1 | 1): SiteGroup[] {
  const from = groups.findIndex((group) => group.id === id);
  const to = from + offset;
  if (from < 0 || to < 0 || to >= groups.length) return groups;
  const next = [...groups];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** 追加成员：按传入顺序、组内去重，达到每组上限即停 */
export function addSitesToGroup(groups: SiteGroup[], id: string, bookmarkIds: string[]): SiteGroup[] {
  return updateGroup(groups, id, (group) => {
    const known = new Set(group.bookmarkIds);
    const added: string[] = [];
    for (const bookmarkId of bookmarkIds) {
      if (group.bookmarkIds.length + added.length >= MAX_SITES_PER_GROUP) break;
      if (typeof bookmarkId !== 'string' || !bookmarkId || known.has(bookmarkId)) continue;
      known.add(bookmarkId);
      added.push(bookmarkId);
    }
    return added.length ? { ...group, bookmarkIds: [...group.bookmarkIds, ...added] } : group;
  });
}

export function removeSiteFromGroup(groups: SiteGroup[], id: string, bookmarkId: string): SiteGroup[] {
  return updateGroup(groups, id, (group) =>
    group.bookmarkIds.includes(bookmarkId)
      ? { ...group, bookmarkIds: group.bookmarkIds.filter((item) => item !== bookmarkId) }
      : group,
  );
}

/**
 * 拖拽磁贴：source 落到 target 所在位置；target 不带 bookmarkId（组标题或空白处）时追加到该组末尾。
 * 目标组已满时不做任何改动，由界面提示。
 */
export function moveSite(groups: SiteGroup[], source: SitePosition & { bookmarkId: string }, target: SitePosition): SiteGroup[] {
  const fromGroup = groups.find((group) => group.id === source.groupId);
  if (!fromGroup) return groups;
  const from = fromGroup.bookmarkIds.indexOf(source.bookmarkId);
  if (from < 0) return groups;

  if (target.groupId === source.groupId) {
    if (target.bookmarkId === undefined || target.bookmarkId === source.bookmarkId) return groups;
    const to = fromGroup.bookmarkIds.indexOf(target.bookmarkId);
    if (to < 0) return groups;
    return updateGroup(groups, source.groupId, (group) => ({ ...group, bookmarkIds: placed(group.bookmarkIds, from, to) }));
  }

  const toGroup = groups.find((group) => group.id === target.groupId);
  if (!toGroup) return groups;
  const alreadyThere = toGroup.bookmarkIds.includes(source.bookmarkId);
  // 同一本书签已在目标组：只从来源移除，保留它在目标组里的现有位置
  if (!alreadyThere && toGroup.bookmarkIds.length >= MAX_SITES_PER_GROUP) return groups;

  return groups.map((group) => {
    if (group.id === source.groupId) {
      return { ...group, bookmarkIds: group.bookmarkIds.filter((item) => item !== source.bookmarkId) };
    }
    if (group.id !== target.groupId || alreadyThere) return group;
    const bookmarkIds = [...group.bookmarkIds];
    const to = target.bookmarkId === undefined ? -1 : bookmarkIds.indexOf(target.bookmarkId);
    bookmarkIds.splice(to < 0 ? bookmarkIds.length : to, 0, source.bookmarkId);
    return { ...group, bookmarkIds };
  });
}

/** 键盘上下移动磁贴，越界时原样返回 */
export function shiftSite(groups: SiteGroup[], groupId: string, bookmarkId: string, offset: -1 | 1): SiteGroup[] {
  return updateGroup(groups, groupId, (group) => {
    const from = group.bookmarkIds.indexOf(bookmarkId);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= group.bookmarkIds.length) return group;
    return { ...group, bookmarkIds: placed(group.bookmarkIds, from, to) };
  });
}

/** 按 bookmarkIds 顺序解析出仍存在的书签：被删除的书签直接跳过，不改写设置 */
export function resolveSites(ids: string[], byId: Map<string, FlatBookmark>): FlatBookmark[] {
  const out: FlatBookmark[] = [];
  for (const id of ids) {
    const bookmark = byId.get(id);
    if (bookmark) out.push(bookmark);
  }
  return out;
}

export function indexById(flat: FlatBookmark[]): Map<string, FlatBookmark> {
  return new Map(flat.map((bookmark) => [bookmark.id, bookmark]));
}

/**
 * 把某个页签的网站组替换为 transform 的结果，其余页签原样保留。
 * 页签不存在或 transform 原样返回时给出同一个页签数组，store.updateTabs 据此跳过写盘。
 */
export function withSiteGroups(
  tabs: DashboardTab[],
  tabId: string,
  transform: (groups: SiteGroup[]) => SiteGroup[],
): DashboardTab[] {
  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.id !== tabId) return tab;
    const current = siteGroupsOf(tab);
    const groups = transform(current);
    if (groups === current) return tab;
    changed = true;
    return { ...tab, siteGroups: groups };
  });
  return changed ? next : tabs;
}

/** 按页签顺序汇总全部分组（恢复默认设置时把网站组归并进默认页签用） */
export function collectSiteGroups(tabs: DashboardTab[]): SiteGroup[] {
  return tabs.flatMap((tab) => siteGroupsOf(tab));
}
