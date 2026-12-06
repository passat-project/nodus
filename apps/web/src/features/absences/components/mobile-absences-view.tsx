import { useMemo } from 'react';
import { CalendarOff, ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { ABSENCE_TYPES, ui, type Absence, type UserListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { ABSENCE_ICONS, absenceTone } from '../../../shared/absences/absence-visual.js';
import { formatDate } from '../../../shared/lib/format.js';
import { MobileFab } from '../../../shared/ui/mobile-fab.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import type { TimelineGroup } from '../lib/timeline-rows.js';

interface MobileAbsenceEntry {
  user: UserListItem;
  absence: Absence;
}

export interface MobileAbsencesViewProps {
  /** Группы графика, уже отфильтрованные поиском/фильтрами. */
  groups: readonly TimelineGroup[];
  /** Текущая дата YYYY-MM-DD. */
  today: string;
  /** Читаемый заголовок периода (например, «Декабрь 2026»). */
  periodLabel: string;
  /** Строка поиска. */
  query: string;
  /** Изменить строку поиска. */
  onQueryChange: (next: string) => void;
  /** Сдвинуть период назад/вперёд. */
  onShiftPeriod: (direction: -1 | 1) => void;
  /** Вернуться к сегодняшнему дню. */
  onToday: () => void;
  /** Создать новую запись об отсутствии. */
  onCreate: () => void;
  /** Открыть запись отсутствия на просмотр/правку. */
  onOpenAbsence: (absenceId: string) => void;
  /** Открыть карточку сотрудника. */
  onOpenEmployee: (userId: string) => void;
  /** Загрузка. */
  isLoading: boolean;
}

/**
 * Мобильное представление раздела «Отсутствия» (`< 768px`, #1283):
 * заменяет плотную горизонтальную Gantt-матрицу на компактный карточный список
 * с секциями «Сейчас отсутствуют» / «Ближайшие отсутствия», навигацией по
 * периодам, поиском и кнопкой создания.
 */
export function MobileAbsencesView({
  groups,
  today,
  periodLabel,
  query,
  onQueryChange,
  onShiftPeriod,
  onToday,
  onCreate,
  onOpenAbsence,
  onOpenEmployee,
  isLoading,
}: MobileAbsencesViewProps) {
  const { awayNow, upcoming, past } = useMemo(() => {
    const seen = new Set<string>();
    const entries: MobileAbsenceEntry[] = [];
    for (const group of groups) {
      for (const row of group.rows) {
        for (const item of row.bars) {
          if (seen.has(item.absence.id)) continue;
          seen.add(item.absence.id);
          entries.push({ user: row.user, absence: item.absence });
        }
      }
    }
    entries.sort((a, b) => a.absence.startDate.localeCompare(b.absence.startDate));

    const nowList: MobileAbsenceEntry[] = [];
    const nextList: MobileAbsenceEntry[] = [];
    const prevList: MobileAbsenceEntry[] = [];
    for (const entry of entries) {
      const effectiveEnd = entry.absence.endDate ?? entry.absence.startDate;
      if (entry.absence.startDate <= today && effectiveEnd >= today) {
        nowList.push(entry);
      } else if (entry.absence.startDate > today) {
        nextList.push(entry);
      } else {
        prevList.push(entry);
      }
    }
    return { awayNow: nowList, upcoming: nextList, past: prevList };
  }, [groups, today]);

  const totalCount = awayNow.length + upcoming.length + past.length;

  function renderEntry({ user, absence }: MobileAbsenceEntry) {
    const Icon = ABSENCE_ICONS[absence.type];
    const tone = absenceTone(absence.type);
    const typeLabel = ui.absences.types[absence.type] ?? ABSENCE_TYPES[absence.type].tone;
    const sameDay = !absence.endDate || absence.startDate === absence.endDate;
    const rangeText = sameDay
      ? formatDate(absence.startDate)
      : `${formatDate(absence.startDate)} — ${formatDate(absence.endDate ?? absence.startDate)}`;
    const timeRange =
      absence.startTime && absence.endTime ? `, ${absence.startTime}–${absence.endTime}` : '';

    return (
      <div
        key={absence.id}
        role="button"
        tabIndex={0}
        onClick={() => onOpenAbsence(absence.id)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onOpenAbsence(absence.id);
          }
        }}
        className="flex w-full cursor-pointer flex-col gap-2 rounded-xl border border-border bg-card p-3 text-left transition-colors active:bg-accent/50"
      >
        <div className="flex min-w-0 items-center justify-between gap-2">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpenEmployee(user.id);
            }}
            className="flex min-w-0 items-center gap-2 text-left"
          >
            <PersonAvatar
              name={user.displayName}
              avatarUrl={user.avatarUrl}
              className="size-8 shrink-0"
            />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-medium text-foreground">
                {user.displayName}
              </span>
              {user.positionName ? (
                <span className="truncate text-xs text-muted-foreground">{user.positionName}</span>
              ) : null}
            </span>
          </button>

          <NodeChip className={cn('shrink-0 border', tone.chip)}>
            <Icon className="size-3" strokeWidth={1.75} />
            <span>{typeLabel}</span>
          </NodeChip>
        </div>

        <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="font-mono tabular-nums">
            {rangeText}
            {timeRange}
          </span>
          {absence.substitute ? (
            <span className="min-w-0 truncate">
              {ui.absences.substitute(absence.substitute.displayName)}
            </span>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {/* Компактная 1-строчная шапка: навигация периода + полноценная строка поиска */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-2">
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ui.absences.prevPeriod}
            className="size-9 shrink-0"
            onClick={() => onShiftPeriod(-1)}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <button
            type="button"
            onClick={onToday}
            className="max-w-32 truncate rounded-lg px-1.5 py-1.5 text-sm font-medium text-foreground active:bg-accent"
          >
            {periodLabel}
          </button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ui.absences.nextPeriod}
            className="size-9 shrink-0"
            onClick={() => onShiftPeriod(1)}
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>

        <div
          className={cn(
            'flex h-10 min-w-0 flex-1 items-center gap-1.5 rounded-xl border border-input bg-background/50 pr-1 pl-2.5 transition-colors',
            'focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/30',
          )}
        >
          <Search className="pointer-events-none size-4 shrink-0 text-muted-foreground" />
          <input
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={ui.common.search}
            aria-label={ui.common.search}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          {query ? (
            <button
              type="button"
              onClick={() => onQueryChange('')}
              aria-label={ui.filters.reset}
              className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-accent active:text-foreground"
            >
              <X className="size-4" strokeWidth={1.75} />
            </button>
          ) : null}
        </div>
      </div>

      {/* Список отсутствий */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-3 pb-24">
        {isLoading ? (
          <div className="flex flex-col gap-2.5">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-20 w-full rounded-xl" />
            ))}
          </div>
        ) : totalCount === 0 ? (
          <div className="flex h-full items-center justify-center p-4">
            <Empty className="border-0">
              <EmptyMedia variant="icon">
                <CalendarOff className="size-4" />
              </EmptyMedia>
              <EmptyHeader>
                <EmptyTitle>{ui.mobile.absences.empty}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {awayNow.length > 0 ? (
              <section className="flex flex-col gap-2">
                <NodeLabel label={ui.mobile.absences.awayNow} />
                {awayNow.map(renderEntry)}
              </section>
            ) : null}
            {upcoming.length > 0 ? (
              <section className="flex flex-col gap-2">
                <NodeLabel label={ui.mobile.absences.upcoming} />
                {upcoming.map(renderEntry)}
              </section>
            ) : null}
            {past.length > 0 ? (
              <section className="flex flex-col gap-2">
                <NodeLabel label={periodLabel} />
                {past.map(renderEntry)}
              </section>
            ) : null}
          </div>
        )}
      </div>
      <MobileFab label={ui.common.create} onClick={onCreate} />
    </div>
  );
}
