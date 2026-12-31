/* eslint-disable nodus-internal/max-lines-warn -- пикер даты и времени: календарь, годовой блок и время одним примитивом (#1100) */
import { Calendar, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { isValidElement, useMemo, useState, type ReactNode } from 'react';
import { formatWorkCalendarDayLabel, resolveWorkCalendarDay, ui } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { useWorkCalendarYear } from '../calendar/work-calendar-api.js';
import { zonedFormatterFactory } from '../lib/format.js';
import { useIsMobile } from '../lib/use-mobile.js';
import {
  formatDateRu,
  monthGridCells,
  normalizeTimeInput,
  parseTime,
  quickOptionDate,
  type QuickOptionId,
} from './date-time-grid.js';
import { MobileDateTimeSheet } from './mobile-date-time-sheet.js';
import { TimeSelect } from './time-select.js';

// Форматтеры пересоздаются при смене часового пояса в долгоживущей вкладке (W16-30).
const dayMonthFmt = zonedFormatterFactory('ru-RU', { day: 'numeric', month: 'long' });
const monthYearFmt = zonedFormatterFactory('ru-RU', { month: 'long', year: 'numeric' });
const weekdayDayFmt = zonedFormatterFactory('ru-RU', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

const QUICK: { id: QuickOptionId; label: string }[] = [
  { id: 'today', label: ui.common.dateToday },
  { id: 'tomorrow', label: ui.common.dateTomorrow },
  { id: 'endOfWeek', label: ui.common.dateEndOfWeek },
  { id: 'inAWeek', label: ui.common.dateInAWeek },
  { id: 'endOfMonth', label: ui.common.dateEndOfMonth },
];

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** Локальная календарная дата пикера в формате YYYY-MM-DD для сравнения с minDate (#437). */
function localDayIso(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, '0'));
const MINUTE_OPTIONS = Array.from({ length: 12 }, (_, index) => String(index * 5).padStart(2, '0'));

/** Время значения для подписи триггера: НЕ локальный ввод поповера (timeStr),
 *  иначе внешний префилл/повторный монтаж показывали бы дефолтные 17:00. */
function valueTime(value: Date): string {
  return `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`;
}

/**
 * Выбор даты-времени крайнего срока в стиле Nodus (вердикт владельца
 * 15.09.2026: нативный `datetime-local` — «ужас из 2000-х», не в нашем
 * стиле). Модель Битрикс24: триггер-поле → поповер с сеткой месяца,
 * колонкой быстрых вариантов (Сегодня/Завтра/В конце недели/…) и полем
 * времени (дефолт 17:00 — конец рабочего дня). Логика сетки — чистая
 * `date-time-grid.ts` (unit-тесты). Потребитель: экспресс-форма задачи
 * (`shared/tasks`), далее — все формы со сроками.
 */
export function DateTimePicker({
  value,
  onChange,
  ariaLabel,
  placeholder = ui.common.noDeadline,
  children,
  clearLabel,
  alwaysShowClear = false,
  withTime = true,
  format = 'short',
  minDate,
  maxDate,
  showQuickOptions = true,
}: {
  value: Date | null;
  onChange: (value: Date | null) => void;
  ariaLabel: string;
  placeholder?: string;
  /** Свой триггер (поле карточки — чип срока вместо полноширинного поля). */
  children?: ReactNode;
  /** Кнопка очистки внутри поповера (у своего триггера крестика нет). */
  clearLabel?: string;
  /** Показывать кнопку очистки даже при `value === null` (например, «Убрать срок» в массовых действиях, #1970). */
  alwaysShowClear?: boolean;
  /** false — «только дата» (кастомные поля типа «Дата», #431): без поля
   *  времени, значение — локальная полночь выбранного дня. */
  withTime?: boolean;
  /** Подпись триггера «только даты»: short — «12 января» (сроки), full —
   *  «12.01.1990» (даты рождения и приёма: год обязателен, #923). */
  format?: 'short' | 'full';
  /** Нижняя граница выбора дня (`YYYY-MM-DD`, #437): дни раньше неё недоступны. */
  minDate?: string;
  /** Верхняя граница выбора дня (`YYYY-MM-DD`, #1374): дни позже неё недоступны. */
  maxDate?: string;
  /** Показывать ли колонку быстрых сроков на будущее («Завтра / Через неделю», #1374). */
  showQuickOptions?: boolean;
}) {
  const isMobile = useIsMobile();
  // Нормализуем битую дату (`Invalid Date` → `null`), чтобы рендер и `Intl.format` не падали с RangeError (W16-30).
  const validValue = value && !Number.isNaN(value.getTime()) ? value : null;
  const [open, setOpen] = useState(false);
  // «Сейчас» — на момент открытия поповера (подсветка today, быстрые варианты).
  const [now, setNow] = useState(() => new Date());
  const [view, setView] = useState({ year: now.getFullYear(), month: now.getMonth() });
  const [timeStr, setTimeStr] = useState('17:00');
  // Сетка выбора года (клик по «Месяц Год»): по умолчанию выключена, при
  // открытии поповера сбрасывается — сначала всегда календарь месяца.
  const [yearMode, setYearMode] = useState(false);

  // При каждом открытии — вид на месяц значения (или текущий), время значения.
  // Сброс во время рендера по переходу open (канон React, аудит #45).
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      let base = validValue ?? new Date();
      // Если значение не задано, а текущая дата вне `[minDate, maxDate]` (например, выбор даты 2027 года),
      // открываем пикер сразу на границе допустимого диапазона вместо месяца с зачёркнутыми днями.
      if (!validValue) {
        const minDt = minDate ? new Date(`${minDate}T00:00:00`) : null;
        const maxDt = maxDate ? new Date(`${maxDate}T00:00:00`) : null;
        if (minDt && !Number.isNaN(minDt.getTime()) && base < minDt) base = minDt;
        else if (maxDt && !Number.isNaN(maxDt.getTime()) && base > maxDt) base = maxDt;
      }
      setNow(new Date());
      setView({ year: base.getFullYear(), month: base.getMonth() });
      setYearMode(false);
      setTimeStr(
        validValue
          ? `${String(validValue.getHours()).padStart(2, '0')}:${String(validValue.getMinutes()).padStart(2, '0')}`
          : '17:00',
      );
    }
  }

  const cells = useMemo(() => monthGridCells(view.year, view.month), [view]);
  const workCalendar = useWorkCalendarYear(view.year, { enabled: open && !yearMode && !isMobile });
  // Блок из 16 лет (4×4, во всю высоту сетки месяца): клик по году в шапке;
  // стрелки листают блок целиком — до 1980-х два клика с пустой даты.
  const yearBlockStart = Math.floor(view.year / 16) * 16;
  const years = useMemo(
    () => Array.from({ length: 16 }, (_, i) => yearBlockStart + i),
    [yearBlockStart],
  );

  function commit(day: Date) {
    if (!withTime) {
      onChange(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, 0));
      setOpen(false);
      return;
    }
    const time = parseTime(timeStr) ?? { hours: 17, minutes: 0 };
    onChange(new Date(day.getFullYear(), day.getMonth(), day.getDate(), time.hours, time.minutes));
    setOpen(false);
  }

  /** Смена времени в подвале: валидирует диапазон 00:00–23:59 и сразу
   *  обновляет выбранную дату без повторного клика по дню (#1100). */
  function applyTime(rawTimeStr: string) {
    const time = normalizeTimeInput(rawTimeStr);
    if (!time) return;
    setTimeStr(time.formatted);
    if (!withTime || !validValue) return;
    onChange(
      new Date(
        validValue.getFullYear(),
        validValue.getMonth(),
        validValue.getDate(),
        time.hours,
        time.minutes,
      ),
    );
  }

  const currentMinute = timeStr.slice(3, 5);
  // Минуты, не кратные 5 (например, пришедшие из БД), подмешиваем в список, чтобы Select не пустовал.
  const minuteOptions = MINUTE_OPTIONS.includes(currentMinute)
    ? MINUTE_OPTIONS
    : [...MINUTE_OPTIONS, currentMinute].sort();

  function shiftMonth(delta: number) {
    setView((v) => {
      const next = new Date(v.year, v.month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  }

  /** Стрелки в режиме года листают блок из 16 лет. */
  function shiftYearBlock(delta: number) {
    setView((v) => ({ ...v, year: v.year + delta }));
  }

  // Не перезаписываем собственный `aria-label` кастомного триггера,
  // но если его нет — прокидываем обязательный `ariaLabel` пикера.
  const childHasAriaLabel =
    isValidElement<{ 'aria-label'?: string }>(children) && Boolean(children.props['aria-label']);

  const defaultTrigger = (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={isMobile ? () => setOpen(true) : undefined}
      className={cn(
        'flex w-full items-center gap-2 border border-input bg-transparent text-sm transition-colors hover:bg-accent/40 dark:bg-transparent',
        isMobile ? 'h-11 rounded-xl px-3' : 'h-8 rounded-lg px-2.5',
      )}
    >
      <Calendar className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
      <span
        className={cn('min-w-0 flex-1 truncate text-left', !validValue && 'text-muted-foreground')}
      >
        {validValue
          ? withTime
            ? validValue.getFullYear() !== now.getFullYear()
              ? `${formatDateRu(validValue)}, ${valueTime(validValue)}`
              : `${dayMonthFmt().format(validValue)} ${valueTime(validValue)}`
            : format === 'full' || validValue.getFullYear() !== now.getFullYear()
              ? formatDateRu(validValue)
              : dayMonthFmt().format(validValue)
          : placeholder}
      </span>
      {validValue ? (
        <span
          role="button"
          tabIndex={-1}
          aria-label={ui.filters.reset}
          onClick={(e) => {
            e.stopPropagation();
            onChange(null);
          }}
          className="rounded p-0.5 text-muted-foreground hover:text-foreground"
        >
          <X className="size-3" strokeWidth={1.75} />
        </span>
      ) : null}
    </button>
  );

  if (isMobile) {
    return (
      <>
        {children ? (
          <span
            className="contents"
            onClick={() => setOpen(true)}
            aria-label={!childHasAriaLabel ? ariaLabel : undefined}
          >
            {children}
          </span>
        ) : (
          defaultTrigger
        )}
        <MobileDateTimeSheet
          open={open}
          onOpenChange={setOpen}
          title={ariaLabel || ui.mobile.sheet.pickDateTitle}
          value={validValue}
          now={now}
          view={view}
          yearMode={yearMode}
          onToggleYearMode={() => setYearMode((mode) => !mode)}
          yearBlockStart={yearBlockStart}
          years={years}
          cells={cells}
          withTime={withTime}
          timeStr={timeStr}
          minuteOptions={minuteOptions}
          minDate={minDate}
          maxDate={maxDate}
          showQuickOptions={showQuickOptions}
          clearLabel={clearLabel}
          alwaysShowClear={alwaysShowClear}
          onShiftMonth={shiftMonth}
          onShiftYearBlock={shiftYearBlock}
          onPickYear={(year) => {
            setView((v) => ({ ...v, year }));
            setYearMode(false);
          }}
          onCommitDay={commit}
          onApplyTime={applyTime}
          onClear={() => onChange(null)}
        />
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild aria-label={children && !childHasAriaLabel ? ariaLabel : undefined}>
        {children ?? defaultTrigger}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-3">
        <div className="flex gap-3">
          <div className="w-60 shrink-0">
            <div className="flex items-center justify-between pb-1.5">
              <button
                type="button"
                onClick={() => (yearMode ? shiftYearBlock(-16) : shiftMonth(-1))}
                aria-label={yearMode ? ui.common.prevYears : ui.common.prevMonth}
                className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <ChevronLeft className="size-4" strokeWidth={1.75} />
              </button>
              <button
                type="button"
                onClick={() => setYearMode((mode) => !mode)}
                aria-expanded={yearMode}
                aria-label={ui.common.pickYear}
                className="rounded-md px-1.5 py-0.5 text-sm font-medium transition-colors first-letter:uppercase hover:bg-accent"
              >
                {yearMode
                  ? `${yearBlockStart} – ${yearBlockStart + 15}`
                  : monthYearFmt().format(new Date(view.year, view.month, 1))}
              </button>
              <button
                type="button"
                onClick={() => (yearMode ? shiftYearBlock(16) : shiftMonth(1))}
                aria-label={yearMode ? ui.common.nextYears : ui.common.nextMonth}
                className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <ChevronRight className="size-4" strokeWidth={1.75} />
              </button>
            </div>
            {yearMode ? (
              <div className="grid h-[13rem] grid-cols-4 grid-rows-4 gap-0.5">
                {years.map((year) => (
                  <button
                    key={year}
                    type="button"
                    onClick={() => {
                      setView((v) => ({ ...v, year }));
                      setYearMode(false);
                    }}
                    className={cn(
                      'flex h-full items-center justify-center rounded-md text-sm tabular-nums transition-colors hover:bg-accent',
                      year === view.year && 'bg-primary text-primary-foreground hover:bg-primary',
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
              <div className="grid grid-cols-7 gap-0.5">
                {ui.common.weekdaysShort.map((d, idx) => (
                  <span
                    key={d}
                    className={cn(
                      'flex h-7 items-center justify-center text-label-sm font-semibold tracking-wide uppercase',
                      idx >= 5 ? 'text-danger' : 'text-muted-foreground',
                    )}
                  >
                    {d}
                  </span>
                ))}
                {cells.map((cell) => {
                  const selected = validValue !== null && sameDay(cell.date, validValue);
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
                        if (!disabledDay) commit(cell.date);
                      }}
                      className={cn(
                        'flex h-7 items-center justify-center rounded-md text-sm tabular-nums transition-colors',
                        disabledDay
                          ? 'cursor-not-allowed text-muted-foreground/30 line-through'
                          : 'hover:bg-accent',
                        !disabledDay &&
                          !cell.inMonth &&
                          (resolved.isDayOff ? 'text-danger/45' : 'text-muted-foreground/50'),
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
                        selected && 'bg-primary text-primary-foreground hover:bg-primary',
                      )}
                    >
                      {cell.date.getDate()}
                    </button>
                  );
                })}
              </div>
            )}
            {withTime ? (
              // Время — двумя списками с колесом и валидируемой вставкой (#1100).
              <div
                className="mt-2 flex items-center gap-2"
                onPaste={(event) => {
                  const normalized = normalizeTimeInput(event.clipboardData.getData('text'));
                  if (!normalized) return;
                  event.preventDefault();
                  applyTime(normalized.formatted);
                }}
              >
                <span className="text-xs font-medium text-muted-foreground">
                  {ui.common.timeLabel}
                </span>
                <TimeSelect
                  value={timeStr.slice(0, 2)}
                  options={HOUR_OPTIONS}
                  label={`${ui.common.timeLabel}: ${ui.absences.hoursLabel}`}
                  onChange={(hours) => applyTime(`${hours}:${timeStr.slice(3, 5)}`)}
                />
                <span className="text-muted-foreground">:</span>
                <TimeSelect
                  value={currentMinute}
                  options={minuteOptions}
                  label={`${ui.common.timeLabel}: ${ui.absences.minutesLabel}`}
                  onChange={(minutes) => applyTime(`${timeStr.slice(0, 2)}:${minutes}`)}
                />
              </div>
            ) : null}
            {/* При скрытых быстрых вариантах кнопка очистки остаётся доступной под календарём (W16-30, #1970). */}
            {!showQuickOptions && clearLabel && (validValue || alwaysShowClear) ? (
              <button
                type="button"
                onClick={() => {
                  onChange(null);
                  setOpen(false);
                }}
                className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <X className="size-3.5" strokeWidth={1.75} />
                {clearLabel}
              </button>
            ) : null}
          </div>
          {showQuickOptions ? (
            <div className="flex w-44 shrink-0 flex-col gap-1 border-l border-border pl-3">
              {QUICK.map((q) => {
                const date = quickOptionDate(q.id, now);
                const iso = localDayIso(date);
                const disabledDay =
                  (minDate !== undefined && iso < minDate) ||
                  (maxDate !== undefined && iso > maxDate);
                return (
                  <button
                    key={q.id}
                    type="button"
                    disabled={disabledDay}
                    onClick={() => {
                      if (!disabledDay) commit(date);
                    }}
                    className={cn(
                      'rounded-lg px-2 py-1.5 text-left transition-colors',
                      disabledDay ? 'cursor-default opacity-40' : 'hover:bg-accent',
                    )}
                  >
                    <span className="block text-sm">{q.label}</span>
                    <span className="block text-label text-muted-foreground first-letter:uppercase">
                      {weekdayDayFmt().format(date)}
                    </span>
                  </button>
                );
              })}
              {clearLabel && (validValue || alwaysShowClear) ? (
                <button
                  type="button"
                  onClick={() => {
                    onChange(null);
                    setOpen(false);
                  }}
                  className="mt-auto flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <X className="size-3.5" strokeWidth={1.75} />
                  {clearLabel}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
