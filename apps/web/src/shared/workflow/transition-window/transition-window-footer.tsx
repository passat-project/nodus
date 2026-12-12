import { Loader2 } from 'lucide-react';
import type { TransitionBlockReason } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { DialogFooter } from '@nodus/ui/components/dialog';
import { Textarea } from '@nodus/ui/components/textarea';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@nodus/ui/components/tooltip';

import { gateReasonsText } from '../../tasks/transition-error.js';
import { ConditionsList } from './conditions-list.js';
import type { GateDetailsHost } from './gate-details.js';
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
 * Нижняя панель окна перехода (`TransitionWindow`): список условий/гейтов,
 * ввод причины обхода (если доступен) и кнопки действий.
 */
export function TransitionWindowFooter({
  lines,
  reasons,
  gate,
  onOpenChecklist,
  onOpenSubtasks,
  canOverride,
  overrideOpen,
  overrideReason,
  onOverrideOpen,
  onOverrideReasonChange,
  onSubmitOverride,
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
  overrideOpen: boolean;
  overrideReason: string;
  onOverrideOpen: () => void;
  onOverrideReasonChange: (next: string) => void;
  onSubmitOverride: () => void;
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
  const hasExternalBlocker = lines.some((line) => !line.fixable && !line.ok);
  const showMissingFieldsTooltip = !canSubmit && !submitting && !isPreview && !hasExternalBlocker;
  const submitButton = (
    <Button
      key="submit-transition"
      type="button"
      disabled={!canSubmit || Boolean(submitting) || isPreview}
      onClick={onSubmit}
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
      {canOverride && overrideOpen ? (
        <Textarea
          value={overrideReason}
          onChange={(e) => onOverrideReasonChange(e.target.value)}
          maxLength={500}
          placeholder={ui.tasks.overrideReason}
          aria-label={ui.tasks.overrideReason}
          className="min-h-14 text-sm"
        />
      ) : null}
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
        {isLastPage && canOverride && !overrideOpen ? (
          <Button variant="ghost" onClick={onOverrideOpen}>
            {ui.tasks.overrideGate}
          </Button>
        ) : null}
        {isLastPage && canOverride && overrideOpen ? (
          <Button
            variant="ghost"
            disabled={!overrideReason.trim() || submitting}
            onClick={onSubmitOverride}
          >
            {submitting ? <Loader2 className="size-4 animate-spin" strokeWidth={1.75} /> : null}
            {ui.tasks.overrideGate}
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
