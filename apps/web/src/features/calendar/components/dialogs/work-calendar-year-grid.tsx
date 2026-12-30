import { useMemo } from 'react';
import {
  formatWorkCalendarDayLabel,
  indexWorkCalendar,
  resolveWorkCalendarDay,
  ui,
  type WorkCalendarDay,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

const t = ui.calendar.workCalendar;

/** Индексы 12 месяцев календарного года (0..11). */
const MONTHS = Array.from({ length: 12 }, (_, idx) => idx);

/** Форматирует число в двухзначную строку с ведущим нулём. */
const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Строит массив слотов месяца (ведущие пустые ячейки + числа месяца) с началом недели в понедельник. */
function buildMonthCells(year: number, monthIndex: number): (string | null)[] {
  const firstDow = (new Date(Date.UTC(year, monthIndex, 1)).getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const cells: (string | null)[] = Array.from({ length: firstDow }, () => null);
  const ym = `${year}-${pad2(monthIndex + 1)}`;
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push(`${ym}-${pad2(day)}`);
  }
  return cells;
}

/**
 * Обзорная годовая сетка 12 месяцев для окна «Настройки календаря → Производственный календарь» (#2061).
 * Показывает обычные выходные (сб/вс), праздничные/перенесённые выходные красным и рабочие субботы
 * с подсказкой причины при наведении.
 */
export function WorkCalendarYearGrid({
  year,
  days,
}: {
  year: number;
  days: readonly WorkCalendarDay[];
}) {
  const map = useMemo(() => indexWorkCalendar(days), [days]);

  return (
    <div className="flex flex-col gap-4" data-work-calendar-year-grid>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-danger/15 ring-1 ring-danger/40 ring-inset" />
          <span>{t.legendHoliday}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="font-semibold text-danger">{ui.common.weekdaysShort[5]}</span>
          <span>{t.legendWeekend}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-primary/15 ring-1 ring-primary/40 ring-inset" />
          <span>{t.legendWorkday}</span>
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {MONTHS.map((monthIndex) => {
          const monthName = ui.reports.filters.monthsFull[monthIndex] ?? '';
          const cells = buildMonthCells(year, monthIndex);
          return (
            <div
              key={monthIndex}
              className="rounded-xl border border-border/80 bg-card p-3"
              data-work-calendar-month={monthIndex + 1}
            >
              <div className="mb-2 text-xs font-semibold text-foreground">{monthName}</div>
              <div className="grid grid-cols-7 gap-0.5 text-center">
                {ui.common.weekdaysShort.map((weekday, idx) => (
                  <span
                    key={weekday}
                    className={cn(
                      'pb-1 text-label-xs font-medium uppercase',
                      idx >= 5 ? 'text-danger' : 'text-muted-foreground',
                    )}
                  >
                    {weekday}
                  </span>
                ))}
                {cells.map((isoDate, idx) => {
                  if (!isoDate) return <span key={`e-${idx}`} className="h-6" />;
                  const resolved = resolveWorkCalendarDay(isoDate, map);
                  const note = formatWorkCalendarDayLabel(resolved.override);
                  return (
                    <span
                      key={isoDate}
                      title={note ?? undefined}
                      data-wc-day={isoDate}
                      data-wc-state={
                        resolved.isHolidayOverride
                          ? 'holiday'
                          : resolved.isWorkdayOverride
                            ? 'workday'
                            : resolved.isDayOff
                              ? 'weekend'
                              : 'normal'
                      }
                      className={cn(
                        'inline-flex h-6 items-center justify-center rounded-md optical-center text-xs tabular-nums',
                        resolved.isHolidayOverride &&
                          'bg-danger/15 font-semibold text-danger ring-1 ring-danger/35 ring-inset',
                        !resolved.isHolidayOverride &&
                          resolved.isWorkdayOverride &&
                          'bg-primary/12 font-semibold text-primary ring-1 ring-primary/35 ring-inset',
                        !resolved.isHolidayOverride &&
                          !resolved.isWorkdayOverride &&
                          resolved.isDayOff &&
                          'text-danger',
                        !resolved.isHolidayOverride &&
                          !resolved.isWorkdayOverride &&
                          !resolved.isDayOff &&
                          'text-foreground',
                      )}
                    >
                      {Number(isoDate.slice(8, 10))}
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <p className="text-xs text-muted-foreground">{t.gridClickHint}</p>
    </div>
  );
}
