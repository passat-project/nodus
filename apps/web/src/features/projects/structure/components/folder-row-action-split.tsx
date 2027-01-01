import { useState } from 'react';
import {
  splitTransitionBlockers,
  ui,
  type FolderActionDef,
  type FolderAvailableAction,
  type ProjectNode,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { NodeLabel } from '@nodus/ui/components/node-label';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';
import { Lock, Zap } from 'lucide-react';

import { gateReasonsText } from '../../../../shared/tasks/transition-error.js';
import { useFolderActions } from '../api/folder-actions-api.js';

/**
 * Компактная кнопка-молния действий на строке папки дерева структуры (#865, #1453):
 * занимает только иконку (28px, без текста — никогда не теснит название папки
 * и не обрезается ни при каком масштабе), по клику лениво загружает и открывает
 * поповер со всеми доступными пользователю действиями этой папки. Замочек
 * ставится только на внешние блокеры; поля, заполняемые в окне, остаются без замка.
 */
export function FolderRowActionSplit({
  projectId,
  node,
  kindActions,
  canEdit = true,
  onRunFolderAction,
}: {
  projectId: string;
  node: ProjectNode;
  kindActions: readonly FolderActionDef[];
  canEdit?: boolean;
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
        <DropdownMenuContent align="end" className="w-auto min-w-48 max-w-[22rem]">
          {lazyActions.isLoading ? (
            <DropdownMenuItem disabled>{s.loadingActions}</DropdownMenuItem>
          ) : (lazyActions.data ?? []).length === 0 ? (
            <DropdownMenuItem disabled>{s.noAvailableActions}</DropdownMenuItem>
          ) : (
            (lazyActions.data ?? []).map((action) => {
              const { external } = splitTransitionBlockers(action.blockedBy, {
                canEdit,
                canLogTime: false,
                canCheck: false,
              });
              const blocked = external.length > 0;
              const blockedText = blocked
                ? `${ui.tasks.processBlockedMissing} ${gateReasonsText(external)}`
                : null;
              // Строка пункта остаётся компактной (замок + название), а полная причина
              // выносится в Tooltip при наведении, чтобы поповер не раздувался (#2089).
              const rowContent = (
                <div className="flex w-full min-w-0 items-center gap-1.5 px-1.5 py-1">
                  {blocked ? (
                    <Lock
                      data-slot-lock=""
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  ) : (
                    <Zap className="size-3.5 shrink-0 text-primary" aria-hidden />
                  )}
                  <span className={cn('min-w-0 truncate', blocked && 'text-muted-foreground')}>
                    {action.name}
                  </span>
                </div>
              );
              return (
                <DropdownMenuItem
                  key={action.id}
                  data-blocked={blocked || undefined}
                  onSelect={() => onRunFolderAction(node, action)}
                  className="p-0"
                >
                  {blockedText ? (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>{rowContent}</TooltipTrigger>
                        <TooltipContent side="left" sideOffset={10} className="whitespace-normal">
                          {blockedText}
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  ) : (
                    rowContent
                  )}
                </DropdownMenuItem>
              );
            })
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Секция кнопок действий папки в боковой панели свойств (#1453):
 *  замок слева только при внешних блокерах, поля окна остаются без замка. */
export function FolderPanelActions({
  actions,
  canEdit,
  disabled,
  onRun,
}: {
  actions: readonly FolderAvailableAction[];
  canEdit: boolean;
  disabled: boolean;
  onRun: (action: FolderAvailableAction) => void;
}) {
  if (actions.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <NodeLabel label={ui.nodeKinds.actions.sectionTitle} />
      <div className="flex flex-wrap gap-1.5">
        {actions.map((action) => {
          const { external } = splitTransitionBlockers(action.blockedBy, {
            canEdit,
            canLogTime: false,
            canCheck: false,
          });
          const blocked = external.length > 0;
          return (
            <Button
              key={action.id}
              size="sm"
              variant="secondary"
              data-blocked={blocked || undefined}
              title={
                blocked
                  ? `${ui.tasks.processBlockedMissing} ${gateReasonsText(external)}`
                  : action.name
              }
              disabled={disabled}
              onClick={() => onRun(action)}
            >
              {blocked ? (
                <Lock data-slot-lock="" className="size-3.5" />
              ) : (
                <Zap className="size-3.5" />
              )}
              {action.name}
            </Button>
          );
        })}
      </div>
    </section>
  );
}
