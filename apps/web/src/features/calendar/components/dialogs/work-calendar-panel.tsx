import { ArrowLeftRight, ChevronLeft, ChevronRight, Plus, Trash2 } from 'lucide-react';
import {
  WORK_CALENDAR_YEAR_MAX,
  WORK_CALENDAR_YEAR_MIN,
  ui,
  type WorkCalendarDay,
  type WorkCalendarHolidayDraft,
  type WorkCalendarTransferDraft,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { DateTimePicker } from '../../../../shared/ui/date-time-picker.js';
import { WorkCalendarYearGrid } from './work-calendar-year-grid.js';

const t = ui.calendar.workCalendar;

/** Режим отображения правой панели производственного календаря. */
export type WorkCalendarViewMode = 'list' | 'grid';

/** Парсит `YYYY-MM-DD` в локальную дату для `DateTimePicker`. */
function isoToLocalDate(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y!, m! - 1, d!);
}

/** Преобразует локальную дату из `DateTimePicker` в `YYYY-MM-DD`. */
function localDateToIso(date: Date | null): string {
  if (!date) return '';
  const y = String(date.getFullYear()).padStart(4, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Форматирует `YYYY-MM-DD` в `ДД.ММ.ГГГГ (день недели)` для режима только чтения. */
function formatRuDateWithWeekday(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const dt = new Date(`${iso}T00:00:00.000Z`);
  const dow = ui.common.weekdaysShort[(dt.getUTCDay() + 6) % 7] ?? '';
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)} (${dow})`;
}

/**
 * Правая панель раздела «Рабочий календарь» в окне настроек календаря (#2061):
 * - в шапке переключатель года, сводка и переключатель «Список | Сетка года»;
 * - в режиме «Список» — переносы рабочих дней парами и список праздничных/дополнительных выходных;
 * - в режиме «Сетка года» — визуальный контроль всех 12 месяцев с красными выходными и рабочими субботами.
 */
export function WorkCalendarPanel({
  year,
  gridYear = year,
  canEdit,
  viewMode,
  loading,
  switching = false,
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
  /** Мягкий переход при быстрой смене года без кэша (без прыжков и скелетонов). */
  switching?: boolean;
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

  return (
    <div className="flex flex-col gap-5" data-work-calendar-panel>
      {/* Шапка панели: год, сводка, пресет РБ и переключатель Список / Сетка года */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t.prevYear}
              disabled={year <= WORK_CALENDAR_YEAR_MIN}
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
              disabled={year >= WORK_CALENDAR_YEAR_MAX}
              onClick={() => onYearChange(year + 1)}
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">
            {t.summaryCounts(holidays.length, transfers.length)}
          </span>
        </div>

        <div className="flex items-center gap-2">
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
        <div className={cn('transition-opacity duration-150', switching && 'opacity-70')}>
          <WorkCalendarYearGrid year={gridYear} days={mergedDays} />
        </div>
      ) : (
        <div
          className={cn(
            'flex flex-col gap-5 transition-opacity duration-150',
            switching && 'opacity-70',
          )}
        >
          {/* Блок 1: Переносы рабочих дней парами */}
          <section className="flex flex-col gap-2.5" data-wc-transfers-section>
            <div className="flex items-center justify-between gap-2">
              <NodeLabel label={t.transfersTitle} />
              {canEdit ? (
                <Button type="button" variant="ghost" onClick={onAddTransfer} data-wc-add-transfer>
                  <Plus data-icon="inline-start" />
                  <span>{t.addTransfer}</span>
                </Button>
              ) : null}
            </div>

            {transfers.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
                {t.transfersEmpty}
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {canEdit ? (
                  <div className="grid grid-cols-[10rem_1.5rem_10rem_minmax(0,1fr)_2rem] items-center gap-2 px-0.5 text-label-xs font-medium text-muted-foreground">
                    <span>{t.transferOffLabel}</span>
                    <span />
                    <span>{t.transferWorkLabel}</span>
                    <span>{t.transferCommentPlaceholder}</span>
                    <span />
                  </div>
                ) : null}
                {transfers.map((row) =>
                  canEdit ? (
                    <div
                      key={row.id}
                      className="grid grid-cols-[10rem_1.5rem_10rem_minmax(0,1fr)_2rem] items-center gap-2"
                      data-wc-transfer-row
                    >
                      <DateTimePicker
                        value={isoToLocalDate(row.offDate)}
                        onChange={(dt) => onUpdateTransfer(row.id, { offDate: localDateToIso(dt) })}
                        ariaLabel={t.transferOffLabel}
                        placeholder={t.datePlaceholder}
                        withTime={false}
                        format="full"
                        minDate={minDate}
                        maxDate={maxDate}
                        showQuickOptions={false}
                      />
                      <span className="flex items-center justify-center text-muted-foreground">
                        <ArrowLeftRight className="size-[0.8rem]" />
                      </span>
                      <DateTimePicker
                        value={isoToLocalDate(row.workDate)}
                        onChange={(dt) =>
                          onUpdateTransfer(row.id, { workDate: localDateToIso(dt) })
                        }
                        ariaLabel={t.transferWorkLabel}
                        placeholder={t.datePlaceholder}
                        withTime={false}
                        format="full"
                        minDate={minDate}
                        maxDate={maxDate}
                        showQuickOptions={false}
                      />
                      <Input
                        value={row.name}
                        maxLength={120}
                        placeholder={t.transferCommentPlaceholder}
                        onChange={(e) => onUpdateTransfer(row.id, { name: e.target.value })}
                        className="h-8 shrink-0 text-sm"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t.removeRow}
                        onClick={() => onRemoveTransfer(row.id)}
                        className="text-muted-foreground hover:text-danger"
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  ) : (
                    <div
                      key={row.id}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-card px-3 py-2 text-sm"
                    >
                      {row.offDate ? (
                        <span className="font-mono text-xs font-semibold text-danger tabular-nums">
                          {formatRuDateWithWeekday(row.offDate)}
                        </span>
                      ) : null}
                      {row.offDate && row.workDate ? (
                        <ArrowLeftRight className="size-[0.8rem] text-muted-foreground" />
                      ) : null}
                      {row.workDate ? (
                        <span className="font-mono text-xs font-semibold text-primary tabular-nums">
                          {formatRuDateWithWeekday(row.workDate)}
                        </span>
                      ) : null}
                      {row.name ? (
                        <span className="min-w-0 flex-1 text-muted-foreground">{row.name}</span>
                      ) : null}
                    </div>
                  ),
                )}
              </div>
            )}
          </section>

          {/* Блок 2: Праздничные и дополнительные выходные */}
          <section className="flex flex-col gap-2.5" data-wc-holidays-section>
            <div className="flex items-center justify-between gap-2">
              <NodeLabel label={t.holidaysTitle} />
              {canEdit ? (
                <Button type="button" variant="ghost" onClick={onAddHoliday} data-wc-add-holiday>
                  <Plus data-icon="inline-start" />
                  <span>{t.addHoliday}</span>
                </Button>
              ) : null}
            </div>

            {holidays.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
                {t.holidaysEmpty}
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {holidays.map((row) =>
                  canEdit ? (
                    <div
                      key={row.id}
                      className="grid grid-cols-[10rem_minmax(0,1fr)_7.5rem_2rem] items-center gap-2"
                      data-wc-holiday-row
                    >
                      <DateTimePicker
                        value={isoToLocalDate(row.date)}
                        onChange={(dt) => onUpdateHoliday(row.id, { date: localDateToIso(dt) })}
                        ariaLabel={t.datePlaceholder}
                        placeholder={t.datePlaceholder}
                        withTime={false}
                        format="full"
                        minDate={minDate}
                        maxDate={maxDate}
                        showQuickOptions={false}
                      />
                      <Input
                        value={row.name}
                        maxLength={120}
                        placeholder={t.holidayNamePlaceholder}
                        onChange={(e) => onUpdateHoliday(row.id, { name: e.target.value })}
                        className="h-8 shrink-0 text-sm"
                      />
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground select-none hover:text-foreground">
                        <Checkbox
                          checked={row.recurring}
                          onCheckedChange={(checked) =>
                            onUpdateHoliday(row.id, { recurring: checked === true })
                          }
                        />
                        <span className="whitespace-nowrap">{t.recurringLabel}</span>
                      </label>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t.removeRow}
                        onClick={() => onRemoveHoliday(row.id)}
                        className="text-muted-foreground hover:text-danger"
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  ) : (
                    <div
                      key={row.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-card px-3 py-2 text-sm"
                    >
                      <span className="font-mono text-xs font-semibold text-danger tabular-nums">
                        {formatRuDateWithWeekday(row.date)}
                      </span>
                      <span className="min-w-0 flex-1 text-foreground">
                        {row.name || t.dayOffBadge}
                      </span>
                      {row.recurring ? (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {t.recurringBadge}
                        </span>
                      ) : null}
                    </div>
                  ),
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
