import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  WORK_CALENDAR_YEAR_MAX,
  WORK_CALENDAR_YEAR_MIN,
  ui,
  type WorkCalendarDay,
  type WorkCalendarHolidayDraft,
  type WorkCalendarTransferDraft,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import {
  WorkCalendarHolidaysSection,
  WorkCalendarTransfersSection,
} from './work-calendar-sections.js';
import { WorkCalendarYearGrid } from './work-calendar-year-grid.js';

const t = ui.calendar.workCalendar;

/** Режим отображения правой панели производственного календаря. */
export type WorkCalendarViewMode = 'list' | 'grid';

/**
 * Правая панель раздела «Рабочий календарь» в окне настроек календаря (#2061):
 * шапка с переключением года и вкладками «Список | Сетка года», блоки переносов и праздников.
 */
export function WorkCalendarPanel({
  year,
  gridYear = year,
  canEdit,
  viewMode,
  loading,
  switching = false,
  saving = false,
  error,
  holidays,
  transfers,
  mergedDays,
  validationError,
  onYearChange,
  onViewModeChange,
  onAddHoliday,
  onUpdateHoliday,
  onRemoveHoliday,
  onAddTransfer,
  onUpdateTransfer,
  onRemoveTransfer,
  onRetry,
}: {
  year: number;
  /** Год, которому соответствуют `mergedDays` (исключает пустое мигание сетки до прихода ответа). */
  gridYear?: number;
  canEdit: boolean;
  viewMode: WorkCalendarViewMode;
  loading: boolean;
  /** Идёт загрузка другого года (тело формы временно инертно, без скелетонов). */
  switching?: boolean;
  /** Идёт сохранение текущего года (стрелки года и поля временно заблокированы). */
  saving?: boolean;
  error: boolean;
  holidays: readonly WorkCalendarHolidayDraft[];
  transfers: readonly WorkCalendarTransferDraft[];
  mergedDays: readonly WorkCalendarDay[];
  validationError: string | null;
  onYearChange: (nextYear: number) => void;
  onViewModeChange: (mode: WorkCalendarViewMode) => void;
  onAddHoliday: () => void;
  onUpdateHoliday: (id: string, patch: Partial<WorkCalendarHolidayDraft>) => void;
  onRemoveHoliday: (id: string) => void;
  onAddTransfer: () => void;
  onUpdateTransfer: (id: string, patch: Partial<WorkCalendarTransferDraft>) => void;
  onRemoveTransfer: (id: string) => void;
  onRetry: () => void;
}) {
  const minDate = `${year}-01-01`;
  const maxDate = `${year}-12-31`;
  const busyBody = switching || saving;

  return (
    <div className="flex flex-col gap-5" data-work-calendar-panel>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t.prevYear}
              disabled={saving || year <= WORK_CALENDAR_YEAR_MIN}
              onClick={() => onYearChange(year - 1)}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <span
              className="min-w-14 text-center optical-center text-base font-semibold tabular-nums"
              data-work-calendar-year
            >
              {year}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t.nextYear}
              disabled={saving || year >= WORK_CALENDAR_YEAR_MAX}
              onClick={() => onYearChange(year + 1)}
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">
            {t.summaryCounts(holidays.length, transfers.length)}
          </span>
        </div>

        <div
          role="tablist"
          aria-label={t.sectionWorkCalendar}
          className="inline-flex items-center gap-0.5 rounded-lg bg-muted p-0.5"
        >
          {(
            [
              { id: 'list', label: t.viewList },
              { id: 'grid', label: t.viewYearGrid },
            ] as const
          ).map((item) => {
            const active = viewMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onViewModeChange(item.id)}
                className={cn(
                  'h-7 rounded-md px-2.5 text-xs font-medium transition-colors',
                  active
                    ? 'bg-[var(--segmented-active)] text-[var(--segmented-active-foreground)]'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span className="optical-center whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {validationError ? (
        <div
          role="alert"
          className="rounded-lg border border-danger/30 bg-danger-soft/60 px-3 py-2 text-xs text-danger"
        >
          {validationError}
        </div>
      ) : null}

      {error ? (
        <div className="flex items-center justify-between rounded-xl border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
          <span>{t.loadError}</span>
          <Button type="button" variant="ghost" onClick={onRetry}>
            {ui.calendar.meetings.retry}
          </Button>
        </div>
      ) : loading ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-9 w-full rounded-lg" />
          <Skeleton className="h-9 w-full rounded-lg" />
          <Skeleton className="h-9 w-full rounded-lg" />
        </div>
      ) : viewMode === 'grid' ? (
        <div
          inert={busyBody || undefined}
          className={cn('transition-opacity duration-150', busyBody && 'opacity-70')}
        >
          <WorkCalendarYearGrid year={gridYear} days={mergedDays} />
        </div>
      ) : (
        <div
          inert={busyBody || undefined}
          className={cn(
            'flex flex-col gap-5 transition-opacity duration-150',
            busyBody && 'opacity-70',
          )}
        >
          <WorkCalendarTransfersSection
            canEdit={canEdit}
            minDate={minDate}
            maxDate={maxDate}
            transfers={transfers}
            onAdd={onAddTransfer}
            onUpdate={onUpdateTransfer}
            onRemove={onRemoveTransfer}
          />
          <WorkCalendarHolidaysSection
            canEdit={canEdit}
            minDate={minDate}
            maxDate={maxDate}
            holidays={holidays}
            onAdd={onAddHoliday}
            onUpdate={onUpdateHoliday}
            onRemove={onRemoveHoliday}
          />
        </div>
      )}
    </div>
  );
}
