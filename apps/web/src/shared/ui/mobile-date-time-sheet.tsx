import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { formatWorkCalendarDayLabel, resolveWorkCalendarDay, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { useWorkCalendarYear } from '../calendar/work-calendar-api.js';
import { AdaptiveSheet } from './adaptive-sheet.js';
import { quickOptionDate, type DayCell, type QuickOptionId } from './date-time-grid.js';
import { TimeSelect } from './time-select.js';

const monthYearFmt = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric' });

const QUICK_OPTIONS: readonly { id: QuickOptionId; label: string }[] = [
  { id: 'today', label: ui.common.dateToday },
  { id: 'tomorrow', label: ui.common.dateTomorrow },
  { id: 'endOfWeek', label: ui.common.dateEndOfWeek },
  { id: 'inAWeek', label: ui.common.dateInAWeek },
  { id: 'endOfMonth', label: ui.common.dateEndOfMonth },
];

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, '0'));

/** Сравнивает две даты по календарному дню. */
function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** Локальная календарная дата в формате YYYY-MM-DD для проверки minDate. */
function localDayIso(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export interface MobileDateTimeSheetProps {
  /** Открыта ли шторка выбора даты. */
  open: boolean;
  /** Закрытие / открытие шторки. */
  onOpenChange: (open: boolean) => void;
  /** Заголовок шторки (название поля). */
  title: string;
  /** Текущее выбранное значение даты. */
  value: Date | null;
  /** Момент «сейчас» на момент открытия. */
  now: Date;
  /** Отображаемый год и месяц. */
  view: { year: number; month: number };
  /** Режим выбора года (4×4). */
  yearMode: boolean;
  /** Переключить режим выбора года. */
  onToggleYearMode: () => void;
  /** Начало блока из 16 лет. */
  yearBlockStart: number;
  /** Список лет в текущем блоке. */
  years: readonly number[];
  /** Ячейки календарной сетки месяца. */
  cells: readonly DayCell[];
  /** Нужно ли выбирать время. */
  withTime: boolean;
  /** Строка времени HH:mm. */
  timeStr: string;
  /** Доступные минуты для селекта. */
  minuteOptions: readonly string[];
  /** Нижняя граница выбора дня (`YYYY-MM-DD`). */
  minDate?: string;
  /** Верхняя граница выбора дня (`YYYY-MM-DD`, #1374). */
  maxDate?: string;
  /** Показывать ли быстрые чипы будущих дат (#1374). */
  showQuickOptions?: boolean;
  /** Подпись кнопки очистки (если нужно очищать внутри шторки). */
  clearLabel?: string;
  /** Показывать кнопку очистки даже при `value === null` (массовое снятие срока, #1970). */
  alwaysShowClear?: boolean;
  /** Сдвиг месяца. */
  onShiftMonth: (delta: number) => void;
  /** Сдвиг блока лет. */
  onShiftYearBlock: (delta: number) => void;
  /** Выбор конкретного года. */
  onPickYear: (year: number) => void;
  /** Подтверждение выбора дня. */
  onCommitDay: (day: Date) => void;
  /** Изменение времени. */
  onApplyTime: (rawTimeStr: string) => void;
  /** Очистка даты. */
  onClear: () => void;
}

/**
 * Полноширинная мобильная шторка выбора даты и времени (`< 768px`, #1283):
 * заменяет широкий десктопный поповер (460px) на одноколоночный Bottom Sheet
 * с горизонтальной лентой быстрых вариантов, крупной сеткой месяца (40px)
 * и блоком времени в нижней части.
 */
export function MobileDateTimeSheet({
  open,
  onOpenChange,
  title,
  value,
  now,
  view,
  yearMode,
  onToggleYearMode,
  yearBlockStart,
  years,
  cells,
  withTime,
  timeStr,
  minuteOptions,
  minDate,
  maxDate,
  showQuickOptions = true,
  clearLabel,
  alwaysShowClear = false,
  onShiftMonth,
  onShiftYearBlock,
  onPickYear,
  onCommitDay,
  onApplyTime,
  onClear,
}: MobileDateTimeSheetProps) {
  const workCalendar = useWorkCalendarYear(view.year, { enabled: open && !yearMode });
  const currentMinute = timeStr.slice(3, 5);

  const footer =
    clearLabel && (value || alwaysShowClear) ? (
      <Button
        type="button"
        variant="ghost"
        className="h-11 w-full gap-2 text-muted-foreground hover:text-foreground"
        onClick={() => {
          onClear();
          onOpenChange(false);
        }}
      >
        <X className="size-4" strokeWidth={1.75} />
        {clearLabel}
      </Button>
    ) : undefined;

  return (
    <AdaptiveSheet open={open} onOpenChange={onOpenChange} title={title} footer={footer}>
      <div className="flex flex-col gap-3 py-3">
        {/* Быстрые варианты даты — одна непереносимая полоса чипов без обрезки */}
        {showQuickOptions ? (
          <div
            data-no-scrollbar
            className="flex flex-nowrap items-center gap-2 overflow-x-auto px-4 pb-1"
          >
            {QUICK_OPTIONS.map((item) => {
              const date = quickOptionDate(item.id, now);
              const iso = localDayIso(date);
              const disabledDay =
                (minDate !== undefined && iso < minDate) ||
                (maxDate !== undefined && iso > maxDate);
              const selected = value !== null && sameDay(date, value);
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={disabledDay}
                  onClick={() => {
                    if (!disabledDay) onCommitDay(date);
                  }}
                  className={cn(
                    'h-9 shrink-0 rounded-full border px-3 text-xs font-medium whitespace-nowrap transition-colors',
                    disabledDay && 'cursor-default opacity-40',
                    selected
                      ? 'border-primary/40 bg-primary/12 text-primary'
                      : 'border-border bg-muted/40 text-foreground active:bg-accent',
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        ) : null}

        {/* Календарь на всю ширину шторки с крупными ячейками под палец */}
        <div className="px-4">
          <div className="flex items-center justify-between pb-2">
            <button
              type="button"
              onClick={() => (yearMode ? onShiftYearBlock(-16) : onShiftMonth(-1))}
              aria-label={yearMode ? ui.common.prevYears : ui.common.prevMonth}
              className="flex size-10 items-center justify-center rounded-lg text-muted-foreground active:bg-accent active:text-foreground"
            >
              <ChevronLeft className="size-5" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              onClick={onToggleYearMode}
              aria-expanded={yearMode}
              aria-label={ui.common.pickYear}
              className="rounded-lg px-3 py-1.5 text-sm font-semibold text-foreground first-letter:uppercase active:bg-accent"
            >
              {yearMode
                ? `${yearBlockStart} – ${yearBlockStart + 15}`
                : monthYearFmt.format(new Date(view.year, view.month, 1))}
            </button>
            <button
              type="button"
              onClick={() => (yearMode ? onShiftYearBlock(16) : onShiftMonth(1))}
              aria-label={yearMode ? ui.common.nextYears : ui.common.nextMonth}
              className="flex size-10 items-center justify-center rounded-lg text-muted-foreground active:bg-accent active:text-foreground"
            >
              <ChevronRight className="size-5" strokeWidth={1.75} />
            </button>
          </div>

          {yearMode ? (
            <div className="grid grid-cols-4 gap-1.5 py-1">
              {years.map((year) => (
                <button
                  key={year}
                  type="button"
                  onClick={() => onPickYear(year)}
                  className={cn(
                    'flex h-11 items-center justify-center rounded-xl text-sm tabular-nums transition-colors active:bg-accent',
                    year === view.year && 'bg-primary font-medium text-primary-foreground',
                    year === now.getFullYear() &&
                      year !== view.year &&
                      'font-semibold text-primary',
                  )}
                >
                  {year}
                </button>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-7 gap-1">
              {ui.common.weekdaysShort.map((weekday, idx) => (
                <span
                  key={weekday}
                  className={cn(
                    'flex h-8 items-center justify-center text-label-sm font-semibold tracking-wide uppercase',
                    idx >= 5 ? 'text-danger' : 'text-muted-foreground',
                  )}
                >
                  {weekday}
                </span>
              ))}
              {cells.map((cell) => {
                const selected = value !== null && sameDay(cell.date, value);
                const today = sameDay(cell.date, now);
                const iso = localDayIso(cell.date);
                const resolved = resolveWorkCalendarDay(iso, workCalendar.map);
                const dayNote = formatWorkCalendarDayLabel(resolved.override);
                const disabledDay =
                  (minDate !== undefined && iso < minDate) ||
                  (maxDate !== undefined && iso > maxDate);
                return (
                  <button
                    key={cell.date.toISOString()}
                    type="button"
                    disabled={disabledDay}
                    title={dayNote ?? undefined}
                    aria-current={selected ? 'date' : undefined}
                    onClick={() => {
                      if (!disabledDay) onCommitDay(cell.date);
                    }}
                    className={cn(
                      'flex h-10 items-center justify-center rounded-xl text-sm tabular-nums transition-colors',
                      disabledDay ? 'cursor-default text-muted-foreground/30' : 'active:bg-accent',
                      !disabledDay &&
                        !cell.inMonth &&
                        (resolved.isDayOff ? 'text-danger/45' : 'text-muted-foreground/45'),
                      !disabledDay &&
                        cell.inMonth &&
                        resolved.isDayOff &&
                        !selected &&
                        (resolved.isHolidayOverride
                          ? 'bg-danger/12 font-medium text-danger'
                          : 'text-danger'),
                      !disabledDay &&
                        cell.inMonth &&
                        resolved.isWorkdayOverride &&
                        !selected &&
                        'bg-primary/10 font-medium text-primary',
                      !disabledDay && today && !selected && 'font-semibold text-primary',
                      selected && 'bg-primary font-medium text-primary-foreground',
                    )}
                  >
                    {cell.date.getDate()}
                  </button>
                );
              })}
            </div>
          )}

          {withTime ? (
            <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-3">
              <span className="text-sm font-medium text-muted-foreground">
                {ui.common.timeLabel}
              </span>
              <div className="flex items-center gap-2">
                <TimeSelect
                  value={timeStr.slice(0, 2)}
                  options={HOUR_OPTIONS}
                  label={`${ui.common.timeLabel}: ${ui.absences.hoursLabel}`}
                  onChange={(hours) => onApplyTime(`${hours}:${timeStr.slice(3, 5)}`)}
                />
                <span className="text-muted-foreground">:</span>
                <TimeSelect
                  value={currentMinute}
                  options={minuteOptions}
                  label={`${ui.common.timeLabel}: ${ui.absences.minutesLabel}`}
                  onChange={(minutes) => onApplyTime(`${timeStr.slice(0, 2)}:${minutes}`)}
                />
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </AdaptiveSheet>
  );
}
