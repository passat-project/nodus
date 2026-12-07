import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { DialogFooter } from '@nodus/ui/components/dialog';

import { taskCreateSubmitLabel } from './task-create-window-model.js';

export function TaskCreateActions({
  disabled,
  fixing,
  fixable,
  missingCount,
  onClose,
}: {
  disabled: boolean;
  fixing: boolean;
  fixable: boolean;
  missingCount: number;
  onClose: () => void;
}) {
  return (
    <DialogFooter className="h-12 shrink-0 flex-row items-center justify-end gap-2 px-4">
      <Button size="sm" variant="ghost" type="button" onClick={onClose}>
        {ui.common.cancel}
      </Button>
      <Button
        size="sm"
        type="submit"
        disabled={disabled}
        aria-describedby={missingCount > 0 ? 'task-create-missing' : undefined}
      >
        {taskCreateSubmitLabel(fixing, fixable)}
      </Button>
    </DialogFooter>
  );
}
