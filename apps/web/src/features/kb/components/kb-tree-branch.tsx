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
 * Рекурсивный узел дерева папок и статей базы знаний с DnD, двойным кликом
 * раскрытия веток и плавающим контекстным меню без сдвига текста (#1208).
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
  onTogglePin,
  onArchive,
  onRestore,
  onDelete,
}: KbTreeBranchViewProps) {
  const { item, children, depth } = branch;
  const hasChildren = children.length > 0 || item.kind === 'folder';
  const isExpanded = !collapsed.has(item.id);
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
        style={{ paddingLeft: `${depth * 12 + (hasChildren ? 6 : 10)}px` }}
        className={cn(
          'group relative flex items-start gap-1 rounded-lg pr-2 text-sm transition-colors',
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
          onClick={(event) => {
            if (event.detail <= 1) onSelectPage(item.id);
            // Нативный dblclick в браузере срабатывает только при detail === 2 и молчит на 4-м/6-м клике без паузы 500мс;
            // обработка чётных кликов позволяет быстро сворачивать и разворачивать папку сериями без задержки.
            if (hasChildren && event.detail >= 2 && event.detail % 2 === 0) {
              onToggleCollapse(item.id);
            }
          }}
          onDoubleClick={(event) => {
            if (hasChildren && event.detail === 0) onToggleCollapse(item.id);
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

        {canEdit ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={ui.common.rowMenu}
                className="pointer-events-none absolute top-1 right-1 flex size-6 items-center justify-center rounded-md bg-accent/95 text-muted-foreground opacity-0 shadow-xs transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 data-[state=open]:pointer-events-auto data-[state=open]:opacity-100 hover:text-foreground"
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
