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
import { cn } from '@nodus/ui/lib/utils';

import type { KbTreeBranch } from '../lib/kb-tree-utils.js';

const t = ui.kb;

/** Идентификатор зоны сброса DnD для возврата узла в корень базы знаний. */
export const KB_TREE_ROOT_DROP_ID = 'kb-drop-root';

/** Зона сброса DnD для переноса узла обратно в корень базы знаний. */
export function KbTreeRootDropZone() {
  const { setNodeRef, isOver } = useDroppable({ id: KB_TREE_ROOT_DROP_ID });
  return (
    <span
      ref={setNodeRef}
      className={cn(
        'rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors',
        isOver && 'bg-primary/15 text-primary',
      )}
    >
      {isOver ? t.moveToRoot : ''}
    </span>
  );
}

export interface KbTreeBranchViewProps {
  branch: KbTreeBranch;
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
 * папок-контейнеров по клику (модель Confluence/Obsidian) и ПКМ-меню (#1208).
 * Вынесен из `kb-tree.tsx` по правилу I5 (≤ 300 строк).
 */
export function KbTreeBranchView({
  branch,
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
      style={{ paddingLeft: `${depth * 12 + (hasChildren ? 6 : 10)}px` }}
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
          className="mt-1.5 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
        >
          {isExpanded ? (
            <ChevronDown className="size-3.5" />
          ) : (
            <ChevronRight className="size-3.5" />
          )}
        </button>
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
        <div className="mt-0.5 space-y-0.5">
          {children.map((child) => (
            <KbTreeBranchView
              key={child.item.id}
              branch={child}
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
