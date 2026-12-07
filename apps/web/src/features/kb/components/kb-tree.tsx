import { useEffect, useMemo, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  pointerWithin,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { FilePlus2, FileText, Folder, FolderPlus, Pin, Plus, Search, X } from 'lucide-react';
import { ui, type KbTreeItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { useKbSpaceSearch } from '../api/kb-queries.js';
import { buildKbTree, collectKbAncestorIds, filterKbTreeItems } from '../lib/kb-tree-utils.js';
import {
  KB_TREE_ROOT_BOTTOM_DROP_ID as ROOT_BOTTOM_DROP_ID,
  KB_TREE_ROOT_DROP_ID as ROOT_DROP_ID,
  KbTreeBottomRootDropZone as BottomRootDropZone,
  KbTreeBranchView,
  KbTreeRootDropZone as RootDropZone,
} from './kb-tree-branch.js';
import { KbTreeFilterMenu, KbTreeSearchResults } from './kb-tree-filter-menu.js';
import { KbTreeNodeContextMenu } from './kb-tree-node-context-menu.js';

const t = ui.kb;

export interface KbTreeProps {
  spaceId: string;
  items: readonly KbTreeItem[];
  selectedPageId: string | null;
  canEdit: boolean;
  includeArchived: boolean;
  onToggleArchived: (value: boolean) => void;
  onSelectPage: (pageId: string) => void;
  onCreateNode: (kind: 'folder' | 'page', parentId: string | null) => void;
  onRename: (item: KbTreeItem) => void;
  onTogglePin: (item: KbTreeItem) => void;
  onArchive: (item: KbTreeItem) => void;
  onRestore: (item: KbTreeItem) => void;
  onDelete: (item: KbTreeItem) => void;
  onMove: (pageId: string, parentId: string | null, position: number) => void;
}

/**
 * Левая панель дерева базы знаний (#1208):
 * быстрый поиск внутри базы, блок «Закреплённое», дерево папок и страниц любой вложенности
 * со сворачиванием, drag-and-drop переносом (`@dnd-kit`) и контекстным меню узлов.
 */
export function KbTree({
  spaceId,
  items,
  selectedPageId,
  canEdit,
  includeArchived,
  onToggleArchived,
  onSelectPage,
  onCreateNode,
  onRename,
  onTogglePin,
  onArchive,
  onRestore,
  onDelete,
  onMove,
}: KbTreeProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [draftsOnly, setDraftsOnly] = useState(false);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  // Сбрасываем поиск и фильтры при переключении базы знаний без размонтирования панели (#1219).
  useEffect(() => {
    setSearchQuery('');
    setDraftsOnly(false);
    setPinnedOnly(false);
    setCollapsed(new Set());
  }, [spaceId]);
  /** ID узла, который пользователь сейчас перетаскивает по дереву (`DragOverlay` и подсветка корня). */
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const { data: searchData, isFetching: searching } = useKbSpaceSearch(spaceId, searchQuery);

  const visibleItems = useMemo(
    () => filterKbTreeItems(items, { draftsOnly, pinnedOnly }),
    [draftsOnly, items, pinnedOnly],
  );
  const branches = useMemo(() => buildKbTree(visibleItems), [visibleItems]);
  const pinned = useMemo(
    () => items.filter((item) => item.isPinned && item.status !== 'archived'),
    [items],
  );
  // При внешней смене активной статьи автоматически раскрываем её родительские папки,
  // сохраняя возможность вручную свернуть любую папку (в т.ч. активную) кликом или двойным кликом.
  useEffect(() => {
    if (!selectedPageId) return;
    const ancestors = collectKbAncestorIds(items, selectedPageId);
    if (ancestors.length === 0) return;
    setCollapsed((prev) => {
      if (!ancestors.some((id) => prev.has(id))) return prev;
      const next = new Set(prev);
      for (const id of ancestors) next.delete(id);
      return next;
    });
  }, [items, selectedPageId]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const toggleCollapse = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleDragStart = (event: DragStartEvent) => {
    setActiveDragId(String(event.active.id));
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDragId(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const draggedId = String(active.id);
    const overId = String(over.id);
    if (overId === ROOT_DROP_ID) {
      onMove(draggedId, null, 0);
      return;
    }
    if (overId === ROOT_BOTTOM_DROP_ID) {
      const rootCount = items.filter((item) => item.parentId === null).length;
      onMove(draggedId, null, rootCount);
      return;
    }
    const target = items.find((item) => item.id === overId);
    if (!target || target.status === 'archived') return;
    const targetParentId = target.kind === 'folder' ? target.id : target.parentId;
    const siblings = items.filter((item) => item.parentId === targetParentId);
    const position = target.kind === 'folder' ? siblings.length : target.sortOrder;
    onMove(draggedId, targetParentId, position);
  };

  const activeDragItem = useMemo(
    () => (activeDragId ? (items.find((item) => item.id === activeDragId) ?? null) : null),
    [activeDragId, items],
  );
  const searchActive = searchQuery.trim().length >= 2;

  const menuActions = {
    canEdit,
    onCreateNode,
    onRename,
    onTogglePin,
    onArchive,
    onRestore,
    onDelete,
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="flex h-14 shrink-0 items-center gap-1.5 border-b border-border px-2.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={t.searchPlaceholder}
            className={cn(
              'h-8 pl-8 text-sm max-md:h-10 max-md:text-base',
              searchQuery ? 'pr-14' : 'pr-8',
            )}
          />
          <div className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-0.5">
            {searchQuery ? (
              <button
                type="button"
                data-compact-btn=""
                onClick={() => setSearchQuery('')}
                aria-label={ui.common.close}
                className="flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
            <KbTreeFilterMenu
              canEdit={canEdit}
              pinnedOnly={pinnedOnly}
              draftsOnly={draftsOnly}
              includeArchived={includeArchived}
              onPinnedOnlyChange={setPinnedOnly}
              onDraftsOnlyChange={setDraftsOnly}
              onIncludeArchivedChange={onToggleArchived}
            />
          </div>
        </div>
        {canEdit ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                title={t.createItem}
                aria-label={t.createItem}
                className="size-8 shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Plus className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-44">
              <DropdownMenuItem onSelect={() => onCreateNode('page', null)}>
                <FilePlus2 className="size-4" />
                {t.newPage}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onCreateNode('folder', null)}>
                <FolderPlus className="size-4" />
                {t.newFolder}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 py-2.5">
        {searchActive ? (
          <KbTreeSearchResults
            searching={searching}
            hits={searchData?.items ?? []}
            selectedPageId={selectedPageId}
            onSelectPage={onSelectPage}
          />
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={pointerWithin}
            onDragStart={handleDragStart}
            onDragCancel={() => setActiveDragId(null)}
            onDragEnd={handleDragEnd}
          >
            {!draftsOnly && !pinnedOnly && pinned.length > 0 ? (
              <div className="mb-3">
                <NodeLabel label={t.pinnedSection} className="mb-1 px-2" />
                <div className="space-y-0.5">
                  {pinned.map((item) => (
                    <KbTreeNodeContextMenu key={`pin-${item.id}`} item={item} {...menuActions}>
                      <button
                        type="button"
                        onClick={() => onSelectPage(item.id)}
                        className={cn(
                          'flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors',
                          selectedPageId === item.id
                            ? 'bg-accent font-medium text-foreground'
                            : 'text-foreground/85 hover:bg-accent/50',
                        )}
                      >
                        <span className="flex h-5 shrink-0 items-center">
                          <Pin className="size-3.5 text-primary" />
                        </span>
                        <span className="min-w-0 flex-1 pt-px line-clamp-2 leading-5">
                          {item.title}
                        </span>
                      </button>
                    </KbTreeNodeContextMenu>
                  ))}
                </div>
              </div>
            ) : null}

            <RootDropZone enabled={canEdit} dragging={Boolean(activeDragItem)} />

            {branches.length === 0 ? (
              <div className="px-2 py-6 text-center text-xs text-muted-foreground">
                {draftsOnly || pinnedOnly ? t.filterEmpty : t.emptySpaceTitle}
              </div>
            ) : (
              <div className="space-y-0.5">
                {(() => {
                  const hasRootBranch = branches.some(
                    (b) => b.item.kind === 'folder' || b.children.length > 0,
                  );
                  return branches.map((branch) => (
                    <KbTreeBranchView
                      key={branch.item.id}
                      branch={branch}
                      reserveChevronSlot={hasRootBranch}
                      selectedPageId={selectedPageId}
                      collapsed={collapsed}
                      onToggleCollapse={toggleCollapse}
                      onSelectPage={onSelectPage}
                      {...menuActions}
                    />
                  ));
                })()}
              </div>
            )}

            <BottomRootDropZone enabled={canEdit} dragging={Boolean(activeDragItem)} />

            <DragOverlay dropAnimation={null}>
              {activeDragItem ? (
                <div className="pointer-events-none flex max-w-60 items-center gap-2 rounded-lg border border-border bg-popover px-2.5 py-1.5 text-sm font-medium text-foreground shadow-sm">
                  {activeDragItem.kind === 'folder' ? (
                    <Folder className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <FileText className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate">{activeDragItem.title}</span>
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
        )}
      </div>
    </div>
  );
}
