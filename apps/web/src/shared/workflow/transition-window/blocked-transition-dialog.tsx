import { useState } from 'react';
import type { TransitionBlockReason, WorkflowTransition } from '@nodus/contracts';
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

import { gateReasonsText } from '../../tasks/transition-error.js';
import { TransitionGateDetails, type GateDetailsHost } from './gate-details.js';

/**
 * Общий диалог заблокированной кнопки процесса без окна (#856, BIZ-04):
 * показывает причины блокировки (со ссылками на записи-нарушители и именами
 * незаполненных полей, если передан `gate`), а при праве `canOverride` —
 * поле причины и кнопку обхода проверки. Используется в карточках писем и проектов.
 */
export function BlockedTransitionDialog({
  title,
  reasons,
  canOverride,
  submitting,
  gate,
  onClose,
  onOverride,
}: {
  /** Заголовок кнопки (null — диалог закрыт). */
  title: string | null;
  reasons: readonly TransitionBlockReason[];
  canOverride: boolean;
  submitting: boolean;
  /** Контекст детализации проверок (поля, записи-нарушители). */
  gate?: GateDetailsHost;
  onClose: () => void;
  onOverride: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');

  const handleClose = () => {
    setReason('');
    onClose();
  };

  return (
    <Dialog open={title !== null} onOpenChange={(next) => (!next ? handleClose() : undefined)}>
      <DialogContent
        className="sm:max-w-lg"
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>
            {title} — {ui.tasks.transitionBlocked.toLowerCase()}
          </DialogTitle>
          <DialogDescription>{ui.tasks.transitionBlockedHint}</DialogDescription>
        </DialogHeader>
        {title ? (
          gate ? (
            <TransitionGateDetails reasons={reasons} gate={gate} />
          ) : (
            <p className="text-sm text-foreground">{gateReasonsText(reasons)}</p>
          )
        ) : null}
        {canOverride ? (
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            placeholder={ui.tasks.overrideReason}
            aria-label={ui.tasks.overrideReason}
            className="min-h-16 text-sm"
          />
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={handleClose}>
            <span className="leading-none pt-px">{ui.common.close}</span>
          </Button>
          {canOverride ? (
            <Button
              variant="outline"
              disabled={!reason.trim() || submitting}
              onClick={() => onOverride(reason.trim())}
            >
              <span className="leading-none pt-px">{ui.tasks.overrideGate}</span>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Удобная обёртка над `BlockedTransitionDialog` для `WorkflowTransition`. */
export function BlockedWorkflowTransitionDialog({
  transition,
  submitting,
  gate,
  onClose,
  onOverride,
}: {
  transition: WorkflowTransition | null;
  submitting: boolean;
  gate?: GateDetailsHost;
  onClose: () => void;
  onOverride: (transition: WorkflowTransition, reason: string) => void;
}) {
  return (
    <BlockedTransitionDialog
      title={transition?.name ?? null}
      reasons={transition?.blockedBy ?? []}
      canOverride={transition?.canOverride ?? false}
      submitting={submitting}
      gate={gate}
      onClose={onClose}
      onOverride={(reason) => {
        if (transition) onOverride(transition, reason);
      }}
    />
  );
}
