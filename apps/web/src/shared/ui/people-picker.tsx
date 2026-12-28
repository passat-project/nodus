import { Check } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { FilterGroup, ProjectVisibility, UserListItem } from '@nodus/contracts';
import { filterSmartSearch, ui } from '@nodus/contracts';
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

/** Контекст закрытого проекта для пикера людей (#1794): разделяет список на
 *  «Участники проекта» и «Другие сотрудники» с тихой меткой «Не в проекте». */
export interface PeoplePickerProjectContext {
  visibility: ProjectVisibility;
  memberIds: ReadonlySet<string>;
}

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
  projectContext,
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
  /** Контекст закрытого проекта (#1794): секции «Участники проекта» / «Другие сотрудники». */
  projectContext?: PeoplePickerProjectContext | null;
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
  // Пока ввод отличается от debounced-запроса или загружается новый поиск
  // (в т.ч. поверх placeholder-данных прошлого запроса), скрываем старый список
  // за спиннером и запрещаем выбор устаревшего результата (#1968).
  const desktopSearchStale =
    text.trim() !== search.trim() ||
    Boolean(desktopSearch.isFetching && desktopSearch.isPlaceholderData);
  const desktopLoading =
    desktopSearchStale || Boolean(desktopSearch.isPending && !desktopSearch.data);
  const selected = new Set(selectedIds);
  const excluded = new Set(excludeIds);
  const mobileSource = hasFilter ? filteredMobileUsers : activeUsers;
  // Умная локальная фильтрация на телефоне: многословность («Иван Петров»), ё↔е, раскладка (#1431, #1964).
  const people = isMobile
    ? filterSmartSearch(
        (mobileSource.data?.items ?? []).filter((u) => !excluded.has(u.id)),
        text,
        (u) => (u.positionName ? `${u.displayName} ${u.positionName}` : u.displayName),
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
            projectContext={projectContext}
            onQuery={setText}
            onPick={(u) => {
              onToggle(u.id, u);
              if (!multiple) setOpen(false);
            }}
          />
          {multiple ? (
            footer ? (
              <div className="shrink-0 border-t border-border/60 pt-2">{footer}</div>
            ) : (
              <DialogFooter>
                <Button type="button" onClick={() => setOpen(false)}>
                  {ui.mobile.sheet.confirmSelection}
                  {selectedIds.length > 0 ? ` (${selectedIds.length})` : ''}
                </Button>
              </DialogFooter>
            )
          ) : footer ? (
            <DialogFooter>{footer}</DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>
    );
  const splitByProject =
    projectContext?.visibility === 'secret' && projectContext.memberIds.size > 0;
  const projectMembers = splitByProject
    ? people.filter((u) => projectContext.memberIds.has(u.id))
    : people;
  const otherUsers = splitByProject
    ? people.filter((u) => !projectContext.memberIds.has(u.id))
    : [];

  /** Рендерит одну строку выбора сотрудника с опциональной тихой меткой «Не в проекте». */
  function renderOption(u: UserListItem, outsideProject: boolean) {
    const on = selected.has(u.id);
    return (
      <EntityPickerOption
        key={u.id}
        selected={on}
        onSelect={() => {
          if (desktopLoading) return;
          onToggle(u.id, u);
          if (!multiple) setOpen(false);
        }}
      >
        <PersonAvatar name={u.displayName} avatarUrl={u.avatarUrl} className="size-6 shrink-0" />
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
        {outsideProject ? (
          <span className="shrink-0 text-label-sm text-muted-foreground">
            {ui.tasks.pickerOutsideProject}
          </span>
        ) : null}
        {on ? <Check className="size-[0.8rem] shrink-0" strokeWidth={1.75} /> : null}
      </EntityPickerOption>
    );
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
      isLoading={desktopLoading}
      isError={Boolean(desktopSearch.isError && !desktopLoading && people.length === 0)}
      onRetry={() => void desktopSearch.refetch()}
      isEmpty={people.length === 0}
      emptyText={ui.filters.notFound}
      trigger={children}
      footer={footer}
    >
      {splitByProject ? (
        <>
          {projectMembers.length > 0 ? (
            <>
              <div className="px-2 pt-1.5 pb-1 text-label-sm font-semibold tracking-wide text-muted-foreground uppercase">
                {ui.tasks.pickerProjectMembers}
              </div>
              {projectMembers.map((u) => renderOption(u, false))}
            </>
          ) : null}
          {otherUsers.length > 0 ? (
            <>
              <div className="px-2 pt-2 pb-1 text-label-sm font-semibold tracking-wide text-muted-foreground uppercase">
                {ui.tasks.pickerOtherUsers}
              </div>
              {otherUsers.map((u) => renderOption(u, true))}
            </>
          ) : null}
        </>
      ) : (
        people.map((u) => renderOption(u, false))
      )}
    </EntityPickerPopover>
  );
}
