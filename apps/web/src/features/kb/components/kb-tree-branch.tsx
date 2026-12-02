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
  MoreHorizontal,
  Pin,
  PinOff,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { ui, type KbTreeItem } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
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
  activeAncestors: ReadonlySet<string>;
  canEdit: boolean;
  onToggleCollapse: (id: string) => void;
  onSelectPage: (pageId: string) => void;
  onCreateNode: (kind: 'folder' | 'page', parentId: string | null) => void;
  onTogglePin: (item: KbTreeItem) => void;
  onArchive: (item: KbTreeItem) => void;
  onRestore: (item: KbTreeItem) => void;
  onDelete: (item: KbTreeItem) => void;
}

/**
 * Рекурсивный узел дерева папок и статей базы знаний с DnD и контекстным меню (#1208).
 * Вынесен из `kb-tree.tsx` по правилу I5 (≤ 300 строк).
 */
export function KbTreeBranchView({
  branch,
  selectedPageId,
  collapsed,
  activeAncestors,
  canEdit,
  onToggleCollapse,
  onSelectPage,
  onCreateNode,
  onTogglePin,
  onArchive,
  onRestore,
  onDelete,
}: KbTreeBranchViewProps) {
  const { item, children, depth } = branch;
  const hasChildren = children.length > 0 || item.kind === 'folder';
  const isExpanded = !collapsed.has(item.id) || activeAncestors.has(item.id);
  const selected = selectedPageId === item.id;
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

  return (
    <div>
      <div
        ref={setRowRef}
        style={{ paddingLeft: `${depth * 14 + 6}px` }}
        className={cn(
          'group flex items-center gap-1 rounded-lg pr-1 text-sm transition-colors',
          selected
            ? 'bg-accent font-medium text-foreground'
            : 'text-foreground/85 hover:bg-accent/50',
          isDragging && 'opacity-40',
          isOver && 'ring-1 ring-primary',
          item.status === 'archived' && 'opacity-60',
        )}
      >
        <button
          type="button"
          onClick={() => (hasChildren ? onToggleCollapse(item.id) : onSelectPage(item.id))}
          aria-label={isExpanded ? ui.nav.collapse : ui.nav.expand}
          className={cn(
            'flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground',
            !hasChildren && 'invisible',
          )}
        >
          {isExpanded ? (
            <ChevronDown className="size-3.5" />
          ) : (
            <ChevronRight className="size-3.5" />
          )}
        </button>

        <button
          type="button"
          {...attributes}
          {...listeners}
          onClick={() => onSelectPage(item.id)}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left"
        >
          {item.kind === 'folder' ? (
            isExpanded ? (
              <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
            ) : (
              <Folder className="size-4 shrink-0 text-muted-foreground" />
            )
          ) : (
            <FileText className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{item.title}</span>
          {item.status === 'draft' ? (
            <span className="ml-auto shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] font-medium text-muted-foreground">
              {t.status.draft}
            </span>
          ) : null}
        </button>

        {canEdit ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={ui.common.rowMenu}
                className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 hover:bg-accent hover:text-foreground"
              >
                <MoreHorizontal className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {item.status !== 'archived' ? (
                <>
                  <DropdownMenuItem onSelect={() => onCreateNode('page', item.id)}>
                    <FilePlus2 className="size-4" />
                    {t.newChildPage}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onCreateNode('folder', item.id)}>
                    <FolderPlus className="size-4" />
                    {t.newChildFolder}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onTogglePin(item)}>
                    {item.isPinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
                    {item.isPinned ? t.unpinPage : t.pinPage}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => onArchive(item)}>
                    <Archive className="size-4" />
                    {t.archivePage}
                  </DropdownMenuItem>
                  {item.status === 'draft' ? (
                    <DropdownMenuItem className="text-danger" onSelect={() => onDelete(item)}>
                      <Trash2 className="size-4" />
                      {t.deleteDraft}
                    </DropdownMenuItem>
                  ) : null}
                </>
              ) : (
                <>
                  <DropdownMenuItem onSelect={() => onRestore(item)}>
                    <RotateCcw className="size-4" />
                    {t.restorePage}
                  </DropdownMenuItem>
                  <DropdownMenuItem className="text-danger" onSelect={() => onDelete(item)}>
                    <Trash2 className="size-4" />
                    {t.deleteForever}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      {hasChildren && isExpanded && children.length > 0 ? (
        <div className="mt-0.5 space-y-0.5">
          {children.map((child) => (
            <KbTreeBranchView
              key={child.item.id}
              branch={child}
              selectedPageId={selectedPageId}
              collapsed={collapsed}
              activeAncestors={activeAncestors}
              canEdit={canEdit}
              onToggleCollapse={onToggleCollapse}
              onSelectPage={onSelectPage}
              onCreateNode={onCreateNode}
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
