import type { ReactNode } from 'react';
import {
  Archive,
  FilePlus2,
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

const t = ui.kb;

/** Параметры контекстного ПКМ-меню узла дерева и блока «Закреплённое» базы знаний. */
export interface KbTreeNodeContextMenuProps {
  item: KbTreeItem;
  canEdit: boolean;
  onCreateNode: (kind: 'folder' | 'page', parentId: string | null) => void;
  onRename: (item: KbTreeItem) => void;
  onTogglePin: (item: KbTreeItem) => void;
  onArchive: (item: KbTreeItem) => void;
  onRestore: (item: KbTreeItem) => void;
  onDelete: (item: KbTreeItem) => void;
  children: ReactNode;
}

/**
 * Единое контекстное меню (ПКМ) для узлов дерева БЗ и закреплённых статей (#1208, #1219):
 * позволяет откреплять, переименовывать, создавать вложенные элементы, архивировать и удалять
 * как из основного дерева, так и прямо из блока «Закреплённое» сверху.
 */
export function KbTreeNodeContextMenu({
  item,
  canEdit,
  onCreateNode,
  onRename,
  onTogglePin,
  onArchive,
  onRestore,
  onDelete,
  children,
}: KbTreeNodeContextMenuProps) {
  if (!canEdit) return <>{children}</>;

  const isFolder = item.kind === 'folder';

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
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
  );
}
