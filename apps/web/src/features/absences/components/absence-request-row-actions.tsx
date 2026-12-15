import { ArrowUpRight, Check, Pencil, RotateCcw, Trash2, X } from 'lucide-react';
import {
  ABSENCE_COMMENT_MAX,
  ui,
  type Absence,
  type AbsenceRequestItem,
  type AbsenceRequestsTab,
  type VacationAdjust,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';

import { formatAbsencePeriod } from '../../../shared/absences/absence-text.js';
import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../../../shared/ui/segmented-control.js';

export interface RejectDraft {
  id: string;
  comment: string;
}

export interface SickApproveDraft {
  id: string;
  adjust: VacationAdjust;
}

export interface AbsenceRequestRowActionsProps {
  /** Запись заявки. */
  item: AbsenceRequestItem;
  /** Вкладка (`inbox` или `mine`). */
  tab: AbsenceRequestsTab;
  /** Текущая дата YYYY-MM-DD. */
  today: string;
  /** Черновик инлайн-причины отказа, если активен для этой строки. */
  rejectDraft: RejectDraft | null;
  /** Черновик выбора ст. 171 ТК РБ для больничного поверх отпуска. */
  sickApproveDraft: SickApproveDraft | null;
  /** Идёт ли сейчас мутация согласования/отзыва. */
  isPending: boolean;
  onStartReject: (absenceId: string) => void;
  onRejectCommentChange: (absenceId: string, comment: string) => void;
  onCancelReject: () => void;
  onSubmitReject: (absenceId: string, comment: string) => void;
  onStartApprove: (item: AbsenceRequestItem) => void;
  onSickAdjustChange: (absenceId: string, adjust: VacationAdjust) => void;
  onCancelSickApprove: () => void;
  onConfirmSickApprove: (absenceId: string, adjust: VacationAdjust) => void;
  onOpenAbsence: (absence: Absence) => void;
  onGoToTimeline: (item: AbsenceRequestItem) => void;
  onResubmit: (absence: Absence) => void;
  onWithdraw: (absence: Absence) => void;
}

/**
 * Нижняя панель действий карточки заявки (#1485):
 * - в `inbox`: Одобрить / Отклонить (инлайн причина + шаг ст. 171 ТК РБ) / На график;
 * - в `mine`: Подать заново (`rejected`), Изменить / Отозвать (`planned`), На график.
 */
export function AbsenceRequestRowActions({
  item,
  tab,
  today,
  rejectDraft,
  sickApproveDraft,
  isPending,
  onStartReject,
  onRejectCommentChange,
  onCancelReject,
  onSubmitReject,
  onStartApprove,
  onSickAdjustChange,
  onCancelSickApprove,
  onConfirmSickApprove,
  onOpenAbsence,
  onGoToTimeline,
  onResubmit,
  onWithdraw,
}: AbsenceRequestRowActionsProps) {
  const t = ui.absences.requests;
  const { absence } = item;
  const isRejecting = rejectDraft?.id === absence.id;
  const isApprovingSick = sickApproveDraft?.id === absence.id;
  const canSubmitReject = Boolean(rejectDraft && rejectDraft.comment.trim().length > 0);
  const firstOverlap = item.overlappingVacations[0] ?? null;

  const sickOptions: { value: VacationAdjust; label: string }[] = firstOverlap
    ? [
        ...(absence.endDate !== null
          ? [{ value: 'extend' as const, label: ui.absences.overlapExtend }]
          : []),
        ...(firstOverlap.canCut ? [{ value: 'cut' as const, label: ui.absences.overlapCut }] : []),
        { value: 'none', label: ui.absences.overlapKeep },
      ]
    : [];

  if (tab === 'inbox' && absence.status === 'planned' && absence.canApprove) {
    if (isRejecting && rejectDraft) {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            autoFocus
            aria-label={t.rejectReasonPlaceholder}
            placeholder={t.rejectReasonPlaceholder}
            value={rejectDraft.comment}
            maxLength={ABSENCE_COMMENT_MAX}
            className="h-8 min-w-44 flex-1 bg-card text-xs"
            onChange={(event) => onRejectCommentChange(absence.id, event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && canSubmitReject && !isPending) {
                event.preventDefault();
                onSubmitReject(absence.id, rejectDraft.comment);
              }
            }}
          />
          <Button type="button" variant="ghost" onClick={onCancelReject}>
            {ui.common.cancel}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={!canSubmitReject || isPending}
            onClick={() => onSubmitReject(absence.id, rejectDraft.comment)}
          >
            {t.rejectSubmit}
          </Button>
        </div>
      );
    }

    if (isApprovingSick && sickApproveDraft && firstOverlap) {
      return (
        <div className="flex flex-col gap-2 rounded-md bg-card p-2.5">
          <p className="text-xs font-medium text-foreground">{ui.absences.overlapTitle}</p>
          <p className="text-xs text-muted-foreground">
            {ui.absences.overlapText(
              formatAbsencePeriod(firstOverlap.startDate, firstOverlap.endDate, today),
              firstOverlap.overlapDays,
            )}
            {item.overlappingVacations.length > 1
              ? ` ${ui.absences.overlapOthers(item.overlappingVacations.length - 1)}.`
              : null}
          </p>
          {sickOptions.length > 1 ? (
            <SegmentedControl
              value={sickApproveDraft.adjust}
              options={sickOptions}
              onChange={(next) => onSickAdjustChange(absence.id, next)}
              ariaLabel={ui.absences.overlapTitle}
              activeClassName={SEGMENTED_ACTIVE_TONAL}
              size="sm"
            />
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onCancelSickApprove}>
              {ui.common.cancel}
            </Button>
            <Button
              type="button"
              disabled={isPending}
              onClick={() => onConfirmSickApprove(absence.id, sickApproveDraft.adjust)}
            >
              <Check data-icon="inline-start" />
              {sickApproveDraft.adjust === 'none' ? t.approve : t.approveConfirm}
            </Button>
          </div>
        </div>
      );
    }

    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" disabled={isPending} onClick={() => onStartApprove(item)}>
          <Check data-icon="inline-start" />
          {t.approve}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={isPending}
          onClick={() => onStartReject(absence.id)}
        >
          <X data-icon="inline-start" />
          {t.reject}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="ml-auto text-muted-foreground hover:text-foreground"
          onClick={() => onGoToTimeline(item)}
        >
          <ArrowUpRight data-icon="inline-start" />
          {t.toTimeline}
        </Button>
      </div>
    );
  }

  if (tab === 'inbox') {
    return (
      <div className="flex items-center justify-end">
        <Button
          type="button"
          variant="ghost"
          className="text-muted-foreground hover:text-foreground"
          onClick={() => onGoToTimeline(item)}
        >
          <ArrowUpRight data-icon="inline-start" />
          {t.toTimeline}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {absence.status === 'rejected' ? (
        <Button type="button" variant="secondary" onClick={() => onResubmit(absence)}>
          <RotateCcw data-icon="inline-start" />
          {ui.absences.resubmit}
        </Button>
      ) : null}
      {absence.status === 'planned' && absence.canEdit ? (
        <>
          <Button type="button" variant="ghost" onClick={() => onOpenAbsence(absence)}>
            <Pencil data-icon="inline-start" />
            {t.edit}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={isPending}
            className="text-danger hover:text-danger"
            onClick={() => onWithdraw(absence)}
          >
            <Trash2 data-icon="inline-start" />
            {ui.absences.withdraw}
          </Button>
        </>
      ) : null}
      {absence.status !== 'rejected' ? (
        <Button
          type="button"
          variant="ghost"
          className="ml-auto text-muted-foreground hover:text-foreground"
          onClick={() => onGoToTimeline(item)}
        >
          <ArrowUpRight data-icon="inline-start" />
          {t.toTimeline}
        </Button>
      ) : null}
    </div>
  );
}
