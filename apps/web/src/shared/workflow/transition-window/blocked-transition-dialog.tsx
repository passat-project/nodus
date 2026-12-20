import { useEffect, useState } from 'react';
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

import { gateReasonsText } from '../../tasks/transition-error.js';
import { TransitionGateDetails, type GateDetailsHost } from './gate-details.js';
import { OverrideConfirmDialog, unmetReasonLabels } from './override-confirm-dialog.js';

/**
 * Общий диалог заблокированной кнопки процесса без окна (#856, BIZ-04, #1449):
 * показывает причины блокировки (со ссылками на записи-нарушители и именами
 * незаполненных полей, если передан `gate`), а при праве `canOverride` —
 * основную кнопку действия, открывающую компактное окно причины обхода поверх.
 * Используется в карточках писем, проектов и папок.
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
  const [overrideOpen, setOverrideOpen] = useState(false);

  useEffect(() => {
    if (title === null) setOverrideOpen(false);
  }, [title]);

  const handleClose = () => {
    if (submitting) return;
    setOverrideOpen(false);
    onClose();
  };

  const unmetItems = unmetReasonLabels(reasons, gate?.definitions ?? []);

  return (
    <>
      <Dialog open={title !== null} onOpenChange={(next) => (!next ? handleClose() : undefined)}>
        <DialogContent
          className="sm:max-w-lg"
          showCloseButton={false}
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            if (submitting) event.preventDefault();
          }}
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
          <DialogFooter>
            <Button variant="ghost" onClick={handleClose} disabled={submitting}>
              <span className="optical-center">{ui.common.close}</span>
            </Button>
            {canOverride && title ? (
              <Button disabled={submitting} onClick={() => setOverrideOpen(true)}>
                <span className="optical-center">{title}</span>
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <OverrideConfirmDialog
        open={overrideOpen && title !== null}
        unmetItems={unmetItems}
        submitting={submitting}
        backLabel={ui.tasks.overrideDialog.backToDetails}
        onBack={() => setOverrideOpen(false)}
        onConfirm={(reason) => {
          setOverrideOpen(false);
          onOverride(reason);
        }}
      />
    </>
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
