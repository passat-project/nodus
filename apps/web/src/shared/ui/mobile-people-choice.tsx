import { Check } from 'lucide-react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { PersonAvatar } from './person-avatar.js';

export function MobilePeopleChoice({
  people,
  selectedIds,
  query,
  onQuery,
  onPick,
}: {
  people: readonly UserListItem[];
  selectedIds: readonly string[];
  query: string;
  onQuery: (value: string) => void;
  onPick: (person: UserListItem) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-4 pb-2">
        <input
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          aria-label={ui.chat.participantSearch}
          placeholder={ui.mobile.sheet.personSearch}
          className="h-12 w-full rounded-xl border border-input bg-transparent px-3 text-foreground"
        />
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-3">
        {people.map((person) => {
          const checked = selectedIds.includes(person.id);
          return (
            <button
              key={person.id}
              type="button"
              aria-pressed={checked}
              onClick={() => onPick(person)}
              className="flex min-h-14 w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left active:bg-accent"
            >
              <PersonAvatar
                name={person.displayName}
                avatarUrl={person.avatarUrl}
                decorative
                className="size-9 shrink-0"
              />
              <span className="min-w-0 flex-1">
                <span className="block break-words text-sm font-medium">{person.displayName}</span>
                {person.positionName && (
                  <span className="block break-words text-xs text-muted-foreground">
                    {person.positionName}
                  </span>
                )}
              </span>
              {checked && <Check className="size-5 shrink-0 text-primary" aria-hidden />}
            </button>
          );
        })}
        {!people.length && (
          <p className="px-3 py-6 text-sm text-muted-foreground">{ui.filters.notFound}</p>
        )}
      </div>
    </div>
  );
}
