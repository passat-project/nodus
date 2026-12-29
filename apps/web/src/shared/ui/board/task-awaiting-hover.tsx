import { useState, type ReactNode } from 'react';
import { Check, Clock } from 'lucide-react';
import { ui, type TaskAwaitingSummary, type UserRef } from '@nodus/contracts';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@nodus/ui/components/hover-card';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../../auth-store.js';
import { PersonAvatar } from '../person-avatar.js';

/**
 * Определяет, отличается ли текущий состав ожидающих решения от обычной работы
 * исполнителей задачи (#2018, Р8):
 * - любой активный раунд сбора (`all | count | sequential` или явная подпись `label`) → `true`;
 * - `single`: `true`, если ожидают не ответственного;
 * - `any` без раунда сбора: `false`, если все ожидающие входят в `{assignee, ...coexecutors}`
 *   и среди них есть сам ответственный (обычная кнопка «Взять в работу» для исполнителей);
 *   иначе `true` (ожидают руководителя, постановщика или группу согласующих).
 */
export function isTaskAwaitingOverride(
  awaiting: TaskAwaitingSummary | null | undefined,
  assigneeId: string | null | undefined,
  coexecutorIds: readonly string[] = [],
): awaiting is TaskAwaitingSummary {
  if (!awaiting || awaiting.members.length === 0) return false;
  if (
    awaiting.mode === 'all' ||
    awaiting.mode === 'count' ||
    awaiting.mode === 'sequential' ||
    Boolean(awaiting.label)
  ) {
    return true;
  }
  if (awaiting.mode === 'single') {
    return awaiting.members[0]?.user.id !== assigneeId;
  }
  const executors = new Set<string>(coexecutorIds);
  if (assigneeId) executors.add(assigneeId);
  const includesAssignee = Boolean(
    assigneeId && awaiting.members.some((member) => member.user.id === assigneeId),
  );
  const allAreExecutors = awaiting.members.every((member) => executors.has(member.user.id));
  return !(includesAssignee && allAreExecutors);
}

/** Текстовая подпись правила шага согласования/кворума для шапки `HoverCard` и бейджа. */
export function formatAwaitingRule(awaiting: TaskAwaitingSummary): string {
  switch (awaiting.mode) {
    case 'single':
      return ui.tasks.awaitingLabel;
    case 'any':
      return ui.tasks.awaitingModeAny;
    case 'all':
      return ui.tasks.awaitingModeAll
        .replaceAll('{pressed}', String(awaiting.pressed))
        .replaceAll('{total}', String(awaiting.total));
    case 'count':
      return ui.tasks.awaitingModeCount
        .replaceAll('{required}', String(awaiting.required))
        .replaceAll('{total}', String(awaiting.total))
        .replaceAll('{pressed}', String(awaiting.pressed));
    case 'sequential':
      return ui.tasks.awaitingModeSequential
        .replaceAll('{pressed}', String(awaiting.pressed))
        .replaceAll('{total}', String(awaiting.total));
  }
}

/**
 * Выбирает главного видимого участника для компактного слота (1 аватар + `+N`):
 * если текущий пользователь (`viewerId`) ждёт сейчас (`waiting`) — поднимаем его первым,
 * иначе первого `waiting`, иначе первого в списке.
 */
export function pickAwaitingPrimaryMember(
  awaiting: TaskAwaitingSummary,
  viewerId: string | null | undefined,
) {
  if (viewerId) {
    const meWaiting = awaiting.members.find(
      (member) => member.state === 'waiting' && member.user.id === viewerId,
    );
    if (meWaiting) return meWaiting;
  }
  return awaiting.members.find((member) => member.state === 'waiting') ?? awaiting.members[0]!;
}

/** Микро-индикатор статуса участника согласования: `✓` нажал, `●` ждёт сейчас, `○` в очереди. */
function AwaitingStateDot({ state }: { state: TaskAwaitingSummary['members'][number]['state'] }) {
  if (state === 'pressed') {
    return (
      <span
        title={ui.tasks.awaitingStatePressed}
        aria-label={ui.tasks.awaitingStatePressed}
        className="ml-auto inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-success-soft text-success"
      >
        <Check className="size-2.5" strokeWidth={2.5} aria-hidden="true" />
      </span>
    );
  }
  if (state === 'waiting') {
    return (
      <span
        title={ui.tasks.awaitingStateWaiting}
        aria-label={ui.tasks.awaitingStateWaiting}
        className="ml-auto inline-flex size-4 shrink-0 items-center justify-center"
      >
        <span className="size-2 rounded-full bg-warning" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span
      title={ui.tasks.awaitingStateQueued}
      aria-label={ui.tasks.awaitingStateQueued}
      className="ml-auto inline-flex size-4 shrink-0 items-center justify-center"
    >
      <span className="size-2 rounded-full border border-muted-foreground/60" aria-hidden="true" />
    </span>
  );
}

/**
 * Структурированный `HoverCard` ожидающих решения (#2018, В7):
 * шапка с правилом шага («Достаточно одного» / «Нужны все · X из Y» / «По очереди»),
 * список сотрудников с микро-статусами `✓/●/○` и тихая строка «Ответственный: ФИО»
 * внизу, когда ответственный отличается от постановщика и не входит в ожидающих.
 */
export function TaskAwaitingHover({
  awaiting,
  assignee,
  creator,
  viewerId,
  children,
}: {
  awaiting: TaskAwaitingSummary;
  assignee?: UserRef | null;
  creator?: UserRef | null;
  viewerId?: string | null;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const title = awaiting.label || ui.tasks.awaitingLabel;
  const rule = formatAwaitingRule(awaiting);
  const showRuleLine = awaiting.mode !== 'single' || Boolean(awaiting.label);
  const showAssigneeFooter =
    Boolean(assignee) &&
    assignee!.id !== creator?.id &&
    !awaiting.members.some((member) => member.user.id === assignee!.id);

  return (
    <HoverCard open={open} onOpenChange={setOpen} openDelay={380} closeDelay={60}>
      <HoverCardTrigger asChild onPointerDown={() => setOpen(false)}>
        {children}
      </HoverCardTrigger>
      <HoverCardContent
        side="top"
        align="center"
        className="w-64 p-2.5"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="mb-1.5 border-b border-border/60 pb-1.5">
          <div className="flex items-center justify-between gap-2 text-label-sm font-medium text-foreground">
            <span className="truncate">{title}</span>
            {awaiting.total > 1 ? (
              <span className="inline-flex shrink-0 items-center font-mono text-label-xs text-muted-foreground tabular-nums">
                <span className="optical-center">{awaiting.total}</span>
              </span>
            ) : null}
          </div>
          {showRuleLine ? <div className="mt-0.5 text-label-xs text-warning">{rule}</div> : null}
        </div>

        <div className="flex max-h-52 flex-col gap-1.5 overflow-y-auto pr-0.5">
          {awaiting.members.map((member) => {
            const isMe = Boolean(viewerId && member.user.id === viewerId);
            return (
              <div key={member.user.id} className="flex min-w-0 items-center gap-2">
                <PersonAvatar
                  name={member.user.displayName}
                  avatarUrl={member.user.avatarUrl}
                  decorative
                  title=""
                  className={cn('size-6 shrink-0', member.state === 'queued' && 'opacity-65')}
                />
                <span
                  className={cn(
                    'min-w-0 truncate text-label-sm font-medium',
                    member.state === 'queued' ? 'text-muted-foreground' : 'text-foreground',
                  )}
                >
                  {member.user.displayName}
                  {isMe ? (
                    <span className="ml-1 text-label-xs font-normal text-muted-foreground">
                      {ui.tasks.youSuffix}
                    </span>
                  ) : null}
                </span>
                <AwaitingStateDot state={member.state} />
              </div>
            );
          })}
        </div>

        {showAssigneeFooter && assignee ? (
          <div className="mt-2 border-t border-border/60 pt-1.5 text-label-xs text-muted-foreground">
            <span>{ui.tasks.assigneeFooterPrefix}: </span>
            <span className="text-foreground/85">{assignee.displayName}</span>
          </div>
        ) : null}
      </HoverCardContent>
    </HoverCard>
  );
}

/**
 * Компактный inline-вид «Ожидает решения» для слайдера карточки и ячеек таблиц задач (#2018):
 * показывает главного ожидающего (с янтарным ободком), `+N` для остальных и короткую
 * подпись правила кворума; при наведении открывает полный `TaskAwaitingHover`.
 */
export function TaskAwaitingInlineCell({
  awaiting,
  assignee,
  creator,
  viewerId,
  showRuleBadge = false,
}: {
  awaiting: TaskAwaitingSummary | null | undefined;
  assignee?: UserRef | null;
  creator?: UserRef | null;
  viewerId?: string | null;
  showRuleBadge?: boolean;
}) {
  if (!awaiting || awaiting.members.length === 0) {
    return <span className="font-mono text-label-sm text-muted-foreground tabular-nums">—</span>;
  }
  const primary = pickAwaitingPrimaryMember(awaiting, viewerId);
  const restCount = Math.max(0, awaiting.total - 1);

  return (
    <TaskAwaitingHover
      awaiting={awaiting}
      assignee={assignee}
      creator={creator}
      viewerId={viewerId}
    >
      <span
        data-task-awaiting-cell=""
        className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5"
      >
        <PersonAvatar
          name={primary.user.displayName}
          avatarUrl={primary.user.avatarUrl}
          decorative
          title=""
          className="size-6 shrink-0 ring-1 ring-warning/60"
        />
        <span className="min-w-0 truncate text-sm text-foreground">{primary.user.displayName}</span>
        {restCount > 0 ? (
          <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-warning/35 bg-warning-soft px-1.5 font-mono text-label-xs font-medium text-warning tabular-nums">
            <span className="optical-center">+{restCount}</span>
          </span>
        ) : null}
        {showRuleBadge && awaiting.mode !== 'single' ? (
          <span className="hidden shrink-0 rounded border border-warning/30 bg-warning-soft px-1.5 py-0.5 text-label-xs text-warning sm:inline-flex">
            <span className="optical-center">{formatAwaitingRule(awaiting)}</span>
          </span>
        ) : null}
      </span>
    </TaskAwaitingHover>
  );
}

/** Обёртка для ячеек таблиц задач и слайдера: подставляет `viewerId` из `useAuthStore` (#2018). */
export function TaskAwaitingTableCell({
  awaiting,
  assignee,
  creator,
  showRuleBadge = false,
}: {
  awaiting: TaskAwaitingSummary | null | undefined;
  assignee?: UserRef | null;
  creator?: UserRef | null;
  showRuleBadge?: boolean;
}) {
  const viewerId = useAuthStore((s) => s.user?.id);
  return (
    <TaskAwaitingInlineCell
      awaiting={awaiting}
      assignee={assignee}
      creator={creator}
      viewerId={viewerId}
      showRuleBadge={showRuleBadge}
    />
  );
}

/** Возвращает дескриптор read-only строки «Ожидает решения» для слайдера карточки (или `[]`, #2018). */
export function taskAwaitingFieldDefs(task: {
  awaiting?: TaskAwaitingSummary | null;
  assignee?: UserRef | null;
  creator?: UserRef | null;
  participants: readonly UserRef[];
}) {
  if (
    !isTaskAwaitingOverride(
      task.awaiting,
      task.assignee?.id,
      task.participants.map((p) => p.id),
    )
  ) {
    return [];
  }
  return [
    {
      key: 'awaiting',
      icon: <Clock className="size-3.5 text-warning" />,
      label: ui.tasks.awaitingLabel,
      render: () => (
        <TaskAwaitingTableCell
          awaiting={task.awaiting}
          assignee={task.assignee}
          creator={task.creator}
          showRuleBadge
        />
      ),
    },
  ];
}
