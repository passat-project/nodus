import { Users } from 'lucide-react';
import { ui, type Absence, type AbsenceRequestItem } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { formatAbsencePeriod } from '../../../shared/absences/absence-text.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { UserDeactivatedBadge } from '../../../shared/ui/user-deactivated-badge.js';
import { AbsenceTypeLabel } from './absence-dialog-fields.js';
import {
  AbsenceRequestRowActions,
  AbsenceRequestRowExpandedPanel,
  type AbsenceRequestRowActionsProps,
} from './absence-request-row-actions.js';

export type { RejectDraft, SickApproveDraft } from './absence-request-row-actions.js';

export interface AbsenceRequestRowProps extends AbsenceRequestRowActionsProps {
  /** Показывать ли чип «Новое» (фиксируется при открытии окна, Р5). */
  showNewBadge: boolean;
  /** Подсветка строки при переходе по deep-link `requestId`. */
  highlighted: boolean;
  /** Регистрация DOM-узла для `IntersectionObserver` авто-прочтения (только `mine`). */
  rowRef?: (node: HTMLElement | null) => void;
}

/** Возвращает подпись чипа срочности для `planned`-заявки или `null` для дальних. */
function urgencyLabel(item: AbsenceRequestItem): string | null {
  const t = ui.absences.requests;
  if (item.absence.status !== 'planned' || item.urgency === 'later') return null;
  if (item.daysUntilStart < 0) return t.urgencyOverdue;
  if (item.daysUntilStart === 0) return t.urgencyToday;
  return t.urgencyInDays(item.daysUntilStart);
}

/** Тон и подпись статуса для чипа карточки. */
function statusBadge(status: Absence['status']): {
  label: string;
  tone: 'muted' | 'success' | 'danger';
} {
  if (status === 'confirmed') return { label: ui.absences.confirmed, tone: 'success' };
  if (status === 'rejected') return { label: ui.absences.rejected, tone: 'danger' };
  return { label: ui.absences.statusAwaiting, tone: 'muted' };
}

/**
 * Компактная строка-карточка единого окна «Заявки на отсутствия» (#1485):
 * 2-строчная левая часть с сутью + компактные действия справа в ту же горизонтальную
 * линию; инлайн-причина отказа и шаг ст. 171 ТК РБ раскрываются снизу по клику.
 */
export function AbsenceRequestRow({
  showNewBadge,
  highlighted,
  rowRef,
  ...actionsProps
}: AbsenceRequestRowProps) {
  const t = ui.absences.requests;
  const { item, tab, today, onOpenAbsence } = actionsProps;
  const { absence, employee } = item;
  const period = formatAbsencePeriod(absence.startDate, absence.endDate, today, absence);
  const urgencyText = urgencyLabel(item);
  const badge = statusBadge(absence.status);

  return (
    <li
      ref={rowRef}
      data-absence-request-row={absence.id}
      className={cn(
        'flex flex-col rounded-lg bg-muted/45 px-3 py-2 transition-shadow',
        highlighted && 'ring-2 ring-primary/60',
      )}
    >
      <div className="flex items-start justify-between gap-2.5">
        <button
          type="button"
          onClick={() => onOpenAbsence(absence)}
          className="flex min-w-0 flex-1 flex-col gap-0.5 rounded text-left transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            {tab === 'inbox' ? (
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <PersonAvatar
                  name={employee.displayName}
                  avatarUrl={employee.avatarUrl}
                  decorative
                  title=""
                  className="size-4.5 shrink-0"
                />
                <span className="text-sm font-semibold break-words text-foreground">
                  {withoutPatronymic(employee.displayName)}
                </span>
                <UserDeactivatedBadge user={employee} />
              </span>
            ) : null}

            <span className="text-sm font-medium text-foreground">
              <AbsenceTypeLabel type={absence.type} />
            </span>

            {tab === 'mine' || absence.status !== 'planned' ? (
              <NodeChip tone={badge.tone}>{badge.label}</NodeChip>
            ) : null}

            {tab === 'mine' && showNewBadge ? (
              <NodeChip tone="active">{t.badgeNew}</NodeChip>
            ) : null}

            {urgencyText ? (
              <NodeChip
                tone={item.urgency === 'urgent' || item.urgency === 'overdue' ? 'danger' : 'muted'}
              >
                {urgencyText}
              </NodeChip>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <span className="font-mono text-foreground/85 tabular-nums">{period}</span>
            {tab === 'inbox' && item.departmentName ? (
              <span className="truncate">· {item.departmentName}</span>
            ) : null}
            {absence.substitute ? (
              <span className="truncate">
                · {ui.absences.substitute(withoutPatronymic(absence.substitute.displayName))}
              </span>
            ) : null}
            {tab === 'inbox' && item.departmentOverlapCount > 0 ? (
              <span className="inline-flex items-center gap-1 text-warning">
                <Users className="size-3" strokeWidth={1.75} />
                {t.departmentOverlap(item.departmentOverlapCount)}
              </span>
            ) : null}
            {absence.status === 'confirmed' && absence.decidedBy ? (
              <span className="truncate">
                · {ui.absences.approvedBy(withoutPatronymic(absence.decidedBy.displayName))}
              </span>
            ) : null}
            {absence.status === 'rejected' && absence.decidedBy ? (
              <span className="truncate">
                · {ui.absences.rejectedBy(withoutPatronymic(absence.decidedBy.displayName))}
              </span>
            ) : null}
          </div>

          {absence.comment ? (
            <p title={absence.comment} className="line-clamp-1 text-xs text-muted-foreground/90">
              {absence.comment}
            </p>
          ) : null}

          {absence.status === 'rejected' && absence.decisionComment ? (
            <p className="line-clamp-2 text-xs text-danger">
              <span className="font-medium">{ui.absences.rejectionReasonLabel}: </span>
              <span>{absence.decisionComment}</span>
            </p>
          ) : null}
        </button>

        <AbsenceRequestRowActions {...actionsProps} />
      </div>

      <AbsenceRequestRowExpandedPanel {...actionsProps} />
    </li>
  );
}
