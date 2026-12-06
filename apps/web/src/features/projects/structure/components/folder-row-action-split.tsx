import { useState } from 'react';
import {
  ui,
  type FolderActionDef,
  type FolderAvailableAction,
  type ProjectNode,
} from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';
import { Lock, Zap } from 'lucide-react';

import { useFolderActions } from '../api/folder-actions-api.js';

/**
 * Компактная кнопка-молния действий на строке папки дерева структуры (#865):
 * занимает только иконку (28px, без текста — никогда не теснит название папки
 * и не обрезается ни при каком масштабе), по клику лениво загружает и открывает
 * поповер со всеми доступными пользователю действиями этой папки.
 */
export function FolderRowActionSplit({
  projectId,
  node,
  kindActions,
  onRunFolderAction,
}: {
  projectId: string;
  node: ProjectNode;
  kindActions: readonly FolderActionDef[];
  onRunFolderAction: (node: ProjectNode, action: FolderAvailableAction) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const lazyActions = useFolderActions(projectId, node.id, menuOpen);
  if (kindActions.length === 0) return null;

  const s = ui.nodeKinds.actions;

  return (
    <div
      className="ml-auto flex shrink-0 items-center pl-1"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={s.menuGroupTitle}
            title={s.menuGroupTitle}
            className={cn(
              'inline-flex size-7 items-center justify-center rounded-lg border border-border/80 bg-card text-primary transition-colors hover:border-primary/40 hover:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
              menuOpen && 'border-primary/50 bg-accent/60',
            )}
          >
            <Zap className="size-3.5" strokeWidth={1.75} aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          {lazyActions.isLoading ? (
            <DropdownMenuItem disabled>{s.loadingActions}</DropdownMenuItem>
          ) : (lazyActions.data ?? []).length === 0 ? (
            <DropdownMenuItem disabled>{s.noAvailableActions}</DropdownMenuItem>
          ) : (
            (lazyActions.data ?? []).map((action) => {
              const blocked = action.blockedBy.length > 0;
              return (
                <DropdownMenuItem key={action.id} onSelect={() => onRunFolderAction(node, action)}>
                  {blocked ? (
                    <Lock className="size-3.5 text-muted-foreground" aria-hidden />
                  ) : (
                    <Zap className="size-3.5 text-primary" aria-hidden />
                  )}
                  <span>{action.name}</span>
                </DropdownMenuItem>
              );
            })
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
