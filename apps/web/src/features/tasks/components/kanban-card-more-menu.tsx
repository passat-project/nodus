import { Fragment, useRef, useState } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { ChevronDown, Loader2, Lock, Zap } from 'lucide-react';
import {
  splitTransitionBlockers,
  ui,
  type TaskDetail,
  type TaskPrimaryAction,
  type TransitionWindowAccess,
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
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { gateReasonsText } from '../../../shared/tasks/transition-error.js';
import { transitionIconFor } from '../../../shared/workflow/transition-icon.js';

/** Права окна по умолчанию, пока деталь задачи ещё не попала в кэш: вводные гейты не вешают замок. */
const DEFAULT_WINDOW_ACCESS: TransitionWindowAccess = {
  canEdit: true,
  canLogTime: true,
  canCheck: true,
};

/** Общие параметры запроса меню split-кнопки (используются для загрузки и hover-предзагрузки). */
export function cardMoreActionsQuery(taskId: string) {
  return {
    queryKey: ['tasks', 'card-more-actions', taskId] as const,
    staleTime: 10_000,
    queryFn: async () => {
      const [transitions, actions] = await Promise.all([
        api<WorkflowTransition[]>(`/tasks/${taskId}/transitions`),
        api<WorkflowAction[]>(`/tasks/${taskId}/actions`),
      ]);
      return { transitions, actions };
    },
  };
}

/** Прогревает меню split-кнопки при наведении на карточку/стрелочку — клик открывает список мгновенно без спиннера. */
export function prefetchKanbanMoreActions(queryClient: QueryClient, taskId: string): void {
  void queryClient.prefetchQuery(cardMoreActionsQuery(taskId));
}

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
  access: TransitionWindowAccess,
): MenuEntry[] {
  const skipTransitionId =
    primary.kind === 'transition' || primary.kind === 'press' ? primary.id : null;
  const skipActionId = primary.kind === 'action' ? primary.id : null;

  const toTransitionEntry = (transition: WorkflowTransition): MenuEntry => {
    // Замочек и причина показываются только для внешних блокеров, которые нельзя закрыть вводом в окне (#1441).
    const { external } = splitTransitionBlockers(transition.blockedBy, access);
    const blocked = external.length > 0;
    return {
      key: `t:${transition.id}`,
      item: { kind: 'transition', transition },
      name: transition.name,
      title: `${transition.name}: ${transition.toStageName}`,
      blocked,
      blockedText: blocked
        ? `${ui.tasks.processBlockedMissing} ${gateReasonsText(external)}`
        : null,
      rare: transition.display === 'menu',
    };
  };

  const toActionEntry = (action: WorkflowAction): MenuEntry => {
    const { external } = splitTransitionBlockers(action.blockedBy, access);
    const blocked = external.length > 0;
    return {
      key: `a:${action.id}`,
      item: { kind: 'action', action },
      name: action.name,
      title: action.form?.enabled ? `${action.name} — ${ui.tasks.actionOpensWindow}` : action.name,
      blocked,
      blockedText: blocked
        ? `${ui.tasks.processBlockedMissing} ${gateReasonsText(external)}`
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
  const queryClient = useQueryClient();
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Ширина выпадающего списка всегда равна ширине всей split-кнопки карточки,
  // чтобы пункты читались как аккуратный раскрытый набор кнопок того же калибра.
  const [menuWidth, setMenuWidth] = useState<number | undefined>(undefined);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      const splitEl = triggerRef.current?.closest('[data-card-primary-split]');
      if (splitEl) {
        const width = Math.round(splitEl.getBoundingClientRect().width);
        if (width > 0) setMenuWidth(width);
      }
    }
    setOpen(nextOpen);
  };

  const { data, isPending, isError } = useQuery({
    ...cardMoreActionsQuery(taskId),
    enabled: open,
  });

  const cachedTask = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId));
  const access: TransitionWindowAccess = cachedTask?.access ?? DEFAULT_WINDOW_ACCESS;
  const entries = data ? buildMenuEntries(data.transitions, data.actions, primary, access) : [];
  const firstRareIndex = entries.findIndex((entry) => entry.rare);

  const press = primary.kind === 'press' ? primary.press : undefined;
  const isMyPressed = Boolean(press && !press.canSubmit && press.myState === 'pressed');
  const isMutedTone = primary.blocked || Boolean(press && !press.canSubmit && !isMyPressed);

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger
        ref={triggerRef}
        data-card-more-actions=""
        disabled={disabled}
        aria-label={ui.tasks.moreActions}
        title={ui.tasks.moreActions}
        onPointerEnter={() => prefetchKanbanMoreActions(queryClient, taskId)}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          'group/split flex h-full w-[1.8rem] shrink-0 items-center justify-center rounded-r-md p-0 transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring/40',
          isMutedTone
            ? 'border border-border/80 bg-muted/40 text-muted-foreground hover:bg-muted/70 hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground'
            : isMyPressed
              ? 'border border-success/35 bg-success-soft/50 text-success hover:bg-success-soft data-[state=open]:bg-success-soft'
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
        style={{
          ...(menuWidth ? { width: `${menuWidth}px` } : {}),
          borderRadius: 'var(--radius-md)',
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          'min-w-0 overflow-hidden rounded-md border border-border/80 bg-popover p-0 shadow-md ring-0',
          !menuWidth && 'w-44',
        )}
      >
        {isPending ? (
          <div className="flex h-[calc(1.8rem-2px)] items-center justify-center gap-1.5 pl-2 pr-[2.3rem] text-xs text-muted-foreground">
            <Loader2 className="size-[0.8rem] shrink-0 animate-spin" strokeWidth={2} />
            <span className="leading-none pt-px">{ui.common.loading}</span>
          </div>
        ) : isError ? (
          <div className="flex h-[calc(1.8rem-2px)] items-center justify-center pl-2 pr-[2.3rem] text-xs text-muted-foreground">
            {ui.common.loadError}
          </div>
        ) : entries.length === 0 ? (
          <div className="flex h-[calc(1.8rem-2px)] items-center justify-center pl-2 pr-[2.3rem] text-xs text-muted-foreground">
            {ui.common.empty}
          </div>
        ) : (
          <div className="flex flex-col">
            {entries.map((entry, index) => {
              const Icon =
                entry.item.kind === 'transition'
                  ? transitionIconFor(
                      entry.item.transition.toStageState,
                      entry.item.transition.toStageOutcome,
                    )
                  : Zap;
              // Компенсируем ширину правой стрелочки `1.8rem` справа (`0.5rem + 1.8rem = 2.3rem`),
              // чтобы центр пункта меню точно совпал с центром левой части главной кнопки.
              const rowContent = (
                <div className="flex h-full w-full min-w-0 items-center justify-center gap-1.5 pl-2 pr-[2.3rem]">
                  {entry.blockedText ? (
                    <Lock
                      data-card-more-lock=""
                      className="size-[0.8rem] shrink-0"
                      strokeWidth={2}
                    />
                  ) : (
                    <Icon className="size-[0.8rem] shrink-0" strokeWidth={2} />
                  )}
                  <span className="truncate leading-none pt-px font-medium">{entry.name}</span>
                </div>
              );
              const isRareBoundary = index === firstRareIndex && firstRareIndex > 0;
              return (
                <Fragment key={entry.key}>
                  {isRareBoundary ? (
                    <DropdownMenuSeparator className="my-0 bg-border/80" />
                  ) : index > 0 ? (
                    <DropdownMenuSeparator className="my-0 bg-border/40" />
                  ) : null}
                  <DropdownMenuItem
                    data-blocked={entry.blocked || undefined}
                    data-card-more-item={entry.key}
                    title={entry.blocked ? undefined : entry.title}
                    className={cn(
                      'h-[calc(1.8rem-2px)] w-full cursor-pointer justify-center rounded-none p-0 text-xs font-medium transition-colors',
                      entry.blocked
                        ? 'text-muted-foreground focus:bg-muted/60 focus:text-muted-foreground not-data-[variant=destructive]:focus:**:text-muted-foreground'
                        : 'text-foreground focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground',
                    )}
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
            })}
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
