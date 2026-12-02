import { useDraggable, useDroppable } from '@dnd-kit/core';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { ui, type KbTreeItem } from '@nodus/contracts';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import type { KbTreeBranch } from '../lib/kb-tree-utils.js';

const t = ui.kb;

/** Идентификатор верхней зоны сброса DnD («Разделы и статьи» → начало корня БЗ). */
export const KB_TREE_ROOT_DROP_ID = 'kb-drop-root';
/** Идентификатор нижней зоны сброса DnD (пустая область под деревом → конец корня БЗ). */
export const KB_TREE_ROOT_BOTTOM_DROP_ID = 'kb-drop-root-bottom';
/** Базовый левый отступ корневого уровня иерархического дерева в пикселях. */
const TREE_BASE_PAD_PX = 6;
/** Шаг горизонтального отступа каждого уровня вложенности (канон Primer / Fluent 2). */
const TREE_INDENT_PX = 16;
/** Смещение вертикальной линии ветки ровно к центру кнопки-шеврона (`size-4` = 16px). */
const TREE_GUIDE_CENTER_OFFSET_PX = TREE_BASE_PAD_PX + 8;

/**
 * Полноширинный заголовок «Разделы и статьи», одновременно работающий как зона сброса DnD
 * в начало корня базы знаний: при перетаскивании подсвечивается вся строка без промахов.
 */
export function KbTreeRootDropZone({ enabled, dragging }: { enabled: boolean; dragging: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: KB_TREE_ROOT_DROP_ID, disabled: !enabled });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        'mb-1 flex items-center justify-between gap-2 rounded-lg px-2 py-1 transition-colors',
        dragging && 'border border-dashed border-border bg-muted/30',
        isOver && 'border-primary bg-primary/12 text-primary ring-1 ring-primary/40',
      )}
    >
      <NodeLabel label={t.treeSection} className={cn(isOver && 'text-primary')} />
      {dragging ? (
        <span
          className={cn(
            'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors',
            isOver ? 'bg-primary text-primary-foreground' : 'text-muted-foreground',
          )}
        >
          {t.moveToRoot}
        </span>
      ) : null}
    </div>
  );
}

/** Нижняя свободная область под деревом, принимающая сброс DnD в конец корня базы знаний. */
export function KbTreeBottomRootDropZone({
  enabled,
  dragging,
}: {
  enabled: boolean;
  dragging: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: KB_TREE_ROOT_BOTTOM_DROP_ID,
    disabled: !enabled || !dragging,
  });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        'mt-2 min-h-12 flex-1 rounded-lg transition-colors',
        dragging &&
          'flex items-start justify-center border border-dashed border-transparent pt-2.5 text-[11px] text-muted-foreground/70',
        isOver && 'border-primary bg-primary/10 font-medium text-primary',
      )}
    >
      {dragging && isOver ? t.moveToRoot : null}
    </div>
  );
}

export interface KbTreeBranchViewProps {
  branch: KbTreeBranch;
  /** Резервировать ли слот под шеврон у листьев (true, если в дереве есть папки или вложенные ветки). */
  reserveChevronSlot: boolean;
  selectedPageId: string | null;
  collapsed: ReadonlySet<string>;
  canEdit: boolean;
  onToggleCollapse: (id: string) => void;
  onSelectPage: (pageId: string) => void;
  onCreateNode: (kind: 'folder' | 'page', parentId: string | null) => void;
  onRename: (item: KbTreeItem) => void;
  onTogglePin: (item: KbTreeItem) => void;
  onArchive: (item: KbTreeItem) => void;
  onRestore: (item: KbTreeItem) => void;
  onDelete: (item: KbTreeItem) => void;
}

/**
 * Рекурсивный узел дерева папок и статей базы знаний с DnD, мгновенным раскрытием
 * папок-контейнеров по клику (модель Confluence/Obsidian), вертикальной направляющей
 * вложенности (канон Primer/Fluent 2) и ПКМ-меню (#1208).
 * Вынесен из `kb-tree.tsx` по правилу I5 (≤ 300 строк).
 */
export function KbTreeBranchView({
  branch,
  reserveChevronSlot,
  selectedPageId,
  collapsed,
  canEdit,
  onToggleCollapse,
  onSelectPage,
  onCreateNode,
  onRename,
  onTogglePin,
  onArchive,
  onRestore,
  onDelete,
}: KbTreeBranchViewProps) {
  const { item, children, depth } = branch;
  const isFolder = item.kind === 'folder';
  const hasChildren = children.length > 0 || isFolder;
  const isExpanded = !collapsed.has(item.id);
  const selected = !isFolder && selectedPageId === item.id;
  const draggableEnabled = canEdit && item.status !== 'archived';
  /** Показывать ли пустой слот шеврона: на всех вложенных уровнях и на корне, если есть ветки. */
  const showChevronSlot = hasChildren || depth > 0 || reserveChevronSlot;
  /**
   * Внешний и внутренний отступы строки: плашка дочернего узла (`depth > 0`) начинается
   * с зазором `6px` правее вертикальной линии родителя (стиль Obsidian/Linear), не разрезая
   * скруглённый фон выделения, а сумма `margin + padding` сохраняет шаг `+16px` на уровень.
   */
  const rowMarginLeft = depth > 0 ? depth * TREE_INDENT_PX + 4 : 0;
  const rowPaddingLeft = depth > 0 ? 2 : showChevronSlot ? TREE_BASE_PAD_PX : 10;

  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: item.id,
    disabled: !draggableEnabled,
  });
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: item.id,
    disabled: !draggableEnabled,
  });

  const setRowRef = (el: HTMLDivElement | null) => {
    setDragRef(el);
    setDropRef(el);
  };

  const rowContent = (
    <div
      ref={setRowRef}
      style={{ marginLeft: `${rowMarginLeft}px`, paddingLeft: `${rowPaddingLeft}px` }}
      className={cn(
        'group flex items-start gap-1 rounded-lg pr-2 text-sm transition-colors',
        selected
          ? 'bg-accent font-medium text-foreground'
          : 'text-foreground/85 hover:bg-accent/50',
        isDragging && 'opacity-40',
        isOver && 'ring-1 ring-primary',
        item.status === 'archived' && 'opacity-60',
      )}
    >
      {hasChildren ? (
        <button
          type="button"
          onClick={() => onToggleCollapse(item.id)}
          aria-label={isExpanded ? ui.nav.collapse : ui.nav.expand}
          className="mt-2 flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
        >
          {isExpanded ? (
            <ChevronDown className="size-3.5" />
          ) : (
            <ChevronRight className="size-3.5" />
          )}
        </button>
      ) : showChevronSlot ? (
        <span aria-hidden className="size-4 shrink-0" />
      ) : null}

      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-expanded={isFolder ? isExpanded : undefined}
        onClick={(event) => {
          // Папка — чистый контейнер (модель Confluence/Obsidian): клик раскрывает/сворачивает
          // ветку без сброса открытой статьи справа. Статья открывается одиночным кликом,
          // а её вложенные подстраницы переключаются двойным кликом (чётные detail).
          if (isFolder) {
            onToggleCollapse(item.id);
            return;
          }
          if (event.detail <= 1) onSelectPage(item.id);
          if (hasChildren && event.detail >= 2 && event.detail % 2 === 0) {
            onToggleCollapse(item.id);
          }
        }}
        onDoubleClick={(event) => {
          if (!isFolder && hasChildren && event.detail === 0) onToggleCollapse(item.id);
        }}
        className="flex min-w-0 flex-1 items-start gap-2 py-1.5 text-left select-none"
      >
        <span className="flex h-5 shrink-0 items-center text-muted-foreground">
          {item.kind === 'folder' ? (
            isExpanded ? (
              <FolderOpen className="size-4" />
            ) : (
              <Folder className="size-4" />
            )
          ) : (
            <FileText className="size-4" />
          )}
        </span>
        <span className="min-w-0 flex-1 pt-px line-clamp-2 leading-5">{item.title}</span>
        {item.status === 'draft' ? (
          <span className="mt-0.5 shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] leading-none font-medium text-muted-foreground">
            {t.status.draft}
          </span>
        ) : null}
      </button>
    </div>
  );

  return (
    <div>
      {canEdit ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>{rowContent}</ContextMenuTrigger>
          <ContextMenuContent className="w-52">
            {item.status !== 'archived' ? (
              <>
                <ContextMenuItem onSelect={() => onCreateNode('page', item.id)}>
                  <FilePlus2 className="size-4" />
                  {t.newChildPage}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onCreateNode('folder', item.id)}>
                  <FolderPlus className="size-4" />
                  {t.newChildFolder}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onRename(item)}>
                  <Pencil className="size-4" />
                  {t.rename}
                </ContextMenuItem>
                {!isFolder ? (
                  <ContextMenuItem onSelect={() => onTogglePin(item)}>
                    {item.isPinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
                    {item.isPinned ? t.unpinPage : t.pinPage}
                  </ContextMenuItem>
                ) : null}
                <ContextMenuSeparator />
                <ContextMenuItem onSelect={() => onArchive(item)}>
                  <Archive className="size-4" />
                  {t.archivePage}
                </ContextMenuItem>
                {item.status === 'draft' ? (
                  <ContextMenuItem variant="destructive" onSelect={() => onDelete(item)}>
                    <Trash2 className="size-4" />
                    {t.deleteDraft}
                  </ContextMenuItem>
                ) : null}
              </>
            ) : (
              <>
                <ContextMenuItem onSelect={() => onRestore(item)}>
                  <RotateCcw className="size-4" />
                  {t.restorePage}
                </ContextMenuItem>
                <ContextMenuItem variant="destructive" onSelect={() => onDelete(item)}>
                  <Trash2 className="size-4" />
                  {t.deleteForever}
                </ContextMenuItem>
              </>
            )}
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        rowContent
      )}

      {hasChildren && isExpanded && children.length > 0 ? (
        <div className="relative mt-0.5 space-y-0.5">
          {/* Тихая вертикальная направляющая от центра шеврона папки до её последнего ребёнка. */}
          <span
            aria-hidden
            style={{ left: `${TREE_GUIDE_CENTER_OFFSET_PX + depth * TREE_INDENT_PX}px` }}
            className="pointer-events-none absolute top-0.5 bottom-1.5 z-10 w-px bg-border/75"
          />
          {children.map((child) => (
            <KbTreeBranchView
              key={child.item.id}
              branch={child}
              reserveChevronSlot={reserveChevronSlot}
              selectedPageId={selectedPageId}
              collapsed={collapsed}
              canEdit={canEdit}
              onToggleCollapse={onToggleCollapse}
              onSelectPage={onSelectPage}
              onCreateNode={onCreateNode}
              onRename={onRename}
              onTogglePin={onTogglePin}
              onArchive={onArchive}
              onRestore={onRestore}
              onDelete={onDelete}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
