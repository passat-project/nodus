import { Calendar } from 'lucide-react';
import type { ClipboardEvent, ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { MAX_TIME_ENTRY_MINUTES } from '../lib/minutes.js';
import { formatDateRu, localDateStr, parseIsoDate } from '../ui/date-time-grid.js';
import { DateTimePicker } from '../ui/date-time-picker.js';

/** Черновик ручной записи времени (парящая карточка «Учёт времени», окно перехода, мобильный; #1374). */
export interface TimeEntryDraft {
  /** Часы (строка цифр 0–24). */
  hours: string;
  /** Минуты (строка цифр 0–59). */
  minutes: string;
  /** Комментарий к трудозатратам. */
  comment: string;
  /** Календарная дата работы `YYYY-MM-DD`; пустая строка означает «сегодня». */
  date: string;
}

/** Пустой черновик ручной записи времени (дата — сегодня по умолчанию). */
export const EMPTY_TIME_ENTRY: TimeEntryDraft = {
  hours: '',
  minutes: '',
  comment: '',
  date: '',
};

/** Создаёт черновик для редактирования или предзаполнения записи времени (#1374). */
export function createTimeEntryDraft(initial?: {
  minutes?: number;
  date?: string;
  comment?: string | null;
}): TimeEntryDraft {
  if (!initial) return { ...EMPTY_TIME_ENTRY };
  const total = initial.minutes ?? 0;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return {
    hours: h > 0 ? String(h) : '',
    minutes: m > 0 ? String(m) : '',
    comment: initial.comment ?? '',
    date: initial.date ?? '',
  };
}

/** Есть ли непустой ввод в часах или минутах. */
export function timeEntryHasInput(draft: TimeEntryDraft): boolean {
  return draft.hours.trim().length > 0 || draft.minutes.trim().length > 0;
}

/** Разбирает часы и минуты черновика в минуты `1..1440` либо причину отказа. */
function parseDraftMinutes(
  draft: TimeEntryDraft,
): { ok: true; minutes: number } | { ok: false; reason: 'empty' | 'format' | 'limit' } {
  const rawH = draft.hours.trim();
  const rawM = draft.minutes.trim();
  if (!rawH && !rawM) return { ok: false, reason: 'empty' };
  if ((rawH && !/^\d+$/.test(rawH)) || (rawM && !/^\d+$/.test(rawM))) {
    return { ok: false, reason: 'format' };
  }
  const h = rawH ? Number(rawH) : 0;
  const m = rawM ? Number(rawM) : 0;
  if (!Number.isInteger(h) || !Number.isInteger(m) || m > 59) {
    return { ok: false, reason: 'format' };
  }
  const total = h * 60 + m;
  if (total < 1) return { ok: false, reason: 'format' };
  if (total > MAX_TIME_ENTRY_MINUTES) return { ok: false, reason: 'limit' };
  return { ok: true, minutes: total };
}

/** Возвращает фактическую дату черновика (`YYYY-MM-DD`, пустая → сегодня). */
export function resolveDraftDate(draft: TimeEntryDraft, now: Date = new Date()): string {
  return draft.date.trim() || localDateStr(now);
}

/** Тело записи времени из черновика: минуты 1..1440 и дата ISO (не в будущем). */
export function timeEntryBody(
  draft: TimeEntryDraft,
  now: Date = new Date(),
): { minutes: number; date: string; comment?: string } | null {
  const parsed = parseDraftMinutes(draft);
  if (!parsed.ok) return null;
  const today = localDateStr(now);
  const date = resolveDraftDate(draft, now);
  if (!parseIsoDate(date) || date > today) return null;
  return {
    minutes: parsed.minutes,
    date,
    ...(draft.comment.trim() ? { comment: draft.comment.trim() } : {}),
  };
}

/**
 * Причина, по которой непустой ввод не станет записью времени (#866, #1374):
 * `format` — неверные числа/минуты > 59, `limit` — больше 24 часов,
 * `future` — дата позже сегодня, `null` — пусто или валидно.
 */
export function timeEntryError(
  draft: TimeEntryDraft,
  now: Date = new Date(),
): 'format' | 'limit' | 'future' | null {
  const today = localDateStr(now);
  const date = resolveDraftDate(draft, now);
  if (!parseIsoDate(date)) return 'format';
  if (date > today) return 'future';
  if (!timeEntryHasInput(draft)) return null;
  const parsed = parseDraftMinutes(draft);
  if (parsed.ok) return null;
  return parsed.reason === 'limit' ? 'limit' : 'format';
}

/** Пользовательское сообщение об ошибке для непустого ввода или будущей даты (#1374). */
export function timeEntryErrorMessage(
  draft: TimeEntryDraft,
  now: Date = new Date(),
): string | null {
  const err = timeEntryError(draft, now);
  if (!err) return null;
  if (err === 'future') return ui.tasks.timeFutureDate;
  if (err === 'limit') return ui.tasks.minutesOverLimit;
  return ui.tasks.timeInvalidHoursMinutes;
}

/** Оставляет в числовом поле только цифры (до 2 знаков). */
function sanitizeDigits(raw: string): string {
  return raw.replace(/\D+/g, '').slice(0, 2);
}

/**
 * Поля ручной записи времени (#380, #1374):
 * календарь с сегодняшней датой по умолчанию (`maxDate = сегодня`),
 * два чистых числовых поля «Часы» (`ч`) и «Минуты» (`м`) без лишних попапов,
 * поле комментария и опциональная кнопка действия справа (`layout="inline"`).
 */
export function TimeEntryFields({
  value,
  onChange,
  disabled,
  autoFocus,
  error,
  layout = 'stacked',
  action,
}: {
  value: TimeEntryDraft;
  onChange: (next: TimeEntryDraft) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Причина, по которой непустой ввод не станет записью (i18n-строка). */
  error?: string | null;
  /** `inline` — одна строка с комментарием и кнопкой (парящая карточка); `stacked` — две строки. */
  layout?: 'inline' | 'stacked';
  /** Опциональная кнопка отправки справа в той же строке (для `layout="inline"`). */
  action?: ReactNode;
}) {
  const todayIso = localDateStr(new Date());
  const effectiveDateIso = value.date || todayIso;
  const selectedDate = parseIsoDate(effectiveDateIso) ?? new Date();

  /** Поддержка вставки `1:30` / `2:15` прямо в поле часов. */
  function handleHoursPaste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData('text').trim();
    const match = /^(\d{1,2}):(\d{1,2})$/.exec(text);
    if (!match) return;
    event.preventDefault();
    onChange({
      ...value,
      hours: sanitizeDigits(match[1] ?? ''),
      minutes: sanitizeDigits(match[2] ?? ''),
    });
  }

  const dateControl = (
    <DateTimePicker
      value={selectedDate}
      onChange={(next) => onChange({ ...value, date: next ? localDateStr(next) : '' })}
      ariaLabel={ui.tasks.timeDateLabel}
      withTime={false}
      format="full"
      maxDate={todayIso}
      showQuickOptions={false}
    >
      <button
        type="button"
        disabled={disabled}
        aria-label={ui.tasks.timeDateLabel}
        className={cn(
          'inline-flex h-8 w-[6.5rem] shrink-0 items-center gap-1.5 rounded-lg border border-input bg-transparent px-2 font-mono text-label-sm tabular-nums transition-colors hover:bg-accent/40 disabled:opacity-50',
          error === ui.tasks.timeFutureDate && 'border-danger',
        )}
      >
        <Calendar className="size-[0.8rem] shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <span className="whitespace-nowrap">{formatDateRu(selectedDate)}</span>
      </button>
    </DateTimePicker>
  );

  const hoursControl = (
    <div className="relative w-[3.1rem] shrink-0">
      <Input
        autoFocus={autoFocus}
        type="text"
        inputMode="numeric"
        value={value.hours}
        disabled={disabled}
        onPaste={handleHoursPaste}
        onChange={(e) => onChange({ ...value, hours: sanitizeDigits(e.target.value) })}
        placeholder="0"
        aria-label={ui.tasks.timeHoursLabel}
        aria-invalid={error ? true : undefined}
        className={cn(
          'h-8 pr-5 pl-2 font-mono text-sm tabular-nums',
          error && error !== ui.tasks.timeFutureDate && 'border-danger',
        )}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-xs text-muted-foreground"
      >
        {ui.tasks.hoursShort}
      </span>
    </div>
  );

  const minutesControl = (
    <div className="relative w-[3.1rem] shrink-0">
      <Input
        type="text"
        inputMode="numeric"
        value={value.minutes}
        disabled={disabled}
        onChange={(e) => onChange({ ...value, minutes: sanitizeDigits(e.target.value) })}
        placeholder="00"
        aria-label={ui.tasks.timeMinutesLabel}
        aria-invalid={error ? true : undefined}
        className={cn(
          'h-8 pr-5 pl-2 font-mono text-sm tabular-nums',
          error && error !== ui.tasks.timeFutureDate && 'border-danger',
        )}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-xs text-muted-foreground"
      >
        {ui.tasks.minutesShort}
      </span>
    </div>
  );

  const commentControl = (
    <Input
      value={value.comment}
      disabled={disabled}
      onChange={(e) => onChange({ ...value, comment: e.target.value })}
      placeholder={ui.tasks.timeComment}
      aria-label={ui.tasks.timeComment}
      className={cn('h-8 text-sm', layout === 'inline' && 'min-w-[8rem] flex-1')}
    />
  );

  if (layout === 'inline') {
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5 @min-[480px]:gap-2">
          {dateControl}
          {hoursControl}
          {minutesControl}
          {commentControl}
          {action}
        </div>
        {error ? (
          <p className="text-xs text-danger" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          {dateControl}
          {hoursControl}
          {minutesControl}
        </div>
        {error ? (
          <p className="text-xs text-danger" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      {commentControl}
    </div>
  );
}
