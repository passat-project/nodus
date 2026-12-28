import { Calendar } from 'lucide-react';
import { useState, type ClipboardEvent, type ReactNode } from 'react';
import {
  companyDate,
  DEFAULT_COMPANY_TIMEZONE,
  TIME_ENTRY_COMMENT_MAX,
  ui,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../auth-store.js';
import { formatDateRu, localDateStr, parseIsoDate } from '../ui/date-time-grid.js';
import { DateTimePicker } from '../ui/date-time-picker.js';
import type { TimeEntryDraft } from './time-entry-model.js';

export {
  createTimeEntryDraft,
  EMPTY_TIME_ENTRY,
  resolveCompanyTimeZone,
  resolveDraftDate,
  timeEntryBody,
  timeEntryError,
  timeEntryErrorMessage,
  timeEntryHasInput,
  type TimeEntryDraft,
  type TimeEntryError,
} from './time-entry-model.js';

/** Порог длины комментария, с которого показываем компактный счётчик символов. */
const COMMENT_COUNTER_THRESHOLD = 450;

/** Оставляет в числовом поле только цифры (до 2 знаков). */
function sanitizeDigits(raw: string): string {
  return raw.replace(/\D+/g, '').slice(0, 2);
}

/**
 * Поля ручной записи времени (#380, #1374, #1967):
 * календарь с сегодняшней датой по часовому поясу компании (`maxDate = companyDate(now)`),
 * два чистых числовых поля «Часы» (`ч`) и «Минуты» (`м`) без лишних попапов,
 * поле комментария (лимит 500 символов + инлайн-подсказка) и опциональная кнопка действия справа.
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
  /** Причина, по которой ввод не станет записью (i18n-строка). */
  error?: string | null;
  /** `inline` — одна строка с комментарием и кнопкой (парящая карточка); `stacked` — две строки. */
  layout?: 'inline' | 'stacked';
  /** Опциональная кнопка отправки справа в той же строке (для `layout="inline"`). */
  action?: ReactNode;
}) {
  const companyTimezone = useAuthStore(
    (s) => s.user?.companyTimezone?.trim() || DEFAULT_COMPANY_TIMEZONE,
  );
  // Дата «сегодня» и верхняя граница календаря считаются строго в часовом поясе компании (#1967).
  const todayIso = companyDate(new Date(), companyTimezone);
  const effectiveDateIso = value.date || todayIso;
  const selectedDate = parseIsoDate(effectiveDateIso) ?? parseIsoDate(todayIso) ?? new Date();
  const [commentLimitHit, setCommentLimitHit] = useState(false);
  // Сбрасываем индикатор превышения лимита при программной очистке/изменении комментария (напр. после сабмита, #1967).
  const [prevComment, setPrevComment] = useState(value.comment);
  if (prevComment !== value.comment) {
    setPrevComment(value.comment);
    if (commentLimitHit && value.comment.length < TIME_ENTRY_COMMENT_MAX) {
      setCommentLimitHit(false);
    }
  }

  const isDateError = error === ui.tasks.timeFutureDate;
  const isCommentError =
    error === ui.tasks.timeCommentTooLong || value.comment.trim().length > TIME_ENTRY_COMMENT_MAX;
  const isDurationError = Boolean(error && !isDateError && !isCommentError);
  const showCommentLimitHint =
    !isCommentError && (commentLimitHit || value.comment.length >= TIME_ENTRY_COMMENT_MAX);
  const showCommentCounter =
    !isCommentError && !showCommentLimitHint && value.comment.length >= COMMENT_COUNTER_THRESHOLD;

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

  /** Фиксирует попытку вставить комментарий длиннее лимита (500 символов) для показа подсказки у поля. */
  function handleCommentPaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData('text');
    const target = event.currentTarget;
    const selStart = target.selectionStart ?? value.comment.length;
    const selEnd = target.selectionEnd ?? value.comment.length;
    const nextLength = value.comment.length - (selEnd - selStart) + pasted.length;
    if (nextLength > TIME_ENTRY_COMMENT_MAX) {
      setCommentLimitHit(true);
    }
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
          isDateError && 'border-danger',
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
        aria-invalid={isDurationError ? true : undefined}
        className={cn(
          'h-8 pr-5 pl-2 font-mono text-sm tabular-nums',
          isDurationError && 'border-danger',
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
        aria-invalid={isDurationError ? true : undefined}
        className={cn(
          'h-8 pr-5 pl-2 font-mono text-sm tabular-nums',
          isDurationError && 'border-danger',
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
      maxLength={TIME_ENTRY_COMMENT_MAX}
      onPaste={handleCommentPaste}
      onChange={(e) => {
        const nextComment = e.target.value;
        if (commentLimitHit && nextComment.length < TIME_ENTRY_COMMENT_MAX) {
          setCommentLimitHit(false);
        }
        onChange({ ...value, comment: nextComment });
      }}
      placeholder={ui.tasks.timeComment}
      aria-label={ui.tasks.timeComment}
      aria-invalid={isCommentError ? true : undefined}
      className={cn(
        'h-8 text-sm',
        layout === 'inline' && 'min-w-[8rem] flex-1',
        isCommentError && 'border-danger',
      )}
    />
  );

  const commentHintLine = showCommentLimitHint ? (
    <p className="text-xs text-muted-foreground" role="status">
      <span className="font-mono tabular-nums">
        {value.comment.length}/{TIME_ENTRY_COMMENT_MAX}
      </span>
      {' · '}
      {ui.tasks.timeCommentTooLong}
    </p>
  ) : showCommentCounter ? (
    <p className="font-mono text-xs text-muted-foreground tabular-nums">
      {value.comment.length}/{TIME_ENTRY_COMMENT_MAX}
    </p>
  ) : null;

  const feedbackLine = error ? (
    <p className="text-xs text-danger" role="alert">
      {error}
    </p>
  ) : (
    commentHintLine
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
        {feedbackLine}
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
        {error && !isCommentError ? (
          <p className="text-xs text-danger" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        {commentControl}
        {isCommentError ? (
          <p className="text-xs text-danger" role="alert">
            {error ?? ui.tasks.timeCommentTooLong}
          </p>
        ) : (
          commentHintLine
        )}
      </div>
    </div>
  );
}
