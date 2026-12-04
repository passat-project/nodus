import { useState } from 'react';
import type { WorkflowTransition } from '@nodus/contracts';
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

import { gateReasonsText } from '../../../shared/tasks/transition-error.js';

/**
 * Диалог заблокированного перехода письма без формы (BIZ-04):
 * показывает причины блокировки и, при наличии права `canOverride`,
 * поле причины с кнопкой обхода гейта.
 */
export function LetterBlockedTransitionDialog({
  transition,
  submitting,
  onClose,
  onOverride,
}: {
  transition: WorkflowTransition | null;
  submitting: boolean;
  onClose: () => void;
  onOverride: (transition: WorkflowTransition, reason: string) => void;
}) {
  const [reason, setReason] = useState('');

  const handleClose = () => {
    setReason('');
    onClose();
  };

  return (
    <Dialog open={transition !== null} onOpenChange={(next) => (!next ? handleClose() : undefined)}>
      <DialogContent
        className="sm:max-w-lg"
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>
            {transition?.name} — {ui.tasks.transitionBlocked.toLowerCase()}
          </DialogTitle>
          <DialogDescription>{ui.tasks.transitionBlockedHint}</DialogDescription>
        </DialogHeader>
        {transition ? (
          <p className="text-sm text-foreground">{gateReasonsText(transition.blockedBy)}</p>
        ) : null}
        {transition?.canOverride ? (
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
          {transition?.canOverride ? (
            <Button
              variant="outline"
              disabled={!reason.trim() || submitting}
              onClick={() => onOverride(transition, reason.trim())}
            >
              <span className="leading-none pt-px">{ui.tasks.overrideGate}</span>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
