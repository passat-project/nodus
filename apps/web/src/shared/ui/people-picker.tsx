import { Check } from 'lucide-react';
import { useDeferredValue, useState, type ReactNode } from 'react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { AbsenceStatusOr } from '../absences/absence-badge.js';
import { useUsersSearch } from '../api/users-list.js';
import { withoutPatronymic } from '../lib/format.js';
import {
  EntityPickerOption,
  EntityPickerPopover,
  type EntityPickerWidth,
} from './entity-picker-popover.js';
import { PersonAvatar } from './person-avatar.js';

/**
 * Выбор сотрудника (модель Битрикс24 «Добавить»): поповер со строкой
 * поиска по справочнику (серверный фильтр, ввод не блокирует — deferred) и
 * списком с аватарами и должностью. Множественный режим (`multiple`) не
 * закрывается после выбора — удобно добавить нескольких подряд; выбранные
 * отмечены галочкой, повторный клик снимает (`onToggle`).
 */
export function PeoplePicker({
  selectedIds,
  excludeIds = [],
  onToggle,
  multiple = false,
  ariaLabel,
  children,
  width = 'field',
}: {
  selectedIds: readonly string[];
  /** Кого нельзя выбрать в этом поле (постановщик/ответственный и т.п.). */
  excludeIds?: readonly string[];
  /** Второй аргумент — выбранный человек: кастомным полям нужна ссылка для
   *  оптимистичной правки (имя и аватар до ответа сервера, #431). */
  onToggle: (userId: string, user?: UserListItem) => void;
  multiple?: boolean;
  ariaLabel: string;
  /** Триггер (кнопка «+» или текущее значение поля). */
  children: ReactNode;
  /** Ширина списка: поле формы — по триггеру, инлайн-кнопка — 22rem (#1195). */
  width?: EntityPickerWidth;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const search = useDeferredValue(text);
  const { data } = useUsersSearch(open ? search : '');
  const selected = new Set(selectedIds);
  const excluded = new Set(excludeIds);
  const people = (data?.items ?? []).filter((u) => !excluded.has(u.id));

  // Сброс поиска при закрытии — во время рендера (канон React, аудит #45):
  // в одиночном режиме выбор закрывает поповер программно (`setOpen(false)`),
  // и onOpenChange Radix при этом не вызывается — иначе при повторном
  // открытии в поле оставался старый запрос.
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open) setText('');
  }

  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={setOpen}
      width={width}
      searchValue={text}
      onSearchChange={setText}
      searchPlaceholder={ui.common.searchPlaceholder}
      searchAriaLabel={ariaLabel}
      triggerAriaLabel={ariaLabel}
      isEmpty={people.length === 0}
      emptyText={ui.filters.notFound}
      trigger={children}
    >
      {people.map((u) => {
        const on = selected.has(u.id);
        return (
          <EntityPickerOption
            key={u.id}
            selected={on}
            onSelect={() => {
              onToggle(u.id, u);
              if (!multiple) setOpen(false);
            }}
          >
            <PersonAvatar
              name={u.displayName}
              avatarUrl={u.avatarUrl}
              className="size-6 shrink-0"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{withoutPatronymic(u.displayName)}</span>
              {/* Отсутствует или уходит на днях — статус вместо должности (#1097). */}
              <AbsenceStatusOr userId={u.id} className="text-label-sm">
                {u.positionName ? (
                  <span className="block truncate text-label-sm text-muted-foreground">
                    {u.positionName}
                  </span>
                ) : null}
              </AbsenceStatusOr>
            </span>
            {on ? <Check className="size-[0.8rem] shrink-0" strokeWidth={1.75} /> : null}
          </EntityPickerOption>
        );
      })}
    </EntityPickerPopover>
  );
}
