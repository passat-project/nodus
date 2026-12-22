import { Check } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { FilterGroup, UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@nodus/ui/components/dialog';

import { AbsenceStatusOr } from '../absences/absence-badge.js';
import { useActiveUsersList, useUsersSearch } from '../api/users-list.js';
import { useFilteredUsersList } from '../api/users-filtered-list.js';
import { withoutPatronymic } from '../lib/format.js';
import { useDebouncedValue } from '../lib/use-debounced-value.js';
import { useIsMobile } from '../lib/use-mobile.js';
import {
  EntityPickerOption,
  EntityPickerPopover,
  type EntityPickerWidth,
} from './entity-picker-popover.js';
import { MobilePeopleChoice } from './mobile-people-choice.js';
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
  filterTree,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  footer,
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
  /** Преднастроенный фильтр атрибута `filterTree` (#1749). */
  filterTree?: FilterGroup | null;
  /** Контролируемое состояние открытия поповера (нужно для триггеров с `+N`). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Нижняя панель поповера (например, «Выбрано: N» и «Очистить» для мульти-атрибута). */
  footer?: ReactNode;
}) {
  const [innerOpen, setInnerOpen] = useState(false);
  const open = controlledOpen ?? innerOpen;
  const setOpen = (next: boolean) => {
    setInnerOpen(next);
    controlledOnOpenChange?.(next);
  };
  const isMobile = useIsMobile();
  const [text, setText] = useState('');
  const search = useDebouncedValue(text, 250);
  const hasFilter = Boolean(filterTree && filterTree.items.length > 0);
  // На телефоне без `filterTree` читаем общий предзагруженный справочник активных
  // сотрудников; при наличии `filterTree` запрашиваем отфильтрованный список с сервера.
  const activeUsers = useActiveUsersList({ enabled: isMobile && !hasFilter });
  const filteredMobileUsers = useFilteredUsersList(
    { filterTree },
    { enabled: isMobile && open && hasFilter },
  );
  const desktopSearch = useUsersSearch(search, {
    enabled: !isMobile && open,
    filterTree: hasFilter ? filterTree : null,
  });
  const selected = new Set(selectedIds);
  const excluded = new Set(excludeIds);
  const mobileSource = hasFilter ? filteredMobileUsers : activeUsers;
  // Локальная фильтрация на телефоне работает мгновенно без задержки debounce (#1431).
  const q = text.trim().toLocaleLowerCase();
  const people = isMobile
    ? (mobileSource.data?.items ?? []).filter(
        (u) =>
          !excluded.has(u.id) &&
          (!q ||
            u.displayName.toLocaleLowerCase().includes(q) ||
            (u.positionName?.toLocaleLowerCase().includes(q) ?? false)),
      )
    : (desktopSearch.data?.items ?? []).filter((u) => !excluded.has(u.id));

  // Сброс поиска при закрытии — во время рендера (канон React, аудит #45):
  // в одиночном режиме выбор закрывает поповер программно (`setOpen(false)`),
  // и onOpenChange Radix при этом не вызывается — иначе при повторном
  // открытии в поле оставался старый запрос.
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open) setText('');
  }

  if (isMobile)
    return (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild aria-label={ariaLabel}>
          {children}
        </DialogTrigger>
        <DialogContent
          overlay={false}
          className="h-[80dvh]"
          aria-describedby={undefined}
          showCloseButton={false}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            if (e.currentTarget instanceof HTMLElement) {
              e.currentTarget.focus({ preventScroll: true });
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{ariaLabel}</DialogTitle>
          </DialogHeader>
          <MobilePeopleChoice
            people={people}
            allPeople={mobileSource.data?.items ?? []}
            selectedIds={selectedIds}
            query={text}
            multiple={multiple}
            loading={mobileSource.isPending && people.length === 0}
            onQuery={setText}
            onPick={(u) => {
              onToggle(u.id, u);
              if (!multiple) setOpen(false);
            }}
          />
          {multiple ? (
            <DialogFooter>
              <Button type="button" onClick={() => setOpen(false)}>
                {ui.mobile.sheet.confirmSelection}
                {selectedIds.length > 0 ? ` (${selectedIds.length})` : ''}
              </Button>
            </DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>
    );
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
      isLoading={desktopSearch.isPending && people.length === 0}
      isError={desktopSearch.isError && people.length === 0}
      onRetry={() => void desktopSearch.refetch()}
      isEmpty={people.length === 0}
      emptyText={ui.filters.notFound}
      trigger={children}
      footer={footer}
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
