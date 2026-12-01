import type { ReactNode } from 'react';
import { ui, type CurrentAbsence } from '@nodus/contracts';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { withoutPatronymic } from '../lib/format.js';
import { useAbsenceStatus, useAbsenceToday } from './absence-status-store.js';
import {
  absenceStatusCompactText,
  absenceStatusFullText,
  absenceStatusText,
} from './absence-text.js';
import { ABSENCE_ICONS, absenceTone } from './absence-visual.js';

/** Кто замещает — вторая строка подсказки и статуса карточки. */
function substituteText(status: CurrentAbsence): string | null {
  return status.substitute
    ? ui.absences.substitute(withoutPatronymic(status.substitute.displayName))
    : null;
}

/** Внутренний вид значка: монтируется только при наличии статуса, поэтому
 *  «пустые» значки сотрудников на месте не подписываются на `today`. */
function AbsenceBadgeView({
  status,
  className,
}: {
  status: CurrentAbsence;
  className?: string;
}): ReactNode {
  const today = useAbsenceToday();
  const Icon = ABSENCE_ICONS[status.type];
  const text = absenceStatusText(status, today);
  const substitute = substituteText(status);
  // Свой провайдер: значок живёт в любых поверхностях (порталы, окна,
  // галерея компонентов) и не должен зависеть от провайдера оболочки.
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            role="img"
            aria-label={text}
            data-absence={status.type}
            className={cn(
              'inline-flex size-3.5 shrink-0 items-center justify-center',
              status.state === 'active' ? absenceTone(status.type).glyph : 'text-muted-foreground',
              className,
            )}
          >
            <Icon className="size-full" strokeWidth={1.75} aria-hidden />
          </span>
        </TooltipTrigger>
        <TooltipContent>
          <span className="flex flex-col gap-0.5 text-left">
            <span>{text}</span>
            {substitute ? <span className="opacity-80">{substitute}</span> : null}
          </span>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * Значок отсутствия у имени сотрудника (#1097): пальма — отпуск, аптечка —
 * больничный, самолёт — командировка. Ставится справа от имени везде, где
 * человека выбирают или видят (выбор исполнителя, список бесед, таблицы);
 * подсказка говорит, по какое число его нет и кто замещает. Сотрудник на
 * месте — компонент ничего не рисует и места не занимает.
 *
 * По умолчанию показывает только тех, кого нет СЕГОДНЯ; `upcoming` включает
 * и тех, кто уходит в ближайшие дни (приглушённым значком).
 */
export function AbsenceBadge({
  userId,
  upcoming = false,
  className,
}: {
  userId: string | null | undefined;
  upcoming?: boolean;
  /** Размер и отступы значка (по умолчанию 14px). */
  className?: string;
}): ReactNode {
  const status = useAbsenceStatus(userId);
  if (!status || (status.state === 'upcoming' && !upcoming)) return null;
  return <AbsenceBadgeView status={status} className={className} />;
}

function AbsenceStatusCompactView({ status }: { status: CurrentAbsence }): ReactNode {
  const today = useAbsenceToday();
  return (
    <span className="shrink-0 text-label-sm text-muted-foreground tabular-nums">
      {absenceStatusCompactText(status, today)}
    </span>
  );
}

/**
 * Срок отсутствия без слов, рядом со значком причины («по 2 дек»): в строках
 * выбора видно, когда человек вернётся, не наводя на значок. Только тех, кого
 * нет сегодня — предстоящее отсутствие исполнителя не подсвечиваем.
 */
export function AbsenceStatusCompact({ userId }: { userId: string }): ReactNode {
  const status = useAbsenceStatus(userId);
  if (!status || status.state !== 'active') return null;
  return <AbsenceStatusCompactView status={status} />;
}

function AbsenceStatusLineView({
  status,
  full,
  className,
}: {
  status: CurrentAbsence;
  full: boolean;
  className?: string;
}): ReactNode {
  const today = useAbsenceToday();
  const Icon = ABSENCE_ICONS[status.type];
  const active = status.state === 'active';
  const text = full ? absenceStatusFullText(status, today) : absenceStatusText(status, today);
  const substitute = full ? substituteText(status) : null;
  return (
    <span
      data-absence={status.type}
      className={cn(
        'flex min-w-0 items-center gap-1.5',
        active ? absenceTone(status.type).glyph : 'text-muted-foreground',
        className,
      )}
    >
      <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
      <span className="min-w-0 truncate">
        {text}
        {substitute ? <span className="text-muted-foreground"> · {substitute}</span> : null}
      </span>
    </span>
  );
}

/**
 * Статус отсутствия строкой: значок причины и текст. Короткая форма — вторая
 * строка в выборе людей («В отпуске по 24 декабря»); полная (`full`) — под
 * именем в карточке сотрудника («В отпуске с 1 по 24 декабря» и кто
 * замещает). Показывает и действующее, и предстоящее отсутствие; сотрудник
 * на месте — `null` (вызывающий рисует своё: должность, «онлайн»).
 */
export function AbsenceStatusLine({
  userId,
  full = false,
  className,
}: {
  userId: string | null | undefined;
  full?: boolean;
  className?: string;
}): ReactNode {
  const status = useAbsenceStatus(userId);
  if (!status) return null;
  return <AbsenceStatusLineView status={status} full={full} className={className} />;
}

/**
 * Вторая строка человека в списках выбора: статус отсутствия, а когда
 * сотрудник на месте — то, что передал вызывающий (обычно должность). Тому,
 * кто выбирает исполнителя или адресата, «в отпуске по 24 декабря» важнее
 * должности.
 */
export function AbsenceStatusOr({
  userId,
  activeOnly = false,
  full = false,
  className,
  children,
}: {
  userId: string | null | undefined;
  /** Только тех, кого нет сегодня: предстоящее отсутствие строку не заменяет. */
  activeOnly?: boolean;
  full?: boolean;
  /** Классы строки статуса (кегль — как у заменяемой строки). */
  className?: string;
  children: ReactNode;
}): ReactNode {
  const status = useAbsenceStatus(userId);
  if (!status || (activeOnly && status.state !== 'active')) return children;
  return <AbsenceStatusLineView status={status} full={full} className={className} />;
}
