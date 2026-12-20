import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { CustomFieldDefinition, TransitionBlockReason } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Textarea } from '@nodus/ui/components/textarea';

import { fieldLabelOf } from './gate-details.js';
import type { WindowConditionLine } from './window-conditions.js';

/** Человекочитаемая строка одного невыполненного условия для окна подтверждения обхода (#1449). */
function labelForReason(
  reason: TransitionBlockReason,
  definitions: readonly CustomFieldDefinition[],
): string {
  if (reason.kind === 'fields_required' && reason.fields && reason.fields.length > 0) {
    const names = reason.fields.map((key) => fieldLabelOf(key, definitions) ?? key).join(', ');
    return `${ui.tasks.gate.fields_required}: ${names}`;
  }
  if (reason.kind === 'records' || reason.kind === 'formula') {
    return reason.title ?? ui.tasks.gate[reason.kind];
  }
  return ui.tasks.gate[reason.kind];
}

/** Внешние причины блокировки без собственного валидатора (`decider_vacant`, `scheme_milestone`). */
export function extraUnvalidatedBlockers(
  blockedBy: readonly TransitionBlockReason[],
): TransitionBlockReason[] {
  return blockedBy.filter(
    (reason) => reason.kind === 'decider_vacant' || reason.kind === 'scheme_milestone',
  );
}

/** Формирует компактный список невыполненных условий окна перехода и внешних блокеров (#1449). */
export function unmetConditionLabels(
  lines: readonly WindowConditionLine[],
  extraReasons: readonly TransitionBlockReason[],
  definitions: readonly CustomFieldDefinition[] = [],
): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (line.ok) continue;
    const kind = line.validator.kind;
    if (kind === 'fields_required') {
      const missing = line.missingFields ?? line.reason?.fields ?? [];
      if (missing.length > 0) {
        const names = missing.map((key) => fieldLabelOf(key, definitions) ?? key).join(', ');
        out.push(`${ui.tasks.gate.fields_required}: ${names}`);
      } else {
        out.push(ui.tasks.gate.fields_required);
      }
      continue;
    }
    if (kind === 'result_files' && line.attachmentCount !== undefined) {
      out.push(
        `${ui.tasks.gate.result_files} (${line.attachmentCount} ${ui.common.of} ${line.validator.min})`,
      );
      continue;
    }
    if (kind === 'records' || kind === 'formula') {
      out.push(line.reason?.title ?? ui.tasks.gate[kind]);
      continue;
    }
    out.push(ui.tasks.gate[kind]);
  }
  for (const reason of extraReasons) {
    out.push(labelForReason(reason, definitions));
  }
  return out;
}

/** Формирует компактный список невыполненных условий из сырого `blockedBy` (#1449). */
export function unmetReasonLabels(
  reasons: readonly TransitionBlockReason[],
  definitions: readonly CustomFieldDefinition[] = [],
): string[] {
  return reasons.map((reason) => labelForReason(reason, definitions));
}

/**
 * Компактное модальное окно причины обхода условий поверх основного окна перехода
 * или диалога блокировки (#1449). Открывается только для администратора / обладателя
 * права `canOverride` при нажатии единой кнопки подтверждения, когда не все условия
 * выполнены. «Вернуться и заполнить» закрывает только это окно, сохраняя ввод.
 */
export function OverrideConfirmDialog({
  open,
  unmetItems,
  submitting,
  backLabel = ui.tasks.overrideDialog.backToFill,
  onBack,
  onConfirm,
}: {
  open: boolean;
  unmetItems: readonly string[];
  submitting?: boolean;
  backLabel?: string;
  onBack: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  // Синхронный замок от повторного подтверждения обхода в одном тике до `submitting=true` (W16-02).
  const submittingRef = useRef(false);

  // При каждом новом открытии очищаем прошлую причину (отдельно от `submitting`, чтобы не стирать ввод).
  useEffect(() => {
    if (open) setReason('');
  }, [open]);

  // Синхронный замок сбрасываем при закрытии или завершении отправки (W16-02).
  useEffect(() => {
    if (!open || !submitting) submittingRef.current = false;
  }, [open, submitting]);

  const trimmed = reason.trim();
  const canConfirm = trimmed.length > 0 && !submitting;

  const submit = () => {
    if (!canConfirm || submittingRef.current) return;
    submittingRef.current = true;
    onConfirm(trimmed);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !submitting) onBack();
      }}
    >
      <DialogContent
        className="sm:max-w-[520px]"
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (submitting) event.preventDefault();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            submit();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{ui.tasks.overrideDialog.title}</DialogTitle>
          <DialogDescription>{ui.tasks.overrideDialog.description}</DialogDescription>
        </DialogHeader>

        {unmetItems.length > 0 ? (
          <ul className="flex flex-col gap-1.5 rounded-lg bg-muted/40 px-3 py-2.5 text-sm text-foreground">
            {unmetItems.map((item, idx) => (
              <li key={`${idx}:${item}`} className="flex items-start gap-2">
                <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-warning" />
                <span className="min-w-0 leading-snug">{item}</span>
              </li>
            ))}
          </ul>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <label htmlFor="override-reason-input" className="text-sm font-medium text-foreground">
            {ui.tasks.overrideDialog.reasonLabel}
            <span className="ml-0.5 text-danger" aria-hidden>
              *
            </span>
          </label>
          <Textarea
            id="override-reason-input"
            autoFocus
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            placeholder={ui.tasks.overrideDialog.reasonPlaceholder}
            aria-label={ui.tasks.overrideDialog.reasonLabel}
            className="min-h-20 text-sm"
            disabled={Boolean(submitting)}
          />
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onBack} disabled={Boolean(submitting)}>
            {backLabel}
          </Button>
          <Button
            type="button"
            disabled={!canConfirm}
            onClick={submit}
            aria-busy={submitting || undefined}
          >
            {submitting ? <Loader2 className="size-4 animate-spin" strokeWidth={1.75} /> : null}
            {ui.tasks.overrideDialog.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
