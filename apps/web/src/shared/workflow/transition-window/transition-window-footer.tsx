import { Loader2 } from 'lucide-react';
import type { TransitionBlockReason } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { DialogFooter } from '@nodus/ui/components/dialog';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@nodus/ui/components/tooltip';

import { gateReasonsText } from '../../tasks/transition-error.js';
import { ConditionsList } from './conditions-list.js';
import type { GateDetailsHost } from './gate-details.js';
import { extraUnvalidatedBlockers } from './override-confirm-dialog.js';
import type { WindowConditionLine } from './window-conditions.js';
import { missingLabel } from './window-labels.js';

/** Сообщение об ошибке отправки окна перехода (пропущенные разделы и гейты). */
export function TransitionWindowError({
  error,
}: {
  error: { missing?: readonly string[]; reasons?: readonly TransitionBlockReason[] } | null;
}) {
  if (!error) return null;
  return (
    <p className="text-xs text-danger" role="alert">
      {ui.tasks.window.submitFailed}
      {error.missing && error.missing.length > 0
        ? ` (${error.missing.map(missingLabel).join(', ')})`
        : ''}
      {error.reasons && error.reasons.length > 0
        ? ` — ${ui.tasks.processBlockedMissing} ${gateReasonsText(error.reasons)}`
        : ''}
    </p>
  );
}

/**
 * Нижняя панель окна перехода (`TransitionWindow`, #1449): список внешних условий
 * и единая кнопка подтверждения. Для администратора (`canOverride === true`) при
 * невыполненных условиях кнопка остаётся активной и открывает компактное окно
 * причины обхода поверх (без отдельной кнопки «Выполнить всё равно»).
 */
export function TransitionWindowFooter({
  lines,
  reasons,
  gate,
  onOpenChecklist,
  onOpenSubtasks,
  canOverride,
  onRequestOverride,
  onCancel,
  onSubmit,
  canSubmit,
  submitting,
  isPreview,
  submitText,
  pageIndex = 0,
  pageCount = 1,
  onPrevPage,
  onNextPage,
  canNextPage = true,
}: {
  lines: readonly WindowConditionLine[];
  reasons: readonly TransitionBlockReason[];
  gate?: GateDetailsHost;
  onOpenChecklist?: () => void;
  onOpenSubtasks?: () => void;
  canOverride: boolean;
  onRequestOverride: () => void;
  onCancel: () => void;
  onSubmit: () => void;
  canSubmit: boolean;
  submitting?: boolean;
  isPreview: boolean;
  submitText: string;
  /** Текущий индекс страницы многостраничной формы (0-based, #468). */
  pageIndex?: number;
  /** Общее число страниц формы (#468). */
  pageCount?: number;
  onPrevPage?: () => void;
  onNextPage?: () => void;
  canNextPage?: boolean;
}) {
  const isMultiPage = pageCount > 1;
  const isLastPage = pageIndex >= pageCount - 1;
  const hasExternalBlocker =
    lines.some((line) => !line.fixable && !line.ok) || extraUnvalidatedBlockers(reasons).length > 0;
  const canPressPrimary = canSubmit || canOverride;
  const showMissingFieldsTooltip =
    !canPressPrimary && !submitting && !isPreview && !hasExternalBlocker;
  const submitButton = (
    <Button
      key="submit-transition"
      type="button"
      disabled={!canPressPrimary || Boolean(submitting) || isPreview}
      onClick={canSubmit ? onSubmit : onRequestOverride}
      aria-busy={submitting || undefined}
    >
      {submitting ? <Loader2 className="size-4 animate-spin" strokeWidth={1.75} /> : null}
      {submitText}
    </Button>
  );
  return (
    <div className="flex shrink-0 flex-col gap-3 border-t-0 pt-1">
      <ConditionsList
        lines={lines}
        reasons={reasons}
        gate={gate}
        onOpenChecklist={onOpenChecklist}
        onOpenSubtasks={onOpenSubtasks}
      />
      {/* В многошаговых окнах закрытие вынесено крестиком в шапку — в футере максимум 2 кнопки (вердикт 10.12.2026). */}
      <DialogFooter>
        {!isMultiPage ? (
          <Button variant="ghost" onClick={onCancel} disabled={Boolean(submitting)}>
            {ui.common.cancel}
          </Button>
        ) : null}
        {isMultiPage && pageIndex > 0 && onPrevPage ? (
          <Button variant="ghost" onClick={onPrevPage} disabled={Boolean(submitting)}>
            {ui.projectScheme.forms.stepPrev}
          </Button>
        ) : null}
        {isLastPage ? (
          showMissingFieldsTooltip ? (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">{submitButton}</span>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={6}>
                  {ui.tasks.window.submitHintMissing}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          ) : (
            submitButton
          )
        ) : (
          <Button
            key="next-step"
            type="button"
            disabled={!canNextPage || Boolean(submitting)}
            onClick={onNextPage}
          >
            {ui.projectScheme.forms.stepNext}
          </Button>
        )}
      </DialogFooter>
      {isPreview ? (
        <p className="text-xs text-muted-foreground">{ui.tasks.window.previewNote}</p>
      ) : null}
    </div>
  );
}
