import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Loader2, Lock, Zap } from 'lucide-react';
import {
  ui,
  type TaskPrimaryAction,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { api } from '../../../shared/api-client.js';
import { gateReasonsText } from '../../../shared/tasks/transition-error.js';
import { transitionIconFor } from '../../../shared/workflow/transition-icon.js';

/** Выбранный пункт выпадающего меню split-кнопки карточки канбана (#438). */
export type KanbanSecondaryItem =
  | { kind: 'transition'; transition: WorkflowTransition }
  | { kind: 'action'; action: WorkflowAction };

/** Подготовленная строка меню для отрисовки. */
interface MenuEntry {
  key: string;
  item: KanbanSecondaryItem;
  name: string;
  title: string;
  blocked: boolean;
  blockedText: string | null;
  rare: boolean;
}

/** Собирает и сортирует доступные пункты меню (исключая уже показанную главную кнопку):
 *  сначала видимые переходы и действия, затем под разделителем скрытые (`display === 'menu'`). */
function buildMenuEntries(
  transitions: readonly WorkflowTransition[],
  actions: readonly WorkflowAction[],
  primary: TaskPrimaryAction,
): MenuEntry[] {
  const skipTransitionId =
    primary.kind === 'transition' || primary.kind === 'press' ? primary.id : null;
  const skipActionId = primary.kind === 'action' ? primary.id : null;

  const toTransitionEntry = (transition: WorkflowTransition): MenuEntry => {
    const blocked = transition.blockedBy.length > 0;
    return {
      key: `t:${transition.id}`,
      item: { kind: 'transition', transition },
      name: transition.name,
      title: `${transition.name}: ${transition.toStageName}`,
      blocked,
      blockedText: blocked
        ? `${ui.tasks.processBlockedMissing} ${gateReasonsText(transition.blockedBy)}`
        : null,
      rare: transition.display === 'menu',
    };
  };

  const toActionEntry = (action: WorkflowAction): MenuEntry => {
    const blocked = action.blockedBy.length > 0;
    return {
      key: `a:${action.id}`,
      item: { kind: 'action', action },
      name: action.name,
      title: action.form?.enabled ? `${action.name} — ${ui.tasks.actionOpensWindow}` : action.name,
      blocked,
      blockedText: blocked
        ? `${ui.tasks.processBlockedMissing} ${gateReasonsText(action.blockedBy)}`
        : null,
      rare: action.display === 'menu',
    };
  };

  const tEntries = transitions.filter((t) => t.id !== skipTransitionId).map(toTransitionEntry);
  const aEntries = actions.filter((a) => a.id !== skipActionId).map(toActionEntry);
  const visible = [
    ...tEntries.filter((entry) => !entry.rare),
    ...aEntries.filter((entry) => !entry.rare),
  ];
  const hidden = [
    ...tEntries.filter((entry) => entry.rare),
    ...aEntries.filter((entry) => entry.rare),
  ];
  return [...visible, ...hidden];
}

/**
 * Правая половинка split-кнопки карточки канбана (`▾`, #438):
 * - при загрузке доски не делает ни одного лишнего запроса;
 * - по клику лениво запрашивает `GET /tasks/:id/transitions` и `/actions`;
 * - показывает все остальные доступные кнопки задачи компактно: видимые сверху,
 *   скрытые (`display === 'menu'`) внизу под разделителем; для заблокированных
 *   рисуется только замочек, а причина блокировки — в тултипе по наведению на него.
 */
export function KanbanCardMoreMenu({
  taskId,
  primary,
  disabled = false,
  onSelect,
}: {
  taskId: string;
  primary: TaskPrimaryAction;
  disabled?: boolean;
  onSelect: (item: KanbanSecondaryItem) => void;
}) {
  const [open, setOpen] = useState(false);

  const { data, isPending, isError } = useQuery({
    queryKey: ['tasks', 'card-more-actions', taskId],
    enabled: open,
    staleTime: 5_000,
    queryFn: async () => {
      const [transitions, actions] = await Promise.all([
        api<WorkflowTransition[]>(`/tasks/${taskId}/transitions`),
        api<WorkflowAction[]>(`/tasks/${taskId}/actions`),
      ]);
      return { transitions, actions };
    },
  });

  const entries = data ? buildMenuEntries(data.transitions, data.actions, primary) : [];
  const firstRareIndex = entries.findIndex((entry) => entry.rare);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        data-card-more-actions=""
        disabled={disabled}
        aria-label={ui.tasks.moreActions}
        title={ui.tasks.moreActions}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          'group/split flex h-full w-[1.8rem] shrink-0 items-center justify-center rounded-r-md p-0 transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring/40',
          primary.blocked
            ? 'border border-border/80 bg-muted/40 text-muted-foreground hover:bg-muted/70 hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground'
            : 'border-l border-primary/20 bg-primary/12 text-primary hover:bg-primary hover:text-primary-foreground data-[state=open]:bg-primary data-[state=open]:text-primary-foreground',
          disabled && 'opacity-60',
        )}
      >
        <ChevronDown
          className="block size-[0.8rem] shrink-0 transition-transform duration-150 group-data-[state=open]/split:rotate-180"
          strokeWidth={2}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={4}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className="w-auto! max-w-64 min-w-40"
      >
        {isPending ? (
          <div className="flex items-center gap-2 px-2 py-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 shrink-0 animate-spin" strokeWidth={1.75} />
            <span>{ui.common.loading}</span>
          </div>
        ) : isError ? (
          <div className="px-2 py-2 text-xs text-muted-foreground">{ui.common.loadError}</div>
        ) : entries.length === 0 ? (
          <div className="px-2 py-2 text-xs text-muted-foreground">{ui.common.empty}</div>
        ) : (
          entries.map((entry, index) => {
            const Icon =
              entry.item.kind === 'transition'
                ? transitionIconFor(
                    entry.item.transition.toStageState,
                    entry.item.transition.toStageOutcome,
                  )
                : Zap;
            const rowContent = (
              <div className="flex w-full min-w-0 items-center gap-2">
                <Icon
                  className={cn(
                    'size-3.5 shrink-0',
                    entry.blocked ? 'text-muted-foreground' : 'text-foreground/80',
                  )}
                  strokeWidth={1.75}
                />
                <span
                  className={cn(
                    'min-w-0 truncate font-medium',
                    entry.blocked && 'text-muted-foreground',
                  )}
                >
                  {entry.name}
                </span>
                {entry.blockedText ? (
                  <Lock
                    data-card-more-lock=""
                    className="ml-auto size-3.5 shrink-0 text-muted-foreground"
                    strokeWidth={2}
                  />
                ) : null}
              </div>
            );
            return (
              <Fragment key={entry.key}>
                {index === firstRareIndex && firstRareIndex > 0 ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  data-blocked={entry.blocked || undefined}
                  data-card-more-item={entry.key}
                  title={entry.blocked ? undefined : entry.title}
                  className="h-auto min-h-8 items-center px-2 py-1.5 text-xs"
                  onSelect={() => {
                    setOpen(false);
                    onSelect(entry.item);
                  }}
                >
                  {entry.blockedText ? (
                    <Tooltip>
                      <TooltipTrigger asChild>{rowContent}</TooltipTrigger>
                      <TooltipContent side="right" sideOffset={10}>
                        {entry.blockedText}
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    rowContent
                  )}
                </DropdownMenuItem>
              </Fragment>
            );
          })
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
