import { useMemo, useState } from 'react';
import {
  CalendarOff,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  ABSENCE_TYPES,
  ui,
  type Absence,
  type UnreadBuckets,
  type UserListItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { parseIsoDate } from '../../../shared/ui/date-time-grid.js';
import { DateTimePicker } from '../../../shared/ui/date-time-picker.js';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { ABSENCE_ICONS, absenceTone } from '../../../shared/absences/absence-visual.js';
import { PriorityCountBadge } from '../../../shared/chat/priority-count-badge.js';
import { formatDate } from '../../../shared/lib/format.js';
import { MobileFab } from '../../../shared/ui/mobile-fab.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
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
  /** Якорная дата просматриваемого периода YYYY-MM-DD. */
  anchor?: string;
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
  /** Переход к выбранной в календаре дате. */
  onPickDate: (date: Date) => void;
  /** Создать новую запись об отсутствии. */
  onCreate: () => void;
  /** Открыть запись отсутствия на просмотр/правку. */
  onOpenAbsence: (absenceId: string) => void;
  /** Открыть карточку сотрудника. */
  onOpenEmployee: (userId: string) => void;
  /** Открыть окно «Заявки» (#1485). */
  onOpenRequests?: () => void;
  /** Счётчик заявок для кнопки в мобильной шапке (#1485). */
  requestsUnread?: UnreadBuckets;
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
  anchor,
  periodLabel,
  query,
  onQueryChange,
  onShiftPeriod,
  onToday,
  onPickDate,
  onCreate,
  onOpenAbsence,
  onOpenEmployee,
  onOpenRequests,
  requestsUnread,
  isLoading,
}: MobileAbsencesViewProps) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [name, setName] = useState('');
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
      <div className="flex shrink-0 items-center gap-2 bg-card px-3">
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ui.absences.prevPeriod}
            className="size-11 shrink-0"
            onClick={() => onShiftPeriod(-1)}
          >
            <ChevronLeft className="size-4" />
          </Button>
          {/* Тап по периоду — календарь в нижнем листе: прыжок к любой дате. */}
          <DateTimePicker
            value={parseIsoDate(anchor ?? today)}
            withTime={false}
            ariaLabel={periodLabel}
            onChange={(date) => (date ? onPickDate(date) : onToday())}
          >
            <button
              type="button"
              aria-label={periodLabel}
              className="min-h-11 rounded-lg px-1.5 py-1.5 text-sm font-medium text-foreground active:bg-accent"
            >
              {periodLabel}
            </button>
          </DateTimePicker>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ui.absences.nextPeriod}
            className="size-11 shrink-0"
            onClick={() => onShiftPeriod(1)}
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>

        {query && (
          <button
            type="button"
            aria-label={ui.filters.reset}
            className="inline-flex min-h-11 min-w-0 items-center gap-1 text-xs text-primary"
            onClick={() => onQueryChange('')}
          >
            <span className="truncate">{query}</span>
            <X className="size-3 shrink-0" />
          </button>
        )}

        {onOpenRequests ? (
          <Button
            type="button"
            variant="ghost"
            onClick={onOpenRequests}
            aria-label={ui.absences.requests.button}
            data-mobile-absence-requests-trigger
            className="ml-auto min-h-11 shrink-0 gap-1.5 px-2.5"
          >
            <ClipboardCheck className="size-4" />
            <span className="text-xs font-medium">{ui.absences.requests.button}</span>
            <PriorityCountBadge unread={requestsUnread} size="xs" />
          </Button>
        ) : null}
      </div>
      <button
        type="button"
        data-mobile-journal-filter=""
        className="absolute bottom-3 left-3 z-20 inline-flex min-h-11 items-center gap-2 rounded-full border border-border bg-card/95 px-3.5 text-[13px] font-medium"
        onClick={() => {
          setName(query);
          setFiltersOpen(true);
        }}
      >
        <SlidersHorizontal className="size-4" />
        {ui.mobile.sheet.filtersTitle}
      </button>
      <AdaptiveSheet
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        title={ui.mobile.sheet.filtersTitle}
        footer={
          <Button
            className="min-h-11 w-full"
            onClick={() => {
              onQueryChange(name.trim());
              setFiltersOpen(false);
            }}
          >
            {ui.mobile.sheet.filtersDone}
          </Button>
        }
      >
        <label className="flex flex-col gap-2 p-4 text-sm font-medium">
          {ui.mobile.menu.employees}
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="h-11 rounded-lg border border-input bg-transparent px-3"
          />
        </label>
      </AdaptiveSheet>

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
