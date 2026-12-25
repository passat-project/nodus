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
import { FolderPlus, Plus, Search, X } from 'lucide-react';
import { ui, type ReportTreeResponse } from '@nodus/contracts';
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

import { ResizableLeftPane } from '../../../shared/ui/resizable-left-pane.js';
import {
  filterReportTreeGroups,
  ReportTreeBottomRootDropZone,
  ReportTreeDragPreview,
  ReportTreeRootDropZone,
  resolveReportTreeDrop,
} from './report-tree-dnd.js';
import { ReportTreeFilterMenu } from './report-tree-filter-menu.js';
import {
  ReportTreeFolderBranch,
  ReportTreeRow,
  type ReportTreeNodeActions,
} from './report-tree-nodes.js';

/** Параметры изменяемой левой колонки дерева отчётов (#1466, #1603). */
const PANE = { key: 'nodus-reports-tree-width-v1', def: 280, min: 220, max: 460 } as const;

export type ReportTreePaneProps = Omit<
  ReportTreeNodeActions,
  'hasAnyFolders' | 'isTreeDragging'
> & {
  tree: ReportTreeResponse | undefined;
  loading: boolean;
  /** Признак ошибки загрузки дерева (показывает «Повторить» вместо пустого состояния). */
  isError?: boolean;
  onRetry?: () => void;
  /** Встроенный режим для мобильной шторки: без `ResizableLeftPane` и ресайза. */
  embedded?: boolean;
};

/**
 * Ресайзабельная левая колонка дерева папок и отчётов (#1466):
 * - шапка `h-14` по эталону `KbTree` / `RegistriesTab`: короткий «Поиск» с кнопкой-фильтром
 *   внутри правого края и ровно одной кнопкой `+` снаружи;
 * - каноническое выравнивание дерева со слотом шеврона: иконка дочернего элемента всегда
 *   расположена строго правее иконки родительской папки.
 */
export function ReportTreePane(props: ReportTreePaneProps) {
  const {
    section,
    tree,
    loading,
    isError = false,
    onRetry,
    canCreateReport,
    canCreateFolder,
    onCreateReport,
    onCreateFolder,
    embedded = false,
  } = props;
  const [search, setSearch] = useState('');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  // Холодный скелетон дерева показываем только при задержке > 280 мс, чтобы F5 и быстрый ответ не мигали.
  const [showTreeSkeleton, setShowTreeSkeleton] = useState(false);
  useEffect(() => {
    if (!loading) {
      setShowTreeSkeleton(false);
      return;
    }
    const timer = setTimeout(() => setShowTreeSkeleton(true), 280);
    return () => clearTimeout(timer);
  }, [loading]);

  const q = search.trim().toLowerCase();

  // Бэкенд возвращает `sharedWithMe` и кросс-раздельные `favorites` отдельными полями (не в `reports`).
  const { ownReports, sharedWithMe, favoriteReports, hasAnyVisibleReports } = useMemo(
    () => filterReportTreeGroups(tree, q, onlyFavorites),
    [onlyFavorites, q, tree],
  );

  const folders = useMemo(() => tree?.folders ?? [], [tree?.folders]);
  const folderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);
  const hasAnyFolders = folders.length > 0;
  // Отчёты без папки или из скрытой родительской папки поднимаются в корень (Р5).
  const rootReports = useMemo(
    () => ownReports.filter((r) => !r.folderId || !folderIds.has(r.folderId)),
    [folderIds, ownReports],
  );

  const nodeActions: ReportTreeNodeActions = {
    ...props,
    hasAnyFolders,
    isTreeDragging: Boolean(activeDragId),
  };

  const activeDragMeta = useMemo(() => {
    if (!activeDragId) return null;
    if (activeDragId.startsWith('folder:')) {
      const f = folders.find((item) => item.id === activeDragId.slice(7));
      return f ? { kind: 'folder' as const, title: f.name } : null;
    }
    if (activeDragId.startsWith('report:')) {
      const r = ownReports.find((item) => item.id === activeDragId.slice(7));
      return r ? { kind: 'report' as const, title: r.title } : null;
    }
    return null;
  }, [activeDragId, folders, ownReports]);

  const handleDragStart = (event: DragStartEvent) => setActiveDragId(String(event.active.id));
  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDragId(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const action = resolveReportTreeDrop({
      draggedKey: String(active.id),
      overKey: String(over.id),
      folders,
      ownReports,
    });
    if (!action) return;
    if (action.kind === 'report') props.onMoveReportToFolder(action.report, action.folderId);
    else props.onMoveFolderToParent?.(action.folder, action.parentId);
  };

  const content = (
    <>
      {/* Шапка дерева `h-14` по эталону `KbTree` / `RegistriesTab`: поиск с фильтром внутри и один `+` */}
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-border pr-2 pl-2.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={ui.common.searchPlaceholder}
            aria-label={ui.reports.tree.searchPlaceholder}
            className={cn('h-8 pl-8 text-sm', search ? 'pr-14' : 'pr-8')}
          />
          <div className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-0.5">
            {search ? (
              <button
                type="button"
                data-compact-btn=""
                onClick={() => setSearch('')}
                aria-label={ui.common.close}
                className="flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
            <ReportTreeFilterMenu
              onlyFavorites={onlyFavorites}
              onOnlyFavoritesChange={setOnlyFavorites}
            />
          </div>
        </div>
        {canCreateReport || canCreateFolder ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                title={ui.reports.tree.createReport}
                aria-label={ui.reports.tree.createReport}
                className="size-[1.6rem] shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Plus className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-auto min-w-48">
              {canCreateReport ? (
                <DropdownMenuItem onSelect={() => onCreateReport(null)}>
                  <Plus className="mr-2 size-4" />
                  {ui.reports.tree.createReport}
                </DropdownMenuItem>
              ) : null}
              {canCreateFolder ? (
                <DropdownMenuItem onSelect={() => onCreateFolder(null)}>
                  <FolderPlus className="mr-2 size-4" />
                  {ui.reports.tree.createFolder}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      {/* Тело дерева (DnD по папкам и в корень 1-в-1 с `KbTree`) */}
      <div className="flex min-h-0 flex-1 flex-col space-y-4 overflow-y-auto p-2">
        {loading ? (
          showTreeSkeleton ? (
            <div className="space-y-2 p-2">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="h-8 animate-pulse rounded-lg bg-muted/60" />
              ))}
            </div>
          ) : null
        ) : isError && !tree ? (
          <div className="flex flex-col items-center gap-2 p-4 text-center text-xs text-muted-foreground">
            <p>{ui.reports.tree.loadError}</p>
            {onRetry ? (
              <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
                {ui.home.dashboard.retry}
              </Button>
            ) : null}
          </div>
        ) : !hasAnyVisibleReports && folders.length === 0 ? (
          <div className="p-4 text-center text-xs text-muted-foreground">
            <p className="font-medium text-foreground">
              {section === 'shared'
                ? ui.reports.tree.emptyShared
                : section === 'personal'
                  ? ui.reports.tree.emptyPersonal
                  : ui.reports.tree.emptyTemplates}
            </p>
            <p className="mt-1">{ui.reports.tree.emptyHint}</p>
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={pointerWithin}
            onDragStart={handleDragStart}
            onDragCancel={() => setActiveDragId(null)}
            onDragEnd={handleDragEnd}
          >
            {favoriteReports.length > 0 && (!q || onlyFavorites) ? (
              <section className="space-y-0.5">
                <NodeLabel label={ui.reports.tree.favoritesGroup} className="mb-1 px-2" />
                {favoriteReports.map((r) => (
                  <ReportTreeRow
                    key={`flat-${r.id}`}
                    report={r}
                    actions={nodeActions}
                    flatSection
                  />
                ))}
              </section>
            ) : null}

            <section className="flex min-h-0 flex-1 flex-col space-y-0.5">
              <ReportTreeRootDropZone
                enabled={canCreateFolder || canCreateReport || Boolean(activeDragMeta)}
                dragging={Boolean(activeDragMeta)}
              />
              <ReportTreeFolderBranch
                parentId={null}
                depth={0}
                folders={folders}
                ownReports={ownReports}
                collapsedFolders={collapsedFolders}
                searchQuery={q}
                actions={nodeActions}
                onToggleCollapse={(folderId) =>
                  setCollapsedFolders((prev) => ({ ...prev, [folderId]: !prev[folderId] }))
                }
              />
              {rootReports.map((r) => (
                <ReportTreeRow key={r.id} report={r} actions={nodeActions} />
              ))}
              <ReportTreeBottomRootDropZone
                enabled={canCreateFolder || canCreateReport || Boolean(activeDragMeta)}
                dragging={Boolean(activeDragMeta)}
              />
            </section>

            {section === 'personal' && sharedWithMe.length > 0 ? (
              <section className="space-y-0.5 border-t border-border pt-3">
                <NodeLabel label={ui.reports.tree.sharedWithMeGroup} className="mb-1 px-2" />
                {sharedWithMe.map((r) => (
                  <ReportTreeRow
                    key={`flat-${r.id}`}
                    report={r}
                    actions={nodeActions}
                    flatSection
                  />
                ))}
              </section>
            ) : null}

            <DragOverlay dropAnimation={null}>
              <ReportTreeDragPreview meta={activeDragMeta} />
            </DragOverlay>
          </DndContext>
        )}
      </div>
    </>
  );
  if (embedded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-card print:hidden">
        {content}
      </div>
    );
  }
  return (
    <ResizableLeftPane
      as="div"
      storageKey={PANE.key}
      defaultWidth={PANE.def}
      minWidth={PANE.min}
      maxWidth={PANE.max}
      minOtherWidth={360}
      className="print:hidden"
    >
      {content}
    </ResizableLeftPane>
  );
}
