import { Check, Search } from 'lucide-react';
import { useDeferredValue, useState, type ReactNode } from 'react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@nodus/ui/components/dialog';
import { Button } from '@nodus/ui/components/button';

import { AbsenceStatusOr } from '../absences/absence-badge.js';
import { useActiveUsersList, useUsersSearch } from '../api/users-list.js';
import { withoutPatronymic } from '../lib/format.js';
import { useIsMobile } from '../lib/use-mobile.js';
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
}) {
  const [open, setOpen] = useState(false);
  const isMobile = useIsMobile();
  const [text, setText] = useState('');
  const search = useDeferredValue(text);
  // На телефоне читаем общий предзагруженный справочник активных сотрудников:
  // список открывается мгновенно без сетевого мигания и «Ничего не найдено» (#1283).
  const activeUsers = useActiveUsersList({ enabled: isMobile });
  const desktopSearch = useUsersSearch(!isMobile && open ? search : '');
  const selected = new Set(selectedIds);
  const excluded = new Set(excludeIds);
  const q = search.trim().toLocaleLowerCase();
  const people = isMobile
    ? (activeUsers.data?.items ?? []).filter(
        (u) =>
          !excluded.has(u.id) &&
          (!q ||
            u.displayName.toLocaleLowerCase().includes(q) ||
            (u.positionName?.toLocaleLowerCase().includes(q) ?? false)),
      )
    : (desktopSearch.data?.items ?? []).filter((u) => !excluded.has(u.id));
  const isFetching = isMobile ? activeUsers.isFetching : desktopSearch.isFetching;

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
            allPeople={activeUsers.data?.items ?? []}
            selectedIds={selectedIds}
            query={text}
            multiple={multiple}
            loading={activeUsers.isPending && people.length === 0}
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
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild aria-label={ariaLabel}>
        {children}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1.5">
        <div className="relative mb-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={ui.common.searchPlaceholder}
            aria-label={ariaLabel}
            className="h-8 pl-8 text-sm"
            autoFocus
          />
        </div>
        <div
          className={cn('max-h-64 overflow-y-auto', isFetching && 'opacity-70')}
          data-no-scrollbar
        >
          {people.length === 0 ? (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
              {ui.filters.notFound}
            </p>
          ) : (
            people.map((u) => {
              const on = selected.has(u.id);
              return (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => {
                    onToggle(u.id, u);
                    if (!multiple) setOpen(false);
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-accent/60',
                    on ? 'text-port' : 'text-secondary-foreground',
                  )}
                >
                  <PersonAvatar
                    name={u.displayName}
                    avatarUrl={u.avatarUrl}
                    className="size-6 shrink-0"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">
                      {withoutPatronymic(u.displayName)}
                    </span>
                    {/* Отсутствует или уходит на днях — статус вместо должности (#1097). */}
                    <AbsenceStatusOr userId={u.id} className="text-label-sm">
                      {u.positionName ? (
                        <span className="block truncate text-label-sm text-muted-foreground">
                          {u.positionName}
                        </span>
                      ) : null}
                    </AbsenceStatusOr>
                  </span>
                  {on ? <Check className="size-3.5 shrink-0" strokeWidth={1.75} /> : null}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
