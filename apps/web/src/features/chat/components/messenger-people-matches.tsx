import { ui, type UserListItem } from '@nodus/contracts';

import { withoutPatronymic } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';

/**
 * Секция совпадений сотрудников при поиске в левой колонке мессенджера.
 * Вынесена из `messenger-body.tsx` для соблюдения I5 (≤ 300 строк).
 */
export function MessengerPeopleMatches({
  people,
  onPick,
}: {
  people: readonly UserListItem[];
  onPick: (userId: string) => void;
}) {
  if (people.length === 0) return null;
  return (
    <div className="flex flex-col pb-1">
      <div className="px-4 pt-3 pb-1 text-label-sm text-muted-foreground">
        {ui.chat.searchPeopleSection}
      </div>
      {people.map((person) => (
        <button
          key={person.id}
          type="button"
          onClick={() => onPick(person.id)}
          className="mx-1 flex w-[calc(100%-0.625rem)] items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-accent/40"
        >
          <PersonAvatar
            name={person.displayName}
            avatarUrl={person.avatarUrl}
            decorative
            className="size-9"
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">
              {withoutPatronymic(person.displayName)}
            </span>
            <span className="block truncate text-label-sm text-muted-foreground">
              {ui.chat.searchPeopleHint}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}
