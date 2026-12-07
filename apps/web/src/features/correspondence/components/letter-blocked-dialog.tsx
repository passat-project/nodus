import type { WorkflowTransition } from '@nodus/contracts';

import { BlockedWorkflowTransitionDialog } from '../../../shared/workflow/transition-window/blocked-transition-dialog.js';

/**
 * Диалог заблокированного перехода письма без формы (BIZ-04):
 * делегирует в общий `BlockedWorkflowTransitionDialog` из `shared/workflow/`.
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
  return (
    <BlockedWorkflowTransitionDialog
      transition={transition}
      submitting={submitting}
      onClose={onClose}
      onOverride={onOverride}
    />
  );
}
