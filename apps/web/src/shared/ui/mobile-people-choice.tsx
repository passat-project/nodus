import type * as React from 'react';
import { Check, Plus, Search, Users, X } from 'lucide-react';
import type { ProjectVisibility, UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { AbsenceStatusOr } from '../absences/absence-badge.js';
import { PersonAvatar } from './person-avatar.js';

/** Максимальное число аватарок в компактном стеке поля на мобильном. */
const MAX_VISIBLE_AVATARS = 5;

/** Извлекает короткое имя сотрудника для подписи под аватаркой в ленте выбранных (формат «Имя» из ФИО). */
function shortFirstName(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  // В Nodus displayName обычно «Фамилия Имя» или «Фамилия Имя Отчество» — берём имя (второе слово), иначе первое.
  return parts.length >= 2 ? parts[1]! : (parts[0] ?? displayName);
}

/**
 * Компактный стек аватарок для множественных полей сотрудников на телефоне (#1283):
 * вместо длинных текстовых чипов показывает перекрывающиеся круглые аватарки + счётчик `+N`;
 * тап по строке открывает вложенный слайдер с полными ФИО и чекбоксами.
 */
export function MobilePeopleAvatarStack({
  people,
  placeholder,
  ariaLabel,
  disabled,
  invalid,
  className,
  onClick,
  ...rest
}: Omit<React.ComponentProps<'button'>, 'children'> & {
  people: readonly Pick<UserListItem, 'id' | 'displayName' | 'avatarUrl'>[];
  placeholder: string;
  ariaLabel: string;
  invalid?: boolean;
}) {
  const visible = people.slice(0, MAX_VISIBLE_AVATARS);
  const overflow = Math.max(0, people.length - visible.length);

  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      onClick={onClick}
      {...rest}
      className={cn(
        'flex min-h-12 w-full min-w-0 items-center gap-3 rounded-xl border border-input bg-transparent px-3 py-2 text-left text-sm transition-colors active:bg-accent/60 disabled:pointer-events-none disabled:opacity-50',
        invalid && 'border-danger',
        className,
      )}
    >
      {people.length === 0 ? (
        <>
          <Users className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{placeholder}</span>
          <Plus className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
        </>
      ) : (
        <>
          <span className="flex min-w-0 flex-1 items-center">
            <span className="flex items-center -space-x-2">
              {visible.map((person) => (
                <PersonAvatar
                  key={person.id}
                  name={person.displayName}
                  avatarUrl={person.avatarUrl}
                  decorative
                  className="size-8 shrink-0 ring-2 ring-popover"
                />
              ))}
              {overflow > 0 ? (
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent font-mono text-xs font-medium text-foreground ring-2 ring-popover tabular-nums">
                  +{overflow}
                </span>
              ) : null}
            </span>
          </span>
          <Plus className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
        </>
      )}
    </button>
  );
}

/**
 * Полноширинный мобильный список выбора сотрудников (#1283):
 * - занимает всю высоту шторки (`min-h-0 flex-1`), чтобы футер не прыгал при поиске;
 * - в множественном режиме показывает сверху горизонтальную ленту выбранных аватарок с именем и `×`,
 *   а в строках — квадратные чекбоксы справа (по референсу Битрикс24);
 * - не мигает ложным «Ничего не найдено» во время загрузки (`loading`);
 * - показывает статус отсутствия вместо должности (`AbsenceStatusOr`), как на десктопе.
 */
export function MobilePeopleChoice({
  people,
  allPeople,
  selectedIds,
  query,
  multiple = true,
  loading = false,
  projectContext,
  onQuery,
  onPick,
}: {
  people: readonly UserListItem[];
  /** Полный справочник (чтобы выбранные аватарки в верхней ленте оставались видны при поиске). */
  allPeople?: readonly UserListItem[];
  selectedIds: readonly string[];
  query: string;
  /** Множественный выбор: показывает ленту аватарок с `×` сверху и чекбоксы справа. */
  multiple?: boolean;
  /** Идёт первичная загрузка списка (не показываем пустое состояние до ответа). */
  loading?: boolean;
  /** Контекст закрытого проекта (#1794): секции «Участники проекта» / «Другие сотрудники». */
  projectContext?: { visibility: ProjectVisibility; memberIds: ReadonlySet<string> } | null;
  onQuery: (value: string) => void;
  onPick: (person: UserListItem) => void;
}) {
  const source = allPeople ?? people;
  const byId = new Map(source.map((person) => [person.id, person]));
  const selectedPeople = multiple
    ? selectedIds
        .map((id) => byId.get(id))
        .filter((person): person is UserListItem => person !== undefined)
    : [];
  const splitByProject =
    projectContext?.visibility === 'secret' && projectContext.memberIds.size > 0;
  const projectMembers = splitByProject
    ? people.filter((person) => projectContext.memberIds.has(person.id))
    : people;
  const otherUsers = splitByProject
    ? people.filter((person) => !projectContext.memberIds.has(person.id))
    : [];

  /** Рендерит одну строку мобильного выбора сотрудника с опциональной меткой «Не в проекте». */
  function renderRow(person: UserListItem, outsideProject: boolean) {
    const checked = selectedIds.includes(person.id);
    return (
      <button
        key={person.id}
        type="button"
        aria-pressed={checked}
        onClick={() => onPick(person)}
        className="flex min-h-14 w-full items-center gap-3 rounded-xl px-2 py-2 text-left active:bg-accent"
      >
        <PersonAvatar
          name={person.displayName}
          avatarUrl={person.avatarUrl}
          decorative
          className="size-10 shrink-0"
        />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium break-words text-foreground">
            {person.displayName}
          </span>
          <AbsenceStatusOr userId={person.id} className="text-xs">
            {person.positionName ? (
              <span className="block text-xs break-words text-muted-foreground">
                {person.positionName}
              </span>
            ) : null}
          </AbsenceStatusOr>
        </span>
        {outsideProject ? (
          <span className="shrink-0 text-xs text-muted-foreground">
            {ui.tasks.pickerOutsideProject}
          </span>
        ) : null}
        {multiple ? (
          <span
            aria-hidden
            className={cn(
              'flex size-5 shrink-0 items-center justify-center rounded-md border transition-colors',
              checked
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-transparent',
            )}
          >
            {checked ? <Check className="size-[0.8rem]" strokeWidth={2.5} /> : null}
          </span>
        ) : checked ? (
          <Check className="size-5 shrink-0 text-primary" aria-hidden />
        ) : null}
      </button>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-4 pb-2.5">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden
          />
          <input
            type="search"
            autoComplete="off"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            aria-label={ui.chat.participantSearch}
            placeholder={ui.mobile.sheet.personSearch}
            className="h-12 w-full rounded-xl border border-input bg-transparent pr-10 pl-10 text-base text-foreground outline-none focus-visible:border-ring"
          />
          {query ? (
            <button
              type="button"
              data-compact-btn=""
              onClick={() => onQuery('')}
              aria-label={ui.filters.reset}
              className="absolute top-1/2 right-2 flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground"
            >
              <X className="size-4" aria-hidden />
            </button>
          ) : null}
        </div>
      </div>

      {selectedPeople.length > 0 ? (
        <div className="mx-4 mb-2 shrink-0 rounded-2xl border border-border bg-card/50 px-3 py-2.5">
          <div className="flex gap-3 overflow-x-auto pb-0.5" data-no-scrollbar>
            {selectedPeople.map((person) => (
              <div
                key={person.id}
                className="flex w-14 shrink-0 flex-col items-center gap-1 text-center"
              >
                <div className="relative">
                  <PersonAvatar
                    name={person.displayName}
                    avatarUrl={person.avatarUrl}
                    decorative
                    className="size-12"
                  />
                  <button
                    type="button"
                    data-compact-btn=""
                    onClick={() => onPick(person)}
                    aria-label={`${ui.common.remove}: ${person.displayName}`}
                    className="absolute -top-1 -right-1 flex size-5 items-center justify-center rounded-full border border-border bg-secondary text-secondary-foreground"
                  >
                    <X className="size-3" strokeWidth={2.2} aria-hidden />
                  </button>
                </div>
                <span className="w-full truncate text-xs text-foreground">
                  {shortFirstName(person.displayName)}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div
        data-mobile-form-body=""
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 [overflow-anchor:none]"
      >
        {splitByProject ? (
          <>
            {projectMembers.length > 0 ? (
              <>
                <div className="px-2 pt-2 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  {ui.tasks.pickerProjectMembers}
                </div>
                {projectMembers.map((person) => renderRow(person, false))}
              </>
            ) : null}
            {otherUsers.length > 0 ? (
              <>
                <div className="px-2 pt-3 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  {ui.tasks.pickerOtherUsers}
                </div>
                {otherUsers.map((person) => renderRow(person, true))}
              </>
            ) : null}
          </>
        ) : (
          people.map((person) => renderRow(person, false))
        )}
        {!loading && people.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            {ui.filters.notFound}
          </p>
        ) : null}
      </div>
    </div>
  );
}
