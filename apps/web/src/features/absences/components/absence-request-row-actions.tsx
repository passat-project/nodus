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
 * Компактные кнопки действий в правой части строки заявки (#1485):
 * размещаются в ту же горизонтальную линию, не раздувая высоту карточки.
 */
export function AbsenceRequestRowActions({
  item,
  tab,
  rejectDraft,
  sickApproveDraft,
  isPending,
  onStartReject,
  onStartApprove,
  onOpenAbsence,
  onGoToTimeline,
  onResubmit,
  onWithdraw,
}: AbsenceRequestRowActionsProps) {
  const t = ui.absences.requests;
  const { absence } = item;
  const isExpanded = rejectDraft?.id === absence.id || sickApproveDraft?.id === absence.id;

  if (tab === 'inbox' && absence.status === 'planned' && absence.canApprove) {
    if (isExpanded) return null;
    return (
      <div className="flex shrink-0 items-center gap-1 pt-0.5">
        <Button type="button" size="sm" disabled={isPending} onClick={() => onStartApprove(item)}>
          <Check data-icon="inline-start" />
          {t.approve}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={isPending}
          onClick={() => onStartReject(absence.id)}
        >
          <X data-icon="inline-start" />
          {t.reject}
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t.toTimeline}
          title={t.toTimeline}
          className="text-muted-foreground hover:text-foreground"
          onClick={() => onGoToTimeline(item)}
        >
          <ArrowUpRight className="size-3.5" strokeWidth={1.75} />
        </Button>
      </div>
    );
  }

  if (tab === 'inbox') {
    return (
      <div className="flex shrink-0 items-center pt-0.5">
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t.toTimeline}
          title={t.toTimeline}
          className="text-muted-foreground hover:text-foreground"
          onClick={() => onGoToTimeline(item)}
        >
          <ArrowUpRight className="size-3.5" strokeWidth={1.75} />
        </Button>
      </div>
    );
  }

  return (
    <div className="flex shrink-0 items-center gap-1 pt-0.5">
      {absence.status === 'rejected' ? (
        <Button type="button" size="sm" variant="secondary" onClick={() => onResubmit(absence)}>
          <RotateCcw data-icon="inline-start" />
          {ui.absences.resubmit}
        </Button>
      ) : null}
      {absence.status === 'planned' && absence.canEdit ? (
        <>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t.edit}
            title={t.edit}
            className="text-muted-foreground hover:text-foreground"
            onClick={() => onOpenAbsence(absence)}
          >
            <Pencil className="size-3.5" strokeWidth={1.75} />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={isPending}
            aria-label={ui.absences.withdraw}
            title={ui.absences.withdraw}
            className="text-danger hover:text-danger"
            onClick={() => onWithdraw(absence)}
          >
            <Trash2 className="size-3.5" strokeWidth={1.75} />
          </Button>
        </>
      ) : null}
      {absence.status !== 'rejected' ? (
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t.toTimeline}
          title={t.toTimeline}
          className="text-muted-foreground hover:text-foreground"
          onClick={() => onGoToTimeline(item)}
        >
          <ArrowUpRight className="size-3.5" strokeWidth={1.75} />
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Раскрывающаяся нижняя панель строки заявки (#1485):
 * рендерится только при открытом инлайн-отказе или шаге ст. 171 ТК РБ.
 */
export function AbsenceRequestRowExpandedPanel({
  item,
  tab,
  today,
  rejectDraft,
  sickApproveDraft,
  isPending,
  onRejectCommentChange,
  onCancelReject,
  onSubmitReject,
  onSickAdjustChange,
  onCancelSickApprove,
  onConfirmSickApprove,
}: AbsenceRequestRowActionsProps) {
  const t = ui.absences.requests;
  const { absence } = item;
  if (tab !== 'inbox' || absence.status !== 'planned' || !absence.canApprove) return null;

  const isRejecting = rejectDraft?.id === absence.id;
  if (isRejecting && rejectDraft) {
    const canSubmitReject = rejectDraft.comment.trim().length > 0;
    return (
      <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2">
        <Input
          autoFocus
          aria-label={t.rejectReasonPlaceholder}
          placeholder={t.rejectReasonPlaceholder}
          value={rejectDraft.comment}
          maxLength={ABSENCE_COMMENT_MAX}
          className="h-7 min-w-44 flex-1 bg-card text-xs"
          onChange={(event) => onRejectCommentChange(absence.id, event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && canSubmitReject && !isPending) {
              event.preventDefault();
              onSubmitReject(absence.id, rejectDraft.comment);
            }
          }}
        />
        <Button type="button" size="sm" variant="ghost" onClick={onCancelReject}>
          {ui.common.cancel}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={!canSubmitReject || isPending}
          onClick={() => onSubmitReject(absence.id, rejectDraft.comment)}
        >
          {t.rejectSubmit}
        </Button>
      </div>
    );
  }

  const firstOverlap = item.overlappingVacations[0] ?? null;
  const isApprovingSick = sickApproveDraft?.id === absence.id;
  if (isApprovingSick && sickApproveDraft && firstOverlap) {
    const sickOptions: { value: VacationAdjust; label: string }[] = [
      ...(absence.endDate !== null
        ? [{ value: 'extend' as const, label: ui.absences.overlapExtend }]
        : []),
      ...(firstOverlap.canCut ? [{ value: 'cut' as const, label: ui.absences.overlapCut }] : []),
      { value: 'none', label: ui.absences.overlapKeep },
    ];
    return (
      <div className="mt-2 flex flex-col gap-1.5 rounded-md bg-card p-2">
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
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Button type="button" size="sm" variant="ghost" onClick={onCancelSickApprove}>
            {ui.common.cancel}
          </Button>
          <Button
            type="button"
            size="sm"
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

  return null;
}
