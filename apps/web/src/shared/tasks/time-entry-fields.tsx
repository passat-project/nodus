import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { durationErrorMessage } from '../lib/duration-analysis.js';
import { MAX_TIME_ENTRY_MINUTES, parseDurationDetailed } from '../lib/minutes.js';
import { DurationDraftInput } from '../ui/duration-draft-input.js';

/** Черновик ручной записи времени (окно перехода и «Внести время»). */
export interface TimeEntryDraft {
  /** Ввод длительности в деловой форме: «1ч 30м», «45м», «1:30», «1,5ч». */
  amount: string;
  comment: string;
  /** 0 — сегодня, 1 — вчера (канон ручного учёта, #311). */
  daysAgo: number;
}

/** Пустой черновик ручной записи времени. */
export const EMPTY_TIME_ENTRY: TimeEntryDraft = { amount: '', comment: '', daysAgo: 0 };

/** Тело записи времени из черновика: минуты 1..1440 и дата ISO. */
export function timeEntryBody(
  draft: TimeEntryDraft,
): { minutes: number; date: string; comment?: string } | null {
  const parsed = parseDurationDetailed(draft.amount, { maxMinutes: MAX_TIME_ENTRY_MINUTES });
  if (!parsed.ok) return null;
  const d = new Date();
  d.setDate(d.getDate() - draft.daysAgo);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return {
    minutes: parsed.minutes,
    date,
    ...(draft.comment.trim() ? { comment: draft.comment.trim() } : {}),
  };
}

/**
 * Почему непустой ввод не станет записью времени (#866, AUD-009):
 * `format` — не распознан, `limit` — больше 24 часов за одну запись,
 * null — поле пустое или ввод валиден.
 */
export function timeEntryError(draft: TimeEntryDraft): 'format' | 'limit' | null {
  if (!draft.amount.trim()) return null;
  const parsed = parseDurationDetailed(draft.amount, { maxMinutes: MAX_TIME_ENTRY_MINUTES });
  if (parsed.ok) return null;
  return parsed.reason === 'over_limit' ? 'limit' : 'format';
}

/**
 * Возвращает точное пользовательское сообщение об ошибке для непустого ввода
 * ручной записи времени или `null`, если строка пуста либо валидна (#1265).
 */
export function timeEntryErrorMessage(draft: TimeEntryDraft): string | null {
  if (!draft.amount.trim()) return null;
  const parsed = parseDurationDetailed(draft.amount, { maxMinutes: MAX_TIME_ENTRY_MINUTES });
  if (parsed.ok || parsed.reason === 'empty') return null;
  return durationErrorMessage(parsed.reason, MAX_TIME_ENTRY_MINUTES);
}

/**
 * Поля ручной записи времени (#380, #1265): умное поле суммы «1ч 30м» с подсказками
 * и пресетами, выбор дня «Сегодня/Вчера», комментарий. Вынесены из учёта времени
 * карточки — окно перехода и поповер «Затрачено» показывают одну форму.
 */
export function TimeEntryFields({
  value,
  onChange,
  disabled,
  autoFocus,
  amountAriaLabel = ui.tasks.timeAdd,
  error,
}: {
  value: TimeEntryDraft;
  onChange: (next: TimeEntryDraft) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  amountAriaLabel?: string;
  /** Причина, по которой непустой ввод не станет записью (i18n-строка). */
  error?: string | null;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <DurationDraftInput
            autoFocus={autoFocus}
            value={value.amount}
            disabled={disabled}
            maxMinutes={MAX_TIME_ENTRY_MINUTES}
            onChange={(amount) => onChange({ ...value, amount })}
            placeholder={ui.tasks.timeMinutesPlaceholder}
            ariaLabel={amountAriaLabel}
            invalid={Boolean(error)}
            className="h-8 w-28"
          />
          {[ui.tasks.timeToday, ui.tasks.timeYesterday].map((label, i) => (
            <button
              key={label}
              type="button"
              disabled={disabled}
              onClick={() => onChange({ ...value, daysAgo: i })}
              aria-pressed={value.daysAgo === i}
              className={cn(
                'h-8 rounded-md px-2.5 text-sm transition-colors',
                value.daysAgo === i
                  ? 'bg-accent text-foreground'
                  : 'text-muted-foreground hover:bg-accent/50',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {error ? (
          <p className="text-xs text-danger" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <Input
        value={value.comment}
        disabled={disabled}
        onChange={(e) => onChange({ ...value, comment: e.target.value })}
        placeholder={ui.tasks.timeComment}
        aria-label={ui.tasks.timeComment}
        className="h-8 text-sm"
      />
    </div>
  );
}
