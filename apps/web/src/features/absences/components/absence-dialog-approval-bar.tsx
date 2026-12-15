import { Check, X } from 'lucide-react';
import { useEffect, useState, type MutableRefObject } from 'react';
import { ABSENCE_COMMENT_MAX, ui, type Absence, type VacationAdjust } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';

import { formatAbsencePeriod } from '../../../shared/absences/absence-text.js';
import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../../../shared/ui/segmented-control.js';
import { useApproveAbsence, useRejectAbsence } from '../api/absence-requests-api.js';
import type { SickVacationOverlap } from '../lib/absence-form.js';

export interface AbsenceDialogApprovalBarProps {
  /** Заявка в статусе `planned`, которую зритель имеет право согласовать. */
  absence: Absence;
  /** Есть ли несохранённые правки в полях формы под панелью. */
  isDirty: boolean;
  /** Пересечение больничного с оформленным отпуском (ст. 171 ТК РБ), если есть. */
  overlap: SickVacationOverlap | null;
  /** Загружаются ли ещё данные о пересечениях с отпусками. */
  checkingOverlap: boolean;
  /** Текущая дата YYYY-MM-DD. */
  today: string;
  /** Закрыть диалог после одобрения или отклонения. */
  onDone: () => void;
  /** Регистрация обработчика отмены инлайн-отказа/ст. 171 для Radix `onEscapeKeyDown`. */
  cancelInlineRef?: MutableRefObject<(() => boolean) | null>;
}

/**
 * Панель согласования над формой `AbsenceFormBody` (#1485, §4c):
 * показывается только на `planned`-заявках для держателя `canApprove`.
 * При несохранённых правках (`isDirty`) кнопки блокируются с подсказкой,
 * чтобы решение принималось по актуальным данным; для больничного поверх
 * оформленного отпуска предлагает шаг ст. 171 ТК РБ, а при отказе — инлайн
 * ввод обязательной причины (как в «Заявках»).
 */
export function AbsenceDialogApprovalBar({
  absence,
  isDirty,
  overlap,
  checkingOverlap,
  today,
  onDone,
  cancelInlineRef,
}: AbsenceDialogApprovalBarProps) {
  const t = ui.absences.requests;
  const approve = useApproveAbsence();
  const reject = useRejectAbsence();
  const [rejecting, setRejecting] = useState(false);
  const [rejectComment, setRejectComment] = useState('');
  const [sickStep, setSickStep] = useState<VacationAdjust | null>(null);

  const busy = approve.isPending || reject.isPending || checkingOverlap;
  const disabled = isDirty || busy;
  const canSubmitReject = rejectComment.trim().length > 0 && !disabled;

  useEffect(() => {
    if (!cancelInlineRef) return;
    cancelInlineRef.current = () => {
      if (rejecting) {
        setRejecting(false);
        return true;
      }
      if (sickStep !== null) {
        setSickStep(null);
        return true;
      }
      return false;
    };
    return () => {
      cancelInlineRef.current = null;
    };
  }, [cancelInlineRef, rejecting, sickStep]);

  const sickOptions: { value: VacationAdjust; label: string }[] = overlap
    ? [
        ...(absence.endDate !== null
          ? [{ value: 'extend' as const, label: ui.absences.overlapExtend }]
          : []),
        ...(overlap.canCut ? [{ value: 'cut' as const, label: ui.absences.overlapCut }] : []),
        { value: 'none', label: ui.absences.overlapKeep },
      ]
    : [];

  const handleApproveClick = () => {
    setRejecting(false);
    if (absence.type === 'sick' && overlap) {
      setSickStep(absence.endDate !== null ? 'extend' : 'none');
      return;
    }
    approve.mutate({ id: absence.id });
    onDone();
  };

  const handleConfirmSickApprove = () => {
    if (sickStep === null) return;
    approve.mutate({
      id: absence.id,
      body: sickStep !== 'none' ? { vacationAdjust: sickStep } : {},
    });
    onDone();
  };

  const handleSubmitReject = () => {
    const comment = rejectComment.trim();
    if (!comment) return;
    reject.mutate({ id: absence.id, body: { comment } });
    onDone();
  };

  return (
    <div
      data-absence-approval-bar
      className="flex shrink-0 flex-col gap-2 border-b border-border/60 bg-muted/45 px-5 py-3"
    >
      {rejecting ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            autoFocus
            aria-label={t.rejectReasonPlaceholder}
            placeholder={t.rejectReasonPlaceholder}
            value={rejectComment}
            maxLength={ABSENCE_COMMENT_MAX}
            className="h-8 min-w-44 flex-1 bg-card text-xs"
            onChange={(event) => setRejectComment(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && canSubmitReject) {
                event.preventDefault();
                handleSubmitReject();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setRejecting(false);
              }
            }}
          />
          <Button type="button" variant="ghost" onClick={() => setRejecting(false)}>
            {ui.common.cancel}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={!canSubmitReject}
            onClick={handleSubmitReject}
          >
            {t.rejectSubmit}
          </Button>
        </div>
      ) : sickStep !== null && overlap ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium text-foreground">{ui.absences.overlapTitle}</p>
          <p className="text-xs text-muted-foreground">
            {ui.absences.overlapText(
              formatAbsencePeriod(overlap.vacation.startDate, overlap.vacation.endDate, today),
              overlap.days,
            )}
            {overlap.others > 0 ? ` ${ui.absences.overlapOthers(overlap.others)}.` : null}
          </p>
          {sickOptions.length > 1 ? (
            <SegmentedControl
              value={sickStep}
              options={sickOptions}
              onChange={setSickStep}
              ariaLabel={ui.absences.overlapTitle}
              activeClassName={SEGMENTED_ACTIVE_TONAL}
              size="sm"
            />
          ) : null}
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setSickStep(null)}>
              {ui.common.cancel}
            </Button>
            <Button type="button" disabled={disabled} onClick={handleConfirmSickApprove}>
              <Check data-icon="inline-start" />
              {sickStep === 'none' ? t.approve : t.approveConfirm}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" disabled={disabled} onClick={handleApproveClick}>
            <Check data-icon="inline-start" />
            {t.approve}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={disabled}
            onClick={() => {
              setSickStep(null);
              setRejecting(true);
            }}
          >
            <X data-icon="inline-start" />
            {t.reject}
          </Button>
          {isDirty ? (
            <span className="text-xs text-muted-foreground">
              {ui.absences.confirmBeforeDecisionHint}
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}
