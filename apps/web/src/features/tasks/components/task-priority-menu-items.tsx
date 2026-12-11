import { Check } from 'lucide-react';
import type { StageColor, TaskPriority } from '@nodus/contracts';
import { taskPrioritySchema, ui } from '@nodus/contracts';
import { DropdownMenuItem } from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { stageTone } from '../../../shared/ui/board/stage-tone.js';

/** Цвет приоритета в общей палитре чипов/точек `stageTone`. */
export const priorityStageColor: Record<TaskPriority, StageColor> = {
  low: 'neutral',
  normal: 'info',
  high: 'warning',
  urgent: 'danger',
};

/**
 * Пункты меню выбора приоритета: «точка цвета + название (+ галочка у
 * текущего)». Один вид для поля «Приоритет» карточки задачи и для
 * островка массовых действий журнала (#1445) — меню не расходятся.
 * `value` — текущий приоритет (в массовом выборе его нет — галочки нет).
 */
export function TaskPriorityMenuItems({
  value,
  onPick,
}: {
  value?: TaskPriority;
  onPick: (priority: TaskPriority) => void;
}) {
  return taskPrioritySchema.options.map((p: TaskPriority) => (
    <DropdownMenuItem key={p} onSelect={() => onPick(p)}>
      <span
        aria-hidden
        className={cn('size-2 shrink-0 rounded-full', stageTone[priorityStageColor[p]].dot)}
      />
      <span className="truncate">{ui.tasks.priority[p]}</span>
      {p === value ? (
        <Check className="ml-auto size-3.5 shrink-0 text-port" strokeWidth={2} />
      ) : null}
    </DropdownMenuItem>
  ));
}
