import { useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, Check, Plus, Search, Trash2, X } from 'lucide-react';
import { bookmarksInFolder } from '@/core/bookmarks';
import { rankBookmarks } from '@/core/search';
import {
  MAX_SITES_PER_GROUP,
  MAX_SITE_GROUPS_PER_TAB,
  addSiteGroup,
  addSitesToGroup,
  indexById,
  removeSiteFromGroup,
  removeSiteGroup,
  resolveSites,
  shiftSite,
  shiftSiteGroup,
  siteGroupsOf,
  withSiteGroups,
} from '@/core/siteGroups';
import { store, useApp } from '@/core/store';
import type { FlatBookmark, SiteGroup } from '@/core/types';
import { Favicon } from '@/ui/components/Favicon';
import { Modal } from '@/ui/components/Modal';
import { folderHue } from '@/ui/folderHue';
import type { ManageField } from './SiteGroups';

const ROW_HEIGHT = 48;
/** 搜索候选上限：选择器里够用，也避免大库下逐键渲染过多行 */
const SEARCH_LIMIT = 200;
const ALL_FOLDERS = 'all';

/**
 * 常用网站组管理弹窗（草稿式）：打开时从 store 拷一份页签的网站组，
 * 左列增删与排序分组，右列编辑选中分组的成员，点「保存」才整体写回，取消不留痕。
 * 由父组件在 open 时才挂载，所以草稿初始值只需在挂载时读一次。
 */
export function SiteGroupManager({
  open,
  tabId,
  tabName,
  focusGroupId,
  focusField,
  onClose,
}: {
  open: boolean;
  tabId: string;
  tabName: string;
  /** 打开后优先选中的分组（从分区头「编辑」进入时带上） */
  focusGroupId?: string;
  /** 光标落到哪：从「添加网站」进入直接聚焦搜索框，从「编辑分组」进入聚焦分组名称 */
  focusField?: ManageField;
  onClose(): void;
}) {
  const [groups, setGroups] = useState<SiteGroup[]>(() =>
    siteGroupsOf(store.getState().settings.dashboard.tabs.find((tab) => tab.id === tabId) ?? {}),
  );
  const [initial] = useState(() => JSON.stringify(groups));
  const [selectedId, setSelectedId] = useState(() => focusGroupId ?? groups[0]?.id ?? '');
  const [newName, setNewName] = useState('');
  const [pendingDelete, setPendingDelete] = useState(false);
  const [query, setQuery] = useState('');
  const [folderId, setFolderId] = useState(ALL_FOLDERS);

  const flat = useApp((state) => state.flat);
  const tree = useApp((state) => state.tree);
  const folders = useApp((state) => state.folders);
  const entries = useApp((state) => state.entries);
  const byId = useMemo(() => indexById(flat), [flat]);

  const selected = groups.find((group) => group.id === selectedId);
  const selectedIndex = groups.findIndex((group) => group.id === selectedId);
  const members = useMemo(() => (selected ? resolveSites(selected.bookmarkIds, byId) : []), [selected, byId]);
  const memberIds = useMemo(() => new Set(selected?.bookmarkIds), [selected]);

  const searching = query.trim().length > 0;
  const candidates = useMemo(() => {
    const trimmed = query.trim();
    if (trimmed) {
      // 与搜索引擎同一套打分（标题/网址/拼音/标签），这里只取书签命中
      return rankBookmarks(entries, trimmed, SEARCH_LIMIT)
        .map((result) => byId.get(result.id))
        .filter((item): item is FlatBookmark => item !== undefined);
    }
    return folderId === ALL_FOLDERS ? flat : bookmarksInFolder(tree, folderId);
  }, [query, entries, byId, folderId, flat, tree]);

  const listRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const virtualizer = useVirtualizer({
    count: candidates.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  });

  const dirty = JSON.stringify(groups) !== initial;
  const hasBlankName = groups.some((group) => !group.name.trim());
  const atLimit = groups.length >= MAX_SITE_GROUPS_PER_TAB;

  const selectGroup = (id: string) => {
    setSelectedId(id);
    setPendingDelete(false);
    virtualizer.scrollToOffset(0);
  };

  const createGroup = () => {
    const next = addSiteGroup(groups, newName);
    if (next === groups) return;
    setGroups(next);
    setNewName('');
    setSelectedId(next[next.length - 1].id);
    setPendingDelete(false);
  };

  const removeGroup = (id: string) => {
    const index = groups.findIndex((group) => group.id === id);
    const next = removeSiteGroup(groups, id);
    setGroups(next);
    setPendingDelete(false);
    if (selectedId === id) setSelectedId(next[Math.min(index, next.length - 1)]?.id ?? '');
  };

  const requestRemove = (group: SiteGroup) => {
    // 有网站的分组删起来代价高：先出确认条；空分组直接移除
    if (resolveSites(group.bookmarkIds, byId).length) setPendingDelete(true);
    else removeGroup(group.id);
  };

  const toggleMember = (bookmarkId: string) => {
    if (!selected) return;
    if (selected.bookmarkIds.includes(bookmarkId)) {
      setGroups((current) => removeSiteFromGroup(current, selected.id, bookmarkId));
      return;
    }
    const next = addSitesToGroup(groups, selected.id, [bookmarkId]);
    if (next === groups) {
      store.getState().pushToast({
        message: `「${selected.name}」已满（${MAX_SITES_PER_GROUP} 个），不能再添加`,
        tone: 'warning',
      });
      return;
    }
    setGroups(next);
  };

  const save = async () => {
    // 书签已加载时顺手清掉悬空 id（书签被删除后留下的）；没加载出来则原样保存，避免误清空
    const existing = new Set(flat.map((item) => item.id));
    const next = groups.map((group) => ({
      ...group,
      name: group.name.trim(),
      bookmarkIds: existing.size ? group.bookmarkIds.filter((id) => existing.has(id)) : group.bookmarkIds,
    }));
    const ok = await store.getState().updateTabs((tabs) => withSiteGroups(tabs, tabId, () => next));
    if (!ok) return;
    store.getState().pushToast({ message: '已保存常用网站组', tone: 'success' });
    onClose();
  };

  return (
    <Modal
      open={open}
      title="常用网站组"
      subtitle={`网站组固定显示在首页「${tabName}」页签顶部，书签本身不会被改动。`}
      onClose={onClose}
      width={820}
      initialFocus={focusField === 'picker' ? searchRef : focusField === 'name' ? nameRef : undefined}
      footer={
        <>
          {hasBlankName ? (
            <span className="mr-auto text-[12px]" style={{ color: 'var(--danger)' }}>
              分组名称不能为空
            </span>
          ) : (
            <span className="mr-auto text-[12px] text-text-faint">{dirty ? '有未保存的改动' : ''}</span>
          )}
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn-primary" disabled={!dirty || hasBlankName} onClick={() => void save()}>
            <Check size={13} aria-hidden="true" />
            保存
          </button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-[220px_minmax(0,1fr)]">
        <div className="flex min-h-0 flex-col">
          <div className="flex items-center gap-1.5">
            <input
              className="input min-w-0 flex-1 py-[5px] text-[12.5px]"
              aria-label="新分组名称"
              placeholder="新分组名称，回车新建"
              value={newName}
              disabled={atLimit}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                createGroup();
              }}
            />
            <button type="button" className="btn btn-sm shrink-0" disabled={!newName.trim() || atLimit} onClick={createGroup}>
              <Plus size={12} aria-hidden="true" />
              新建
            </button>
          </div>
          {atLimit && (
            <p className="mt-1.5 text-[11px] text-text-faint">每个页签最多 {MAX_SITE_GROUPS_PER_TAB} 个分组。</p>
          )}

          <div className="mt-2 space-y-0.5" role="group" aria-label="分组列表">
            {groups.map((group) => {
              const count = resolveSites(group.bookmarkIds, byId).length;
              const active = group.id === selectedId;
              return (
                <button
                  key={group.id}
                  type="button"
                  className="tree-row w-full"
                  data-active={active}
                  aria-current={active ? 'true' : undefined}
                  aria-label={`${group.name || '未命名'}，${count} 个网站`}
                  onClick={() => selectGroup(group.id)}
                >
                  <span className="h-[8px] w-[8px] shrink-0 rounded-[2px]" style={{ background: folderHue(group.id) }} aria-hidden="true" />
                  <span className="clamp-1 min-w-0 flex-1 text-left text-[12.5px] text-text-dim">{group.name || '未命名'}</span>
                  <span className="mono shrink-0 text-[11px] text-text-faint">{count}</span>
                </button>
              );
            })}
            {!groups.length && (
              <p className="px-2 py-6 text-center text-[12.5px] leading-relaxed text-text-faint">还没有常用网站组，先在左侧新建一个。</p>
            )}
          </div>
        </div>

        {selected ? (
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <input
                ref={nameRef}
                className="input min-w-0 flex-1 py-[5px] text-[13px] font-semibold"
                aria-label="分组名称"
                value={selected.name}
                onChange={(event) =>
                  setGroups((current) => current.map((group) => (group.id === selectedId ? { ...group, name: event.target.value } : group)))
                }
              />
              <button
                type="button"
                className="icon-btn"
                aria-label={`上移分组 ${selected.name}`}
                disabled={selectedIndex <= 0}
                onClick={() => setGroups((current) => shiftSiteGroup(current, selected.id, -1))}
              >
                <ArrowUp size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={`下移分组 ${selected.name}`}
                disabled={selectedIndex < 0 || selectedIndex >= groups.length - 1}
                onClick={() => setGroups((current) => shiftSiteGroup(current, selected.id, 1))}
              >
                <ArrowDown size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn hover:!text-danger"
                aria-label={`删除分组 ${selected.name}`}
                onClick={() => requestRemove(selected)}
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </div>

            {pendingDelete && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-[5px] border px-3 py-2" style={{ borderColor: 'var(--danger)' }}>
                <p className="min-w-0 flex-1 text-[12px] text-text-dim">
                  删除分组「{selected.name}」？其中 {members.length} 个网站只是移出分组，书签本身不受影响。
                </p>
                <button type="button" className="btn btn-sm" onClick={() => setPendingDelete(false)}>
                  取消删除
                </button>
                <button type="button" className="btn btn-sm btn-danger" onClick={() => removeGroup(selected.id)}>
                  确认删除
                </button>
              </div>
            )}

            <div className="max-h-[200px] overflow-y-auto pr-1" role="group" aria-label="已添加的网站">
              <p className="label mb-1 flex items-baseline gap-1.5">
                已添加 <span className="mono text-text">{members.length}</span> 个网站
                <span className="text-[11px] font-normal text-text-faint">从上到下即展示顺序</span>
              </p>
              <div className="space-y-0.5">
                {members.map((bookmark, index) => (
                  <div
                    key={bookmark.id}
                    className="flex items-center gap-2 rounded-[5px] px-2 py-[3px] transition-colors duration-150 hover:bg-surface-2"
                  >
                    {/* 序号即首页上的展示顺序（从左到右、从上到下），对读屏隐藏 */}
                    <span className="mono w-4 shrink-0 text-right text-[11px] text-text-faint" aria-hidden="true">
                      {index + 1}
                    </span>
                    <Favicon url={bookmark.url} title={bookmark.title} size={18} />
                    <span className="min-w-0 flex-1">
                      <span className="clamp-1 block text-[12.5px] text-text-dim">{bookmark.title}</span>
                      <span className="clamp-1 block text-[10.5px] text-text-faint">{bookmark.folderPath.join(' / ')}</span>
                    </span>
                    <button
                      type="button"
                      className="icon-btn h-6 w-6"
                      aria-label={`上移 ${bookmark.title}`}
                      disabled={index === 0}
                      onClick={() => setGroups((current) => shiftSite(current, selected.id, bookmark.id, -1))}
                    >
                      <ArrowUp size={12} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn h-6 w-6"
                      aria-label={`下移 ${bookmark.title}`}
                      disabled={index === members.length - 1}
                      onClick={() => setGroups((current) => shiftSite(current, selected.id, bookmark.id, 1))}
                    >
                      <ArrowDown size={12} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn h-6 w-6 hover:!text-danger"
                      aria-label={`移除 ${bookmark.title}`}
                      onClick={() => setGroups((current) => removeSiteFromGroup(current, selected.id, bookmark.id))}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                ))}
                {!members.length && (
                  <p className="px-2 py-4 text-center text-[12px] text-text-faint">还没有添加网站，在下方搜索或按文件夹浏览后勾选。</p>
                )}
              </div>
            </div>

            <div className="mt-3 border-t border-line pt-3" role="group" aria-label="添加书签">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[180px] flex-1">
                  <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-faint" aria-hidden="true" />
                  <input
                    ref={searchRef}
                    className="input py-[5px] pl-7 text-[12px]"
                    aria-label="搜索书签"
                    placeholder="搜索标题、网址、拼音或标签"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      virtualizer.scrollToOffset(0);
                    }}
                  />
                </div>
                <select
                  className="input w-auto py-[4px] text-[12px]"
                  aria-label="按文件夹浏览"
                  value={folderId}
                  disabled={searching}
                  title={searching ? '清空搜索后可按文件夹浏览' : undefined}
                  onChange={(event) => {
                    setFolderId(event.target.value);
                    virtualizer.scrollToOffset(0);
                  }}
                >
                  <option value={ALL_FOLDERS}>全部文件夹</option>
                  {folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.path.join(' / ')}
                    </option>
                  ))}
                </select>
              </div>

              <div ref={listRef} className="mt-2 max-h-[240px] overflow-y-auto pr-1">
                <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
                  {virtualizer.getVirtualItems().map((virtual) => {
                    const bookmark = candidates[virtual.index];
                    const inGroup = memberIds.has(bookmark.id);
                    return (
                      <div
                        key={bookmark.id}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          height: ROW_HEIGHT,
                          transform: `translateY(${virtual.start}px)`,
                        }}
                      >
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={inGroup}
                          className="tree-row w-full"
                          data-active={inGroup}
                          onClick={() => toggleMember(bookmark.id)}
                        >
                          <span
                            className="flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-[3px] border"
                            style={{
                              borderColor: inGroup ? 'var(--accent)' : 'var(--line-strong)',
                              background: inGroup ? 'var(--accent)' : 'transparent',
                              color: inGroup ? 'var(--accent-ink)' : 'transparent',
                            }}
                            aria-hidden="true"
                          >
                            <Check size={11} strokeWidth={3} />
                          </span>
                          <Favicon url={bookmark.url} title={bookmark.title} size={16} />
                          <span className="min-w-0 flex-1 text-left">
                            <span className="clamp-1 block text-[12.5px] text-text-dim">{bookmark.title}</span>
                            <span className="clamp-1 block text-[10.5px] text-text-faint">{bookmark.folderPath.join(' / ')}</span>
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>
                {!candidates.length && (
                  <p className="px-2 py-6 text-center text-[12.5px] text-text-faint">
                    {searching ? '没有匹配的书签。' : '这个文件夹里没有书签。'}
                  </p>
                )}
              </div>
            </div>
          </div>
        ) : (
          <p className="hidden text-[12.5px] leading-relaxed text-text-faint md:block">在左侧选择一个分组，勾选要固定显示的常用网站。</p>
        )}
      </div>
    </Modal>
  );
}
