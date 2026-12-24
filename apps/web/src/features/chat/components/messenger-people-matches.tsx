import { Fragment } from 'react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { AbsenceBadge } from '../../../shared/absences/absence-badge.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { UserPresenceDot } from '../../../shared/socket/presence-dot.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';

/**
 * Список найденных или всех активных сотрудников для быстрого открытия лички (#1283, #1589):
 * единая компактная геометрия с результатами поиска бесед (`size-9`, левый край `14 px`,
 * сепараторы `mx-3.5`), должность и подразделение на отдельных строках без обрезания друг друга.
 */
/**
 * Одна строка сотрудника (геометрия результатов поиска: `size-9`, левый край
 * `14 px`, должность и подразделение отдельными строками) — общая для секций
 * «Все сотрудники»/«Сотрудники» и «Недавний поиск» (#1283, #1589, #1827).
 */
export function MessengerPersonRow({
  person,
  onPick,
}: {
  person: UserListItem;
  onPick: (userId: string) => void;
}) {
  const hasPosition = Boolean(person.positionName);
  const hasDepartment = Boolean(person.departmentName);
  return (
    <button
      type="button"
      data-row
      onClick={() => onPick(person.id)}
      className={cn(
        'mx-1 flex w-[calc(100%-0.5rem)] items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors',
        'hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none',
      )}
    >
      <span className="relative mt-0.5 inline-flex shrink-0">
        <PersonAvatar name={person.displayName} avatarUrl={person.avatarUrl} className="size-9" />
        <UserPresenceDot userId={person.id} size="sm" ring="card" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm leading-snug font-medium text-foreground">
            {withoutPatronymic(person.displayName)}
          </span>
          <AbsenceBadge userId={person.id} />
        </span>
        {hasPosition ? (
          <span className="block truncate text-xs leading-snug text-muted-foreground">
            {person.positionName}
          </span>
        ) : null}
        {hasDepartment ? (
          <span className="block truncate text-[11px] leading-snug text-muted-foreground/75">
            {person.departmentName}
          </span>
        ) : null}
        {!hasPosition && !hasDepartment ? (
          <span className="block truncate text-xs leading-snug text-muted-foreground">
            {ui.chat.searchPeopleHint}
          </span>
        ) : null}
      </span>
    </button>
  );
}

export function MessengerPeopleMatches({
  people,
  onPick,
  heading = ui.chat.searchPeopleSection,
  className,
}: {
  people: UserListItem[];
  onPick: (userId: string) => void;
  heading?: string;
  className?: string;
}) {
  if (people.length === 0) return null;

  return (
    <div className={className}>
      <p className="px-3.5 pt-2.5 pb-1 text-label-sm font-medium text-muted-foreground">
        {heading}
      </p>
      {people.map((person, index) => (
        <Fragment key={person.id}>
          {index > 0 ? (
            <div aria-hidden data-sep className="mx-3.5 border-t border-border/60" />
          ) : null}
          <MessengerPersonRow person={person} onPick={onPick} />
        </Fragment>
      ))}
    </div>
  );
}
