import { Check } from 'lucide-react';
import { filterSmartSearch, type Role, type UserListItem } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { AbsenceBadge } from '../../absences/absence-badge.js';
import { PersonAvatar } from '../person-avatar.js';
import { UserDeactivatedBadge } from '../user-deactivated-badge.js';
import type { RecentSubjectEntry } from './subject-recent.js';

/** Умный поиск сотрудников по ФИО, должности или подразделению (многословность, ё↔е, раскладка, #1964). */
export function filterSubjectUsers(
  list: readonly UserListItem[],
  query: string,
): readonly UserListItem[] {
  if (!query) return list;
  return filterSmartSearch(list, query, (u) =>
    [u.displayName, u.positionName, u.departmentName].filter(Boolean).join(' '),
  );
}

/** Умный поиск активных подразделений по названию (#1964). */
export function filterSubjectDepts<T extends { name: string; isActive?: boolean }>(
  list: readonly T[],
  query: string,
): readonly T[] {
  if (!query) return [];
  return filterSmartSearch(
    list.filter((d) => d.isActive !== false),
    query,
    (d) => d.name,
  );
}

/** Умный поиск ролей по названию (#1964). */
export function filterSubjectRoles(list: readonly Role[], query: string): readonly Role[] {
  if (!query) return list;
  return filterSmartSearch(list, query, (r) => r.name);
}

/** Отсекает уволенных сотрудников из локального списка «Недавние» (#1873). */
export function filterActiveRecentSubjects(
  recent: readonly RecentSubjectEntry[],
  usersById: ReadonlyMap<string, UserListItem>,
  hasLoadedUsers: boolean,
): RecentSubjectEntry[] {
  return recent.filter((entry) => {
    if (entry.token.kind !== 'user' || !hasLoadedUsers) return true;
    return usersById.get(entry.token.id)?.status === 'active';
  });
}

/** Строка сотрудника в `SubjectPicker` с аватаром, должностью и бейджем отсутствия/увольнения. */
export function SubjectPersonRow({
  user,
  selected,
  onClick,
}: {
  user: UserListItem;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent/60',
        selected && 'bg-accent font-medium',
      )}
    >
      <PersonAvatar
        name={user.displayName}
        avatarUrl={user.avatarUrl}
        className="size-6 shrink-0"
      />
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            'flex items-center gap-1.5',
            user.status === 'deactivated' ? 'text-muted-foreground' : 'text-foreground',
          )}
        >
          <span>{user.displayName}</span>
          {user.status === 'deactivated' ? (
            <UserDeactivatedBadge status={user.status} />
          ) : (
            <AbsenceBadge userId={user.id} />
          )}
        </div>
        {user.positionName ? (
          <div className="text-[11px] text-muted-foreground">{user.positionName}</div>
        ) : null}
      </div>
      {selected ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
    </button>
  );
}
