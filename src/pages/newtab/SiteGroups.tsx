import { useMemo, useState } from 'react';
import { ExternalLink, GripVertical, Pencil, Plus, X } from 'lucide-react';
import {
  MAX_SITES_PER_GROUP,
  addSitesToGroup,
  indexById,
  moveSite,
  moveSiteGroup,
  removeSiteFromGroup,
  resolveSites,
  withSiteGroups,
  type SitePosition,
} from '@/core/siteGroups';
import { store, useApp } from '@/core/store';
import type { FlatBookmark, Settings, SiteGroup } from '@/core/types';
import { Favicon } from '@/ui/components/Favicon';
import { folderHue } from '@/ui/folderHue';
import { isSelfActivation } from '@/ui/keyboard';
import { openBatchWithFeedback, openWithFeedback } from '@/ui/openWithFeedback';

/** 磁贴最小宽度跟随视图栏的「卡片」档位：比书签卡片紧凑得多，一组常能排进一行 */
const TILE_MIN = { sm: 84, md: 104, lg: 128 } as const;
const TILE_ICON = { sm: 24, md: 30, lg: 38 } as const;

export function tileTemplate(size: Settings['dashboard']['cardSize']): string {
  return `repeat(auto-fill, minmax(${TILE_MIN[size]}px, 1fr))`;
}

/** 打开管理弹窗时希望光标落到哪：从「添加网站」进入直接搜书签，从「编辑分组」进入改组名 */
export type ManageField = 'picker' | 'name';

interface SiteTileProps {
  bookmark: FlatBookmark;
  hue: string;
  size: Settings['dashboard']['cardSize'];
  dragging: boolean;
  over: boolean;
  /** 落点指示条画在目标的哪一侧；没有可画的插入点（拖到自身、目标组已满）时不传 */
  dropSide?: 'before' | 'after';
  onDragStart(): void;
  onDragOver(): void;
  onDrop(): void;
  onDragEnd(): void;
  onRemove(): void;
}

/** 常用网站磁贴：点击/中键/回车新标签页打开，整块可拖拽调整位置 */
function SiteTile({
  bookmark,
  hue,
  size,
  dragging,
  over,
  dropSide,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onRemove,
}: SiteTileProps) {
  const open = () => void openWithFeedback(bookmark.url);

  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      className="site-tile"
      aria-label={`打开 ${bookmark.title}`}
      title={`${bookmark.title}\n${bookmark.url}\n拖拽可调整顺序，或移到其他分组`}
      data-dragging={dragging}
      data-drop-target={over}
      data-drop-side={dropSide}
      style={{ ['--group-hue' as string]: hue }}
      onClick={open}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        open();
      }}
      onKeyDown={(event) => {
        if (isSelfActivation(event)) {
          event.preventDefault();
          open();
        }
      }}
      onDragStart={(event) => {
        // Firefox 的 dataTransfer 里没有数据就不会真正开始拖拽
        event.dataTransfer?.setData('text/plain', bookmark.url);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        onDragStart();
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDragOver();
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDrop();
      }}
      onDragEnd={onDragEnd}
    >
      <Favicon url={bookmark.url} title={bookmark.title} size={TILE_ICON[size]} radius={8} />
      <span className="clamp-2 w-full text-[12px] font-semibold leading-snug text-text">{bookmark.title}</span>
      <span className="tile-actions">
        <button
          type="button"
          className="icon-btn h-5 w-5"
          aria-label={`从常用组移除 ${bookmark.title}`}
          title="从常用组移除"
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
        >
          <X size={11} aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}

/**
 * 首页的常用网站组区域：每个分组一个分区（标题行 + 磁贴网格）。
 * 排布全靠原生 HTML5 拖拽（同 TabStrip）：磁贴拖到磁贴上落到其位置，拖到组标题或空白处移入该组，
 * 拖组标题到另一组上调换分组顺序。所有改动经 store.updateTabs 基于最新页签写回。
 */
export function SiteGroups({
  tabId,
  groups,
  cardSize,
  onManage,
}: {
  tabId: string;
  groups: SiteGroup[];
  cardSize: Settings['dashboard']['cardSize'];
  onManage(groupId?: string, field?: ManageField): void;
}) {
  const flat = useApp((state) => state.flat);
  const byId = useMemo(() => indexById(flat), [flat]);
  const [drag, setDrag] = useState<SitePosition | null>(null);
  const [over, setOver] = useState<string | null>(null);

  if (!groups.length) return null;

  const commit = (transform: (current: SiteGroup[]) => SiteGroup[]) =>
    void store.getState().updateTabs((tabs) => withSiteGroups(tabs, tabId, transform));

  const endDrag = () => {
    setDrag(null);
    setOver(null);
  };

  /** 跨组拖进已满的组会被拒绝：不画落点指示条，落下时给出提示 */
  const isRefused = (target: SitePosition) => {
    if (!drag?.bookmarkId || target.groupId === drag.groupId) return false;
    const targetGroup = groups.find((group) => group.id === target.groupId);
    return Boolean(
      targetGroup && targetGroup.bookmarkIds.length >= MAX_SITES_PER_GROUP && !targetGroup.bookmarkIds.includes(drag.bookmarkId),
    );
  };

  /**
   * 落点指示条画在目标的哪一侧，与 moveSite 的实际结果一致：
   * 同组内向后拖，源排到目标之后；向前拖或跨组，源落在目标之前。
   * 拖到自身、目标组已满时不画；书签本就在目标组里时只从来源移除、目标组里位置不变，也不画。
   */
  const sideOn = (target: SitePosition & { bookmarkId: string }): 'before' | 'after' | undefined => {
    if (!drag?.bookmarkId || target.bookmarkId === drag.bookmarkId) return undefined;
    const ids = groups.find((group) => group.id === target.groupId)?.bookmarkIds ?? [];
    const to = ids.indexOf(target.bookmarkId);
    if (to < 0) return undefined;
    const from = ids.indexOf(drag.bookmarkId);
    if (target.groupId !== drag.groupId) return from >= 0 ? undefined : 'before';
    return from < to ? 'after' : 'before';
  };

  const dropOn = (target: SitePosition) => {
    if (!drag) return;
    if (drag.bookmarkId) {
      if (isRefused(target)) {
        const name = groups.find((group) => group.id === target.groupId)?.name ?? '';
        store.getState().pushToast({
          message: `「${name}」已满（${MAX_SITES_PER_GROUP} 个），无法移入`,
          tone: 'warning',
        });
      } else {
        const source = { groupId: drag.groupId, bookmarkId: drag.bookmarkId };
        commit((current) => moveSite(current, source, target));
      }
    } else if (target.groupId !== drag.groupId) {
      commit((current) => moveSiteGroup(current, drag.groupId, target.groupId));
    }
    endDrag();
  };

  return (
    <div className="space-y-5">
      {groups.map((group) => {
        const hue = folderHue(group.id);
        const sites = resolveSites(group.bookmarkIds, byId);
        return (
          <section
            key={group.id}
            className="site-group"
            aria-label={group.name}
            data-drop-target={over === `group:${group.id}`}
            onDragOver={(event) => {
              if (!drag) return;
              event.preventDefault();
              setOver(`group:${group.id}`);
            }}
            onDrop={(event) => {
              event.preventDefault();
              dropOn({ groupId: group.id });
            }}
          >
            <header
              className="site-group-header mb-2 flex items-center gap-2.5"
              draggable
              data-dragging={drag?.groupId === group.id && !drag.bookmarkId}
              data-drop-target={over === `header:${group.id}`}
              onDragStart={(event) => {
                event.dataTransfer?.setData('text/plain', group.name);
                if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
                setDrag({ groupId: group.id });
              }}
              onDragOver={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setOver(`header:${group.id}`);
              }}
              onDrop={(event) => {
                event.preventDefault();
                event.stopPropagation();
                dropOn({ groupId: group.id });
              }}
              onDragEnd={endDrag}
            >
              <GripVertical size={12} className="site-group-grip shrink-0 text-text-faint" aria-hidden="true" />
              <span className="h-[9px] w-[9px] shrink-0 rounded-[2px]" style={{ background: hue }} aria-hidden="true" />
              {/* 提示只挂在组名上：挂在整条标题上会盖住「编辑」「批量打开」自己的提示 */}
              <h2 className="display text-[15px] text-text" title="拖拽调整分组顺序">
                {group.name}
              </h2>
              <span className="mono text-[11px] text-text-faint">{sites.length}</span>
              <span className="rule ml-1 hidden h-px flex-1 sm:block" aria-hidden="true" />
              <button
                type="button"
                className="btn btn-sm btn-ghost shrink-0"
                aria-label={`编辑分组 ${group.name}`}
                onClick={() => onManage(group.id, 'name')}
              >
                <Pencil size={11} aria-hidden="true" />
                编辑
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost shrink-0"
                disabled={!sites.length}
                onClick={() => openBatchWithFeedback(sites)}
              >
                <ExternalLink size={11} aria-hidden="true" />
                批量打开
              </button>
            </header>

            {!sites.length && (
              <p className="mb-2 text-[12px] text-text-faint">这个分组还没有网站。</p>
            )}

            <div className="site-tile-grid grid gap-2" style={{ gridTemplateColumns: tileTemplate(cardSize) }}>
              {sites.map((bookmark) => {
                const isOver = over === `tile:${group.id}:${bookmark.id}`;
                const target = { groupId: group.id, bookmarkId: bookmark.id };
                return (
                  <SiteTile
                    key={bookmark.id}
                    bookmark={bookmark}
                    hue={hue}
                    size={cardSize}
                    dragging={drag?.groupId === group.id && drag.bookmarkId === bookmark.id}
                    over={isOver}
                    dropSide={isOver && !isRefused(target) ? sideOn(target) : undefined}
                    onDragStart={() => setDrag({ groupId: group.id, bookmarkId: bookmark.id })}
                    onDragOver={() => setOver(`tile:${group.id}:${bookmark.id}`)}
                    onDrop={() => dropOn(target)}
                    onDragEnd={endDrag}
                    onRemove={() => {
                      commit((current) => removeSiteFromGroup(current, group.id, bookmark.id));
                      // 撤销只还原成员身份（加回末尾），不还原原来的位置
                      store.getState().pushToast({
                        message: `已从「${group.name}」移除 ${bookmark.title}`,
                        tone: 'info',
                        undo: () => commit((current) => addSitesToGroup(current, group.id, [bookmark.id])),
                      });
                    }}
                  />
                );
              })}
              <button type="button" className="site-tile site-tile-add" onClick={() => onManage(group.id, 'picker')}>
                <Plus size={TILE_ICON[cardSize]} aria-hidden="true" />
                <span className="text-[12px]">添加网站</span>
              </button>
            </div>
          </section>
        );
      })}
    </div>
  );
}
