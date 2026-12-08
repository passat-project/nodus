import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { DialogFooter } from '@nodus/ui/components/dialog';

import { taskCreateSubmitLabel } from './task-create-window-model.js';

/** Нижняя панель кнопок окна создания задачи с поддержкой шагов «Назад / Далее» (#468). */
export function TaskCreateActions({
  disabled,
  fixing,
  fixable,
  missingCount,
  onClose,
  pageIndex = 0,
  pageCount = 1,
  onPrevPage,
  onNextPage,
}: {
  disabled: boolean;
  fixing: boolean;
  fixable: boolean;
  missingCount: number;
  onClose: () => void;
  pageIndex?: number;
  pageCount?: number;
  onPrevPage?: () => void;
  onNextPage?: () => void;
}) {
  const isMultiPage = pageCount > 1;
  const isLastPage = pageIndex >= pageCount - 1;
  return (
    <DialogFooter className="h-12 shrink-0 flex-row items-center justify-end gap-2 px-4">
      <Button size="sm" variant="ghost" type="button" onClick={onClose}>
        {ui.common.cancel}
      </Button>
      {isMultiPage && pageIndex > 0 && onPrevPage ? (
        <Button size="sm" variant="outline" type="button" onClick={onPrevPage}>
          {ui.projectScheme.forms.stepPrev}
        </Button>
      ) : null}
      {isLastPage ? (
        <Button
          key="submit-task"
          size="sm"
          type="submit"
          disabled={disabled}
          aria-describedby={missingCount > 0 ? 'task-create-missing' : undefined}
        >
          {taskCreateSubmitLabel(fixing, fixable)}
        </Button>
      ) : (
        <Button key="next-step" size="sm" type="button" onClick={onNextPage}>
          {ui.projectScheme.forms.stepNext}
        </Button>
      )}
    </DialogFooter>
  );
}
