import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import type { TaskTreeFieldDef } from '../../../shared/tasks/task-list-row.js';
import type { DataTableField } from '../../../shared/views/data-table.js';
import type { TaskListItem } from '@nodus/contracts';

/** Преобразует плоские колонки `useTaskTableFields` в колонки дерева задач:
 *  в ячейку названия добавляется счётчик свёрнутых потомков `+N` без правки
 *  общего контракта для плоских таблиц других модулей (#1739). */
export function withTaskBranchCount(
  baseFields: readonly DataTableField<TaskListItem>[],
): TaskTreeFieldDef[] {
  return baseFields.map((field) =>
    field.id === 'title'
      ? {
          ...field,
          render: (task, ctx) => (
            <>
              {field.render(task)}
              {ctx.branchCollapsed && (ctx.childCount ?? 0) > 0 ? (
                <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                  +{ctx.childCount}
                </span>
              ) : null}
            </>
          ),
        }
      : field,
  );
}

/** Неразрушающая полоса ошибки догрузки/фонового обновления с кнопкой повтора. */
export function PartialErrorBanner({
  disabled,
  onRetry,
  mobile = false,
}: {
  disabled: boolean;
  onRetry: () => void;
  mobile?: boolean;
}) {
  return (
    <div
      role="alert"
      className={
        mobile
          ? 'flex items-center justify-center gap-2 border-t border-border/60 bg-card px-4 py-2 text-xs text-muted-foreground'
          : 'flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground'
      }
    >
      <span>{ui.common.loadError}</span>
      <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={onRetry}>
        {ui.common.retry}
      </Button>
    </div>
  );
}
