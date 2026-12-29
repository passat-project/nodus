import { ChevronRight, Eye, Repeat2 } from 'lucide-react';
import { ui, type TaskAwaitingSummary, type UserRef } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../person-avatar.js';
import {
  AssigneesGroupHover,
  BOARD_TOOLTIP_DELAY_MS,
  BoardNonStickyTooltip,
  BoardRoleAvatar,
  ParticipantsListHover,
} from './board-card-people-hovers.js';
import {
  isTaskAwaitingOverride,
  pickAwaitingPrimaryMember,
  TaskAwaitingHover,
} from './task-awaiting-hover.js';

export { BOARD_TOOLTIP_DELAY_MS, BoardNonStickyTooltip };

/**
 * Поднимает текущего пользователя (`viewerId`) на первое место в его роли (наблюдатели/соисполнители),
 * чтобы сотрудник с первого взгляда видел свою аватарку в карточке без рамок и искажения калибра.
 */
export function prioritizeViewerFirst<T extends { id: string }>(
  list: readonly T[],
  viewerId: string | null | undefined,
): T[] {
  if (!viewerId) return [...list];
  const idx = list.findIndex((p) => p.id === viewerId);
  if (idx <= 0) return [...list];
  const me = list[idx]!;
  return [me, ...list.slice(0, idx), ...list.slice(idx + 1)];
}

/** Оптически отцентрированный микро-счётчик `+N` для пилюли исполнителей/ожидающих/наблюдателей. */
function CenteredPlusCount({
  count,
  tone = 'muted',
}: {
  count: number;
  tone?: 'muted' | 'warning';
}) {
  return (
    <span
      className={cn(
        'inline-flex h-[18px] items-center justify-center px-0.5 font-mono text-[11px] font-semibold tabular-nums select-none',
        tone === 'warning' ? 'text-warning' : 'text-muted-foreground',
      )}
    >
      <span className="optical-center">+{count}</span>
    </span>
  );
}

/**
 * Единый блок ролей карточки канбана (#2018, В7, Р8 — максимум 2 блока):
 * 1. `От кого › У кого`:
 *    - на шаге согласования/группы (`isTaskAwaitingOverride`): `Постановщик › [Ожидающие с янтарным ободком]`;
 *    - в обычной работе без соисполнителей: `Постановщик › Ответственный` (схлопывается в `↺` сам себе);
 *    - с соисполнителями: `Постановщик › ([Ответственный] +N)` или `([Ответственный][Вы -ml-1.5] +K)`.
 * 2. `Наблюдатели` в контурной рамочке с глазиком (`rounded-full border border-border bg-muted/45`).
 */
export function BoardCardPeopleCluster({
  creator,
  assignee,
  coexecutors,
  observers,
  awaiting,
  showCreator,
  showAssignee,
  showCoexecutors,
  showObservers,
  viewerId,
  splitObservers = false,
}: {
  creator: UserRef | null | undefined;
  assignee: UserRef | null | undefined;
  coexecutors: readonly UserRef[];
  observers: readonly UserRef[];
  awaiting?: TaskAwaitingSummary | null;
  showCreator: boolean;
  showAssignee: boolean;
  showCoexecutors: boolean;
  showObservers: boolean;
  viewerId: string | null | undefined;
  /** Разводить наблюдателей к правому краю строки (сбалансированная ширина карточки). */
  splitObservers?: boolean;
}) {
  const hasCreator = showCreator && Boolean(creator);
  const awaitingOverride =
    showAssignee &&
    isTaskAwaitingOverride(
      awaiting,
      assignee?.id,
      coexecutors.map((person) => person.id),
    );
  const hasAssignee = showAssignee && Boolean(assignee);
  const sortedCoexec = showCoexecutors ? prioritizeViewerFirst(coexecutors, viewerId) : [];
  const sortedObs = showObservers ? prioritizeViewerFirst(observers, viewerId) : [];
  const obsHidden = Math.max(0, sortedObs.length - 1);

  const hasRightSlot = awaitingOverride || hasAssignee || sortedCoexec.length > 0;
  const isSelf =
    !awaitingOverride &&
    hasCreator &&
    hasAssignee &&
    sortedCoexec.length === 0 &&
    Boolean(creator && assignee && creator.id === assignee.id);

  if (!hasCreator && !hasRightSlot && sortedObs.length === 0) {
    return null;
  }

  const renderRightSlot = () => {
    if (awaitingOverride && awaiting) {
      const primary = pickAwaitingPrimaryMember(awaiting, viewerId);
      const hiddenCount = Math.max(0, awaiting.total - 1);
      if (hiddenCount === 0) {
        return (
          <TaskAwaitingHover
            awaiting={awaiting}
            assignee={assignee}
            creator={creator}
            viewerId={viewerId}
          >
            <span
              data-card-awaiting="true"
              className="relative inline-flex shrink-0 cursor-pointer rounded-full"
            >
              <PersonAvatar
                name={primary.user.displayName}
                avatarUrl={primary.user.avatarUrl}
                decorative
                title=""
                className="size-[20px] ring-[1.5px] ring-warning/70"
                fallbackClass="text-[9px] leading-none tracking-tight"
              />
            </span>
          </TaskAwaitingHover>
        );
      }
      return (
        <TaskAwaitingHover
          awaiting={awaiting}
          assignee={assignee}
          creator={creator}
          viewerId={viewerId}
        >
          <span
            data-card-awaiting="true"
            className="inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-full border border-warning/40 bg-warning-soft pr-1.5 pl-[2px] transition-colors hover:border-warning/70"
          >
            <PersonAvatar
              name={primary.user.displayName}
              avatarUrl={primary.user.avatarUrl}
              decorative
              title=""
              className="size-[20px] shrink-0 ring-1 ring-warning/50"
              fallbackClass="text-[9px] leading-none tracking-tight"
            />
            <CenteredPlusCount count={hiddenCount} tone="warning" />
          </span>
        </TaskAwaitingHover>
      );
    }

    if (sortedCoexec.length > 0) {
      const viewerCoexec =
        viewerId && assignee?.id !== viewerId
          ? (sortedCoexec.find((person) => person.id === viewerId) ?? null)
          : null;
      const plusCount =
        hasAssignee && assignee
          ? viewerCoexec
            ? Math.max(0, sortedCoexec.length - 1)
            : sortedCoexec.length
          : Math.max(0, sortedCoexec.length - 1);

      return (
        <AssigneesGroupHover
          assignee={hasAssignee ? assignee : null}
          coexecutors={sortedCoexec}
          viewerId={viewerId}
        >
          <span
            data-card-assignees-group="true"
            data-card-coexecutors=""
            className={cn(
              'inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-0.5 rounded-full bg-muted pl-[2px] dark:bg-foreground/10',
              plusCount > 0 ? 'pr-1.5' : 'pr-[2px]',
            )}
          >
            {hasAssignee && assignee ? (
              <span className="inline-flex items-center">
                <span className="relative z-0 inline-flex shrink-0">
                  <PersonAvatar
                    name={assignee.displayName}
                    avatarUrl={assignee.avatarUrl}
                    decorative
                    title=""
                    className="size-[20px] shrink-0 ring-1 ring-border"
                    fallbackClass="text-[9px] leading-none tracking-tight"
                  />
                </span>
                {viewerCoexec ? (
                  /* Своя аватарка «Вы» всегда на верхнем слое (`z-10`), чтобы сразу видеть своё участие */
                  <span
                    data-viewer-overlap="true"
                    className="relative z-10 -ml-1.5 inline-flex shrink-0"
                  >
                    <PersonAvatar
                      name={viewerCoexec.displayName}
                      avatarUrl={viewerCoexec.avatarUrl}
                      decorative
                      title=""
                      className="size-[20px] shrink-0 ring-[1.5px] ring-surface-raised"
                      fallbackClass="text-[9px] leading-none tracking-tight"
                    />
                  </span>
                ) : null}
              </span>
            ) : (
              <PersonAvatar
                name={sortedCoexec[0]!.displayName}
                avatarUrl={sortedCoexec[0]!.avatarUrl}
                decorative
                title=""
                className="size-[20px] shrink-0 ring-1 ring-border"
                fallbackClass="text-[9px] leading-none tracking-tight"
              />
            )}
            {plusCount > 0 ? <CenteredPlusCount count={plusCount} /> : null}
          </span>
        </AssigneesGroupHover>
      );
    }

    if (hasAssignee && assignee) {
      return (
        <BoardRoleAvatar
          person={assignee}
          roleLabel={ui.tasks.assignee}
          sizePx={20}
          isViewer={viewerId === assignee.id}
        />
      );
    }
    return null;
  };

  return (
    <span
      className={cn(
        'flex min-w-0 items-center gap-1.5',
        splitObservers && 'w-full justify-between',
      )}
    >
      {hasCreator || hasRightSlot ? (
        isSelf && assignee ? (
          <BoardNonStickyTooltip label={`${ui.tasks.selfAssignedTooltip}: ${assignee.displayName}`}>
            <span className="relative inline-flex h-[22px] shrink-0 items-center">
              <PersonAvatar
                name={assignee.displayName}
                avatarUrl={assignee.avatarUrl}
                decorative
                title=""
                className="size-[20px] ring-1 ring-border"
                fallbackClass="text-[9px] leading-none tracking-tight"
              />
              <span
                aria-hidden
                className="absolute -right-0.5 -bottom-0.5 flex size-[11px] items-center justify-center rounded-full bg-primary text-primary-foreground ring-1 ring-surface-raised"
              >
                <Repeat2 className="size-[7px]" strokeWidth={2.5} />
              </span>
            </span>
          </BoardNonStickyTooltip>
        ) : (
          <span className="inline-flex h-[22px] shrink-0 items-center gap-0.5">
            {hasCreator && creator ? (
              <BoardRoleAvatar
                person={creator}
                roleLabel={ui.tasks.creator}
                sizePx={20}
                isViewer={viewerId === creator.id}
              />
            ) : null}
            {hasCreator && hasRightSlot ? (
              <ChevronRight
                className="-mx-0.5 size-3 shrink-0 text-muted-foreground/80"
                strokeWidth={2.2}
              />
            ) : null}
            {renderRightSlot()}
          </span>
        )
      ) : null}

      {sortedObs.length > 0 ? (
        <ParticipantsListHover
          title={ui.tasks.observersListTitle}
          people={sortedObs}
          viewerId={viewerId}
        >
          <span
            data-card-observers=""
            className="inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border bg-muted/45 pr-1.5 pl-1.5 transition-colors hover:border-input"
          >
            <Eye className="size-3 shrink-0 text-muted-foreground" strokeWidth={2} />
            <PersonAvatar
              name={sortedObs[0]!.displayName}
              avatarUrl={sortedObs[0]!.avatarUrl}
              decorative
              title=""
              className="size-[20px] shrink-0 ring-1 ring-border"
              fallbackClass="text-[9px] leading-none tracking-tight"
            />
            {obsHidden > 0 ? <CenteredPlusCount count={obsHidden} /> : null}
          </span>
        </ParticipantsListHover>
      ) : null}
    </span>
  );
}
