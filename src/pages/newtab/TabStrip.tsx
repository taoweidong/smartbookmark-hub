import { useState } from 'react';
import { Plus, Pencil, Trash2, LayoutGrid, Star } from 'lucide-react';
import { store, useApp } from '@/core/store';
import { uid } from '@/core/format';
import { siteGroupsOf } from '@/core/siteGroups';
import type { DashboardTab } from '@/core/types';
import { isSelfActivation } from '@/ui/keyboard';

export function TabStrip({
  onAdd,
  onRename,
  onDelete,
}: {
  onAdd(): void;
  onRename(tab: DashboardTab): void;
  onDelete(tab: DashboardTab): void;
}) {
  const dashboard = useApp((state) => state.settings.dashboard);
  const folders = useApp((state) => state.folders);
  const [dragId, setDragId] = useState<string | null>(null);

  const activate = (id: string) => void store.getState().updateSettings({ dashboard: { activeTabId: id } });

  const reorder = (targetId: string) => {
    if (!dragId) return;
    const sourceId = dragId;
    // 先结束本次拖拽：写盘是异步的，dragId 若留到写完再清，期间的下一次拖拽会被旧值干扰
    setDragId(null);
    if (sourceId === targetId) return;
    // 变换基于队列里的最新页签：连续两次拖拽时，第二次接着第一次的结果排，不会把前一次冲掉
    void store.getState().updateTabs((tabs) => {
      const from = tabs.findIndex((tab) => tab.id === sourceId);
      const to = tabs.findIndex((tab) => tab.id === targetId);
      if (from < 0 || to < 0) return tabs;
      const next = [...tabs];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  };

  return (
    <div className="sbh-scroll-x flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pb-1" role="tablist" aria-label="首页页签">
      {dashboard.tabs.map((tab) => {
        const active = tab.id === dashboard.activeTabId;
        const count = tab.folderIds.filter((id) => folders.some((folder) => folder.id === id)).length;
        const groupCount = siteGroupsOf(tab).length;
        // 只配了网站组、没选文件夹的页签，「0 个文件夹」是噪音：改用星标角标给出分组数
        const showFolders = count > 0 || groupCount === 0;
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            tabIndex={0}
            draggable
            onDragStart={() => setDragId(tab.id)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={() => reorder(tab.id)}
            onClick={() => activate(tab.id)}
            onDoubleClick={() => onRename(tab)}
            onKeyDown={(event) => {
              if (isSelfActivation(event)) {
                event.preventDefault();
                activate(tab.id);
              }
            }}
            className="group flex shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] border px-2 py-[3px] text-[12px] font-semibold transition-colors duration-150"
            style={{
              borderColor: active ? 'var(--accent)' : 'var(--line)',
              background: active ? 'color-mix(in srgb, var(--accent) 15%, transparent)' : 'transparent',
              color: active ? 'var(--text)' : 'var(--text-faint)',
              opacity: dragId === tab.id ? 0.4 : 1,
            }}
            title={`${tab.name} · ${count} 个文件夹${groupCount ? ` · ${groupCount} 个常用网站组` : ''}（双击重命名，可拖拽排序）`}
          >
            <LayoutGrid size={10} aria-hidden="true" style={{ color: active ? 'var(--accent)' : undefined }} />
            {tab.name}
            {showFolders && <span className="mono text-[10px] opacity-70">{count}</span>}
            {groupCount > 0 && (
              <span
                className="mono inline-flex items-center gap-0.5 text-[10px] opacity-70"
                aria-label={`${groupCount} 个常用网站组`}
                title={`${groupCount} 个常用网站组`}
              >
                <Star size={8} aria-hidden="true" />
                {groupCount}
              </span>
            )}
            {active && (
              <span className="ml-0.5 flex items-center gap-0.5">
                <button
                  type="button"
                  className="icon-btn h-[18px] w-[18px]"
                  aria-label={`重命名页签 ${tab.name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRename(tab);
                  }}
                >
                  <Pencil size={9} aria-hidden="true" />
                </button>
                {dashboard.tabs.length > 1 && (
                  <button
                    type="button"
                    className="icon-btn h-[18px] w-[18px] hover:!text-danger"
                    aria-label={`删除页签 ${tab.name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onDelete(tab);
                    }}
                  >
                    <Trash2 size={9} aria-hidden="true" />
                  </button>
                )}
              </span>
            )}
          </div>
        );
      })}
      <button
        type="button"
        className="icon-btn h-[24px] w-[24px] shrink-0"
        aria-label="新建页签"
        title="新建页签"
        disabled={dashboard.tabs.length >= 8}
        onClick={onAdd}
      >
        <Plus size={13} aria-hidden="true" />
      </button>
    </div>
  );
}

export function makeTab(name: string): DashboardTab {
  return { id: uid('tab'), name, folderIds: [] };
}