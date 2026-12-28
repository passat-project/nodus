import type { ReactNode } from 'react';
import { ChevronRight, Eye, Repeat2 } from 'lucide-react';
import { ui, type UserRef } from '@nodus/contracts';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@nodus/ui/components/hover-card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../person-avatar.js';

/** Задержка намеренности перед показом тултипа (мс): исключает вспышки при ведении мыши по доске. */
export const BOARD_TOOLTIP_DELAY_MS = 350;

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

/** Оптически отцентрированный микро-счётчик `+N` для тихой подложки соисполнителей и капсулы наблюдателей. */
function CenteredPlusCount({ count }: { count: number }) {
  return (
    <span className="inline-flex h-[18px] items-center justify-center px-0.5 font-mono text-[11px] font-semibold text-muted-foreground tabular-nums select-none">
      <span className="optical-center">+{count}</span>
    </span>
  );
}

/** Нелипнущий тултип карточки канбана (`pointer-events-none`, мгновенно гаснет при уходе курсора). */
export function BoardNonStickyTooltip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip delayDuration={BOARD_TOOLTIP_DELAY_MS} disableHoverableContent>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} className="pointer-events-none">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/** Одиночная круглая аватарка роли строго единого калибра (20px открыто, 18px внутри пилюли 22px). */
function BoardRoleAvatar({
  person,
  roleLabel,
  sizePx = 20,
  isViewer = false,
}: {
  person: UserRef;
  roleLabel: string;
  sizePx?: 18 | 20;
  isViewer?: boolean;
}) {
  const suffix = isViewer ? ` ${ui.tasks.youSuffix}` : '';
  const hint = `${roleLabel}: ${person.displayName}${suffix}`;
  const sizeClass = sizePx === 18 ? 'size-[18px]' : 'size-[20px]';
  const fallbackClass =
    sizePx === 18
      ? 'text-[8px] leading-none tracking-tight'
      : 'text-[9px] leading-none tracking-tight';

  return (
    <BoardNonStickyTooltip label={hint}>
      <span className="relative inline-flex shrink-0 rounded-full">
        <PersonAvatar
          name={person.displayName}
          avatarUrl={person.avatarUrl}
          decorative
          title=""
          className={cn(sizeClass, 'ring-1 ring-border')}
          fallbackClass={fallbackClass}
        />
      </span>
    </BoardNonStickyTooltip>
  );
}

/** Всплывающий список всех участников роли по наведению на `+N` или капсулу наблюдателей. */
function ParticipantsListHover({
  title,
  people,
  viewerId,
  children,
}: {
  title: string;
  people: readonly UserRef[];
  viewerId: string | null | undefined;
  children: ReactNode;
}) {
  return (
    <HoverCard openDelay={380} closeDelay={60}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent
        side="top"
        align="center"
        className="w-60 p-2.5"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="mb-1.5 flex items-center justify-between border-b border-border/60 pb-1 text-label-sm font-medium text-foreground">
          <span>{title}</span>
          <span className="inline-flex items-center font-mono text-label-xs text-muted-foreground tabular-nums">
            <span className="optical-center">{people.length}</span>
          </span>
        </div>
        <div className="flex max-h-52 flex-col gap-1.5 overflow-y-auto pr-0.5">
          {people.map((person) => {
            const isMe = Boolean(viewerId && person.id === viewerId);
            return (
              <div key={person.id} className="flex min-w-0 items-center gap-2">
                <PersonAvatar
                  name={person.displayName}
                  avatarUrl={person.avatarUrl}
                  decorative
                  title=""
                  className="size-6 shrink-0"
                />
                <span className="truncate text-label-sm font-medium text-foreground">
                  {person.displayName}
                  {isMe ? (
                    <span className="ml-1 text-label-xs font-normal text-muted-foreground">
                      {ui.tasks.youSuffix}
                    </span>
                  ) : null}
                </span>
              </div>
            );
          })}
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}

/**
 * Единый блок ролей карточки канбана:
 * - `Постановщик › Ответственный` (`20px`, схлопывается в `↺` при постановке самому себе);
 * - `Соисполнители` на мягкой «тихой подложке» без второго бордера (`rounded-full bg-muted dark:bg-foreground/10`);
 * - `Наблюдатели` в контурной рамочке с глазиком (`rounded-full border border-border bg-muted/45`).
 */
export function BoardCardPeopleCluster({
  creator,
  assignee,
  coexecutors,
  observers,
  showCreator,
  showAssignee,
  showCoexecutors,
  showObservers,
  viewerId,
}: {
  creator: UserRef | null | undefined;
  assignee: UserRef | null | undefined;
  coexecutors: readonly UserRef[];
  observers: readonly UserRef[];
  showCreator: boolean;
  showAssignee: boolean;
  showCoexecutors: boolean;
  showObservers: boolean;
  viewerId: string | null | undefined;
}) {
  const hasCreator = showCreator && Boolean(creator);
  const hasAssignee = showAssignee && Boolean(assignee);
  const isSelf =
    hasCreator && hasAssignee && Boolean(creator && assignee && creator.id === assignee.id);

  const sortedCoexec = showCoexecutors ? prioritizeViewerFirst(coexecutors, viewerId) : [];
  const sortedObs = showObservers ? prioritizeViewerFirst(observers, viewerId) : [];
  const coexecHidden = Math.max(0, sortedCoexec.length - 1);
  const obsHidden = Math.max(0, sortedObs.length - 1);

  if (!hasCreator && !hasAssignee && sortedCoexec.length === 0 && sortedObs.length === 0) {
    return null;
  }

  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {hasCreator || hasAssignee ? (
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
            {hasCreator && hasAssignee ? (
              <ChevronRight
                className="-mx-0.5 size-3 shrink-0 text-muted-foreground/80"
                strokeWidth={2.2}
              />
            ) : null}
            {hasAssignee && assignee ? (
              <BoardRoleAvatar
                person={assignee}
                roleLabel={ui.tasks.assignee}
                sizePx={20}
                isViewer={viewerId === assignee.id}
              />
            ) : null}
          </span>
        )
      ) : null}

      {sortedCoexec.length > 0 ? (
        <span
          data-card-coexecutors=""
          className={cn(
            'inline-flex h-[22px] shrink-0 items-center gap-0.5 rounded-full bg-muted pl-[2px] dark:bg-foreground/10',
            coexecHidden > 0 ? 'pr-1.5' : 'pr-[2px]',
          )}
        >
          <BoardRoleAvatar
            person={sortedCoexec[0]!}
            roleLabel={ui.tasks.roleCoexecutorSingle}
            sizePx={18}
            isViewer={viewerId === sortedCoexec[0]!.id}
          />
          {coexecHidden > 0 ? (
            <ParticipantsListHover
              title={ui.tasks.coexecutorsListTitle}
              people={sortedCoexec}
              viewerId={viewerId}
            >
              <span className="inline-flex cursor-pointer items-center rounded px-0.5 hover:bg-accent/70">
                <CenteredPlusCount count={coexecHidden} />
              </span>
            </ParticipantsListHover>
          ) : null}
        </span>
      ) : null}

      {sortedObs.length > 0 ? (
        <ParticipantsListHover
          title={ui.tasks.observersListTitle}
          people={sortedObs}
          viewerId={viewerId}
        >
          <span
            data-card-observers=""
            className="inline-flex h-[22px] shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border bg-muted/45 pr-1.5 pl-1.5 transition-colors hover:border-input"
          >
            <Eye className="size-3 shrink-0 text-muted-foreground" strokeWidth={2} />
            <PersonAvatar
              name={sortedObs[0]!.displayName}
              avatarUrl={sortedObs[0]!.avatarUrl}
              decorative
              title=""
              className="size-[18px] shrink-0 ring-[1.5px] ring-surface-raised"
              fallbackClass="text-[8px] leading-none tracking-tight"
            />
            {obsHidden > 0 ? <CenteredPlusCount count={obsHidden} /> : null}
          </span>
        </ParticipantsListHover>
      ) : null}
    </span>
  );
}
