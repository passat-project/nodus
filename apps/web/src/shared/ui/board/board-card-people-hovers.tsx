import type { ReactNode } from 'react';
import { ui, type UserRef } from '@nodus/contracts';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@nodus/ui/components/hover-card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../person-avatar.js';

/** Задержка намеренности перед показом тултипа (мс): исключает вспышки при ведении мыши по доске. */
export const BOARD_TOOLTIP_DELAY_MS = 350;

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
export function BoardRoleAvatar({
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

/** Всплывающий список всех участников роли по наведению на капсулу наблюдателей. */
export function ParticipantsListHover({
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

/** Объединённый `HoverCard` ответственного и соисполнителей (#2018, В7). */
export function AssigneesGroupHover({
  assignee,
  coexecutors,
  viewerId,
  children,
}: {
  assignee: UserRef | null | undefined;
  coexecutors: readonly UserRef[];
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
        {assignee ? (
          <div className="mb-2 border-b border-border/60 pb-2">
            <div className="mb-1 text-label-xs font-medium text-muted-foreground">
              {ui.tasks.assignee}
            </div>
            <div className="flex min-w-0 items-center gap-2">
              <PersonAvatar
                name={assignee.displayName}
                avatarUrl={assignee.avatarUrl}
                decorative
                title=""
                className="size-6 shrink-0"
              />
              <span className="truncate text-label-sm font-medium text-foreground">
                {assignee.displayName}
                {viewerId === assignee.id ? (
                  <span className="ml-1 text-label-xs font-normal text-muted-foreground">
                    {ui.tasks.youSuffix}
                  </span>
                ) : null}
              </span>
            </div>
          </div>
        ) : null}

        <div className="mb-1.5 flex items-center justify-between text-label-xs font-medium text-muted-foreground">
          <span>{ui.tasks.coexecutorsListTitle}</span>
          <span className="inline-flex items-center font-mono tabular-nums">
            <span className="optical-center">{coexecutors.length}</span>
          </span>
        </div>
        <div className="flex max-h-44 flex-col gap-1.5 overflow-y-auto pr-0.5">
          {coexecutors.map((person) => {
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
