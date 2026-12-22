import { ChevronDown } from 'lucide-react';
import { cn } from '@nodus/ui/lib/utils';

import { useUsersList } from '../api/users-list.js';
import { PeoplePicker } from './people-picker.js';
import { PersonAvatar } from './person-avatar.js';
import { UserDeactivatedBadge } from './user-deactivated-badge.js';

/**
 * Поле «сотрудники» настроек маршрута (#1076, #1686): выбор КЛИКОМ ПО ПОЛЮ
 * (канон форм). Имена уже выбранных резолвятся по полному справочнику, чтобы
 * уволенные не превращались в `'…'`, а поповер `PeoplePicker` показывает только активных.
 */
export function PeopleField({
  selectedIds,
  placeholder,
  ariaLabel,
  disabled,
  onToggle,
}: {
  selectedIds: readonly string[];
  placeholder: string;
  ariaLabel: string;
  disabled: boolean;
  onToggle: (userId: string) => void;
}) {
  const users = useUsersList().data?.items ?? [];
  const people = selectedIds.map((id) => {
    const user = users.find((item) => item.id === id);
    return {
      id,
      name: user?.displayName ?? '…',
      status: user?.status,
    };
  });
  const trigger = (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      className={cn(
        'flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg border border-input bg-transparent pr-2 pl-2.5 text-left text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30 dark:hover:bg-input/50',
      )}
    >
      {people.length === 0 ? (
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{placeholder}</span>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {people.map((person) => (
            <span key={person.id} className="flex min-w-0 shrink-0 items-center gap-1">
              <PersonAvatar name={person.name} className="size-5" />
              <span className="max-w-40 truncate">{person.name}</span>
              <UserDeactivatedBadge status={person.status} />
            </span>
          ))}
        </span>
      )}
      <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
  if (disabled) return trigger;
  return (
    <PeoplePicker multiple selectedIds={selectedIds} ariaLabel={ariaLabel} onToggle={onToggle}>
      {trigger}
    </PeoplePicker>
  );
}
