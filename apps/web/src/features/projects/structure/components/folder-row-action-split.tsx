import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ui,
  type FolderActionDef,
  type FolderAvailableAction,
  type FolderAvailableActionsResponse,
  type ProjectNode,
} from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';
import { ChevronDown, Loader2, Lock, Zap } from 'lucide-react';
import { toast } from 'sonner';

import { api } from '../../../../shared/api-client.js';
import { toastApiError } from '../../../../shared/api/error-toast.js';
import { projectsKeys } from '../../../../shared/api/projects-list.js';
import { useFolderActions } from '../api/folder-actions-api.js';

/** Выбрать главное действие типа папки для левой части сплит-кнопки:
 *  приоритет `primary` → `button` → первое по `sortOrder`. */
function pickPrimaryAction(actions: readonly FolderActionDef[]): FolderActionDef | null {
  if (actions.length === 0) return null;
  const sorted = [...actions].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  return (
    sorted.find((a) => a.display === 'primary') ??
    sorted.find((a) => a.display === 'button') ??
    sorted[0] ??
    null
  );
}

/**
 * Компактная сплит-кнопка действий прямо на строке папки дерева структуры (#865):
 * - левая часть в один клик запрашивает и запускает главное действие папки;
 * - правая стрелка `▾` лениво загружает и раскрывает список всех доступных
 *   пользователю действий этой папки (0 фоновых запросов при рендере дерева).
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
  const queryClient = useQueryClient();
  const [menuOpen, setMenuOpen] = useState(false);
  const [launching, setLaunching] = useState(false);
  const lazyActions = useFolderActions(projectId, node.id, menuOpen);
  const primary = pickPrimaryAction(kindActions);
  if (!primary) return null;

  const s = ui.nodeKinds.actions;

  async function handlePrimaryClick() {
    if (!primary || launching) return;
    setLaunching(true);
    try {
      const available = await queryClient.fetchQuery({
        queryKey: projectsKeys.nodeActions(projectId, node.id),
        queryFn: async () => {
          const res = await api<FolderAvailableActionsResponse>(
            `/projects/${projectId}/nodes/${node.id}/actions`,
          );
          return res.actions;
        },
        staleTime: 10_000,
      });
      const live = available.find((item) => item.id === primary.id);
      if (live) {
        onRunFolderAction(node, live);
      } else if (available.length > 0) {
        setMenuOpen(true);
      } else {
        toast.info(s.actionUnavailable);
      }
    } catch (error) {
      toastApiError(error);
    } finally {
      setLaunching(false);
    }
  }

  return (
    <div
      className="ml-auto flex shrink-0 items-center pl-2"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="inline-flex h-7 items-center overflow-hidden rounded-lg border border-border bg-card text-xs font-medium text-foreground transition-colors hover:border-primary/40">
        <button
          type="button"
          disabled={launching}
          onClick={() => void handlePrimaryClick()}
          className="inline-flex h-full items-center gap-1.5 px-2.5 leading-none pt-px transition-colors hover:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          {launching ? (
            <Loader2 className="size-3 shrink-0 animate-spin text-primary" aria-hidden />
          ) : (
            <Zap className="size-3 shrink-0 text-primary" aria-hidden />
          )}
          <span className="whitespace-nowrap">{primary.name}</span>
        </button>

        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={s.moreActionsLabel}
              title={s.moreActionsLabel}
              className={cn(
                'inline-flex h-full w-6 items-center justify-center border-l border-border text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                menuOpen && 'bg-accent/60 text-foreground',
              )}
            >
              <ChevronDown className="size-3.5" aria-hidden />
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
                  <DropdownMenuItem
                    key={action.id}
                    onSelect={() => onRunFolderAction(node, action)}
                  >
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
    </div>
  );
}
