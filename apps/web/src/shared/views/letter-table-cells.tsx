import { CalendarClock, MessageSquare } from 'lucide-react';
import type { LetterRef, TaskSystemState } from '@nodus/contracts';
import { isOpenState, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatIsoDate, toIsoDate } from '../custom-fields/value-format.js';
import { monoCell } from '../ui/person-cell.js';

export const dash = <span className={monoCell}>—</span>;

/** Форматирует списанные минуты по поручениям письма в читаемые часы/минуты (#465). */
export function formatSpentHours(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  if (minutes < 60) return `${Math.round(minutes)} ${ui.tasks.minutesShort}`;
  const hours = minutes / 60;
  return `${hours.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} ${ui.tasks.hoursShort}`;
}

/** Реквизиты документа корреспондента: «01-12/345 от 20.10.2026». */
export function theirReference(letter: {
  theirNumber: string | null;
  theirDate: string | null;
}): string {
  const date = letter.theirDate ? formatIsoDate(letter.theirDate) : '';
  if (letter.theirNumber && date) {
    return `${letter.theirNumber} ${ui.letters.fields.dateFrom} ${date}`;
  }
  return letter.theirNumber ?? (date ? `${ui.letters.fields.dateFrom} ${date}` : '');
}

/** Срок ответа истёк: календарный день в прошлом, а письмо ещё в работе
 *  (открытая стадия маршрута; закрытое письмо срок не «жжёт»). */
export function isResponseOverdue(
  letter: { responseDeadline: string | null; stage: { systemState: TaskSystemState } },
  today = toIsoDate(new Date()),
): boolean {
  return (
    letter.responseDeadline !== null &&
    letter.responseDeadline < today &&
    isOpenState(letter.stage.systemState)
  );
}

/** Срок ответа письма — календарный день (не момент): истёк — красный чип,
 *  сегодня — оранжевый, иначе — моно-дата; у закрытого письма — нейтрально. */
export function ResponseDeadline({
  deadline,
  state,
}: {
  deadline: string | null;
  state: TaskSystemState;
}) {
  if (!deadline) return dash;
  const today = toIsoDate(new Date());
  const urgent = isOpenState(state);
  const overdue = urgent && deadline < today;
  if (!overdue && !(urgent && deadline === today)) {
    return <span className={monoCell}>{formatIsoDate(deadline)}</span>;
  }
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-label-sm tabular-nums',
        overdue ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning',
      )}
    >
      <CalendarClock className="size-3.5" aria-hidden />
      {formatIsoDate(deadline)}
      {overdue ? <span className="sr-only">{ui.letters.list.presetOverdue}</span> : null}
    </span>
  );
}

/** Метка строки «Требует моего действия» (#465): совпадает 1:1 со счётчиком раздела. */
export function RequiresActionDot({ className }: { className?: string } = {}) {
  return (
    <span
      data-testid="letter-action-dot"
      title={ui.letters.journals.requiresMyAction}
      aria-label={ui.letters.journals.requiresMyAction}
      className={cn(
        'mr-2 inline-block size-2 shrink-0 rounded-full bg-warning align-middle ring-2 ring-warning/25',
        className,
      )}
    />
  );
}

/** Индикатор «Новое в чате» (#465): спокойная иконка сообщения в строке, не
 *  увеличивающая счётчик на значке «Корреспонденция». */
export function UnreadChatDot() {
  return (
    <span
      data-testid="letter-unread-chat"
      title={ui.letters.journals.unreadChat}
      aria-label={ui.letters.journals.unreadChat}
      className="ml-1.5 inline-flex shrink-0 items-center align-middle text-info"
    >
      <MessageSquare className="size-3.5" strokeWidth={2} aria-hidden />
    </span>
  );
}

/** Сводка поручений письма: «завершено / всего» (или тире, если поручений нет, #465). */
export function AssignmentsSummary({ closed, total }: { closed: number; total: number }) {
  if (total <= 0) return dash;
  const allDone = closed >= total;
  return (
    <span className={cn(monoCell, allDone ? 'text-success' : 'text-foreground')}>
      {closed} / {total}
    </span>
  );
}

/** Зарегистрированные ответы на входящее письмо (#464, #465). */
export function LetterRepliesCell({ replies }: { replies: readonly LetterRef[] }) {
  if (replies.length === 0) return dash;
  const shown = replies.slice(0, 2);
  const extra = replies.length - shown.length;
  const title = replies.map((r) => r.regNumber ?? ui.letters.noNumber).join(', ');
  return (
    <span className="inline-flex min-w-0 items-center gap-1 truncate" title={title}>
      {shown.map((r) => (
        <span
          key={r.id}
          className="rounded bg-accent px-1.5 py-0.5 font-mono text-label-xs text-foreground tabular-nums"
        >
          {r.regNumber ?? ui.letters.noNumber}
        </span>
      ))}
      {extra > 0 ? <span className={monoCell}>+{extra}</span> : null}
    </span>
  );
}

/** Родительское письмо, на которое отвечает исходящее (#464, #465). */
export function LetterReplyToCell({ replyTo }: { replyTo: LetterRef | null }) {
  if (!replyTo) return dash;
  const label = replyTo.regNumber ?? replyTo.subject ?? ui.letters.noNumber;
  return (
    <span className={cn(monoCell, 'truncate')} title={replyTo.subject ?? label}>
      {label}
    </span>
  );
}
