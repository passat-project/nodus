import { Check } from 'lucide-react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { AbsenceStatusOr } from '../absences/absence-badge.js';
import { PersonAvatar } from './person-avatar.js';

/**
 * Полноширинный мобильный список выбора сотрудников (#1283):
 * - занимает всю высоту шторки (`min-h-0 flex-1`), чтобы футер не прыгал при поиске;
 * - не мигает ложным «Ничего не найдено» во время загрузки (`loading`);
 * - показывает статус отсутствия вместо должности (`AbsenceStatusOr`), как на десктопе.
 */
export function MobilePeopleChoice({
  people,
  selectedIds,
  query,
  loading = false,
  onQuery,
  onPick,
}: {
  people: readonly UserListItem[];
  selectedIds: readonly string[];
  query: string;
  /** Идёт первичная загрузка списка (не показываем пустое состояние до ответа). */
  loading?: boolean;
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
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3">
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
                <span className="block text-sm font-medium break-words">{person.displayName}</span>
                <AbsenceStatusOr userId={person.id} className="text-xs">
                  {person.positionName ? (
                    <span className="block text-xs break-words text-muted-foreground">
                      {person.positionName}
                    </span>
                  ) : null}
                </AbsenceStatusOr>
              </span>
              {checked && <Check className="size-5 shrink-0 text-primary" aria-hidden />}
            </button>
          );
        })}
        {!loading && people.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            {ui.filters.notFound}
          </p>
        ) : null}
      </div>
    </div>
  );
}
