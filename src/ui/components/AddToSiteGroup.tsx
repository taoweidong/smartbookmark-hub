import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import {
  MAX_SITES_PER_GROUP,
  MAX_SITE_GROUPS_PER_TAB,
  addSiteGroup,
  addSitesToGroup,
  indexById,
  removeSiteFromGroup,
  resolveSites,
  siteGroupsOf,
  withSiteGroups,
} from '@/core/siteGroups';
import { store, useApp } from '@/core/store';
import type { DashboardTab, FlatBookmark, SiteGroup } from '@/core/types';
import { folderHue } from '../folderHue';
import { Modal } from './Modal';

/**
 * 「加入常用组」选择弹窗：首页卡片星标（只列当前页签的分组）与管理台行/批量操作（列全部页签）共用。
 * 点选分组即加入并关闭，也可就地新建分组。由父组件按需挂载。
 */
export function AddToSiteGroup({
  bookmarks,
  tabs,
  onClose,
  onAdded,
}: {
  /** 要加入的书签；重复传入同一条只算一次 */
  bookmarks: FlatBookmark[];
  /** 作用域内的页签 */
  tabs: DashboardTab[];
  onClose(): void;
  /** 成功加入后回调（管理台用它清空批量选择） */
  onAdded?(tabId: string, groupId: string): void;
}) {
  const flat = useApp((state) => state.flat);
  const byId = useMemo(() => indexById(flat), [flat]);
  const ids = useMemo(() => [...new Set(bookmarks.map((bookmark) => bookmark.id))], [bookmarks]);
  const scopes = tabs.flatMap((tab) => siteGroupsOf(tab).map((group) => ({ tab, group })));
  const multiTab = tabs.length > 1;

  // 作用域内还没有分组时直接展开新建表单，省一次点击
  const [creating, setCreating] = useState(scopes.length === 0);
  const [name, setName] = useState('');
  const [targetTabId, setTargetTabId] = useState(tabs[0]?.id ?? '');

  if (!ids.length) return null;

  const target = tabs.find((tab) => tab.id === targetTabId);
  const targetFull = target !== undefined && siteGroupsOf(target).length >= MAX_SITE_GROUPS_PER_TAB;
  const allFull = tabs.length > 0 && tabs.every((tab) => siteGroupsOf(tab).length >= MAX_SITE_GROUPS_PER_TAB);
  const fullTitle = multiTab
    ? `这些页签的分组都已达上限（${MAX_SITE_GROUPS_PER_TAB} 个）`
    : `「${tabs[0]?.name ?? ''}」的分组已达上限（${MAX_SITE_GROUPS_PER_TAB} 个）`;

  const addTo = async (tabId: string, groupId: string) => {
    const scope = scopes.find((item) => item.tab.id === tabId && item.group.id === groupId);
    if (!scope) return;
    // 所选书签里本来就在组内的不算「待加入」：否则会被误报成未加入
    const pending = ids.filter((id) => !scope.group.bookmarkIds.includes(id)).length;
    const label = scope.group.name;
    let added = 0;
    const ok = await store.getState().updateTabs((current) =>
      withSiteGroups(current, tabId, (groups) => {
        const before = groups.find((group) => group.id === groupId)?.bookmarkIds.length ?? 0;
        const next = addSitesToGroup(groups, groupId, ids);
        added = (next.find((group) => group.id === groupId)?.bookmarkIds.length ?? before) - before;
        return next;
      }),
    );
    if (!ok) return;
    if (added === 0) {
      // 行能点说明打开时还有空位：一条都没放进去，只能是这期间分组被写满了
      if (pending > 0) {
        store.getState().pushToast({ message: `「${label}」已满（${MAX_SITES_PER_GROUP} 个），无法加入`, tone: 'warning' });
      }
      return;
    }
    if (added < pending) {
      store.getState().pushToast({
        message: `「${label}」只剩 ${added} 个位置，加入了 ${added} 条，${pending - added} 条未加入`,
        tone: 'warning',
      });
    } else {
      store.getState().pushToast({
        message: ids.length === 1 ? `已加入「${label}」` : `已将 ${ids.length} 条书签加入「${label}」`,
        tone: 'success',
        undo: () =>
          void store.getState().updateTabs((current) =>
            withSiteGroups(current, tabId, (groups) => ids.reduce((next, id) => removeSiteFromGroup(next, groupId, id), groups)),
          ),
      });
    }
    onAdded?.(tabId, groupId);
    onClose();
  };

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed || !target || targetFull) return;
    const tabId = target.id;
    let createdId = '';
    const ok = await store.getState().updateTabs((current) =>
      withSiteGroups(current, tabId, (groups) => {
        const withGroup = addSiteGroup(groups, trimmed);
        if (withGroup === groups) return groups;
        createdId = withGroup[withGroup.length - 1].id;
        return addSitesToGroup(withGroup, createdId, ids);
      }),
    );
    if (!ok || !createdId) return;
    store.getState().pushToast({
      message:
        ids.length === 1 ? `已新建分组「${trimmed}」并加入` : `已新建分组「${trimmed}」并加入 ${ids.length} 条书签`,
      tone: 'success',
    });
    onAdded?.(tabId, createdId);
    onClose();
  };

  const row = ({ tab, group }: { tab: DashboardTab; group: SiteGroup }) => {
    const size = group.bookmarkIds.length;
    const allIn = ids.every((id) => group.bookmarkIds.includes(id));
    const full = size >= MAX_SITES_PER_GROUP;
    return (
      <button
        key={`${tab.id}:${group.id}`}
        type="button"
        className="tree-row w-full"
        disabled={allIn || full}
        aria-label={`${multiTab ? `${tab.name} › ` : ''}${group.name}，${resolveSites(group.bookmarkIds, byId).length} 个网站`}
        onClick={() => void addTo(tab.id, group.id)}
      >
        <span className="h-[8px] w-[8px] shrink-0 rounded-[2px]" style={{ background: folderHue(group.id) }} aria-hidden="true" />
        <span className="clamp-1 min-w-0 flex-1 text-left text-[12.5px] text-text-dim">
          {multiTab && <span className="text-text-faint">{tab.name} › </span>}
          {group.name}
        </span>
        {allIn ? (
          <span className="chip shrink-0">已在组内</span>
        ) : full ? (
          <span className="chip shrink-0">已满</span>
        ) : (
          <span className="mono shrink-0 text-[11px] text-text-faint">{resolveSites(group.bookmarkIds, byId).length}</span>
        )}
      </button>
    );
  };

  return (
    <Modal
      open
      title="加入常用组"
      subtitle={
        (ids.length === 1 ? `「${bookmarks[0].title}」` : `将 ${ids.length} 条书签`) +
        '加入常用组后显示在首页对应页签顶部，书签本身不会被改动。'
      }
      onClose={onClose}
      width={440}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          关闭
        </button>
      }
    >
      {scopes.length ? (
        <div className="space-y-0.5">{scopes.map(row)}</div>
      ) : (
        <p className="mb-2 text-[12px] text-text-faint">还没有常用网站组，起个名字创建：</p>
      )}

      {scopes.length > 0 && (
        <button
          type="button"
          className="btn btn-sm mt-2 w-full"
          disabled={allFull}
          title={allFull ? fullTitle : undefined}
          aria-expanded={creating}
          onClick={() => setCreating((value) => !value)}
        >
          <Plus size={12} aria-hidden="true" />
          新建分组
        </button>
      )}

      {creating && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {multiTab && (
            <select
              className="input w-auto py-[5px] text-[12px]"
              aria-label="放入页签"
              value={targetTabId}
              onChange={(event) => setTargetTabId(event.target.value)}
            >
              {tabs.map((tab) => (
                <option key={tab.id} value={tab.id}>
                  {tab.name}
                </option>
              ))}
            </select>
          )}
          <input
            className="input min-w-[140px] flex-1 py-[5px] text-[12.5px]"
            aria-label="新分组名称"
            placeholder="新分组名称"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              void create();
            }}
          />
          <button type="button" className="btn btn-sm btn-primary shrink-0" disabled={!name.trim() || targetFull} onClick={() => void create()}>
            创建并加入
          </button>
        </div>
      )}
      {creating && target && targetFull && (
        <p className="mt-1.5 text-[11px]" style={{ color: 'var(--danger)' }}>
          「{target.name}」的分组已达上限（{MAX_SITE_GROUPS_PER_TAB} 个），换个页签试试。
        </p>
      )}
    </Modal>
  );
}
