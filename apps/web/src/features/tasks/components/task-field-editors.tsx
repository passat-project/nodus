import { Check, ChevronDown } from 'lucide-react';
import { useState } from 'react';
import type { StageColor, TaskDetail, TaskPriority } from '@nodus/contracts';
import { isOpenState, taskPrioritySchema, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { useFieldLock } from '../../../shared/forms/field-lock-ui.js';
import { formatDuration } from '../../../shared/lib/minutes.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import { DateTimePicker } from '../../../shared/ui/date-time-picker.js';
import { DeadlineChip } from '../../../shared/ui/deadline-chip.js';
import { DurationInput } from '../../../shared/ui/duration-input.js';
import { useShiftSubtaskDeadlines, useUpdateTask } from '../api/task-edit-api.js';
import type { TaskFieldLock } from '@nodus/contracts';

/** Кликабельное значение поля: та же строка, ховер-подложка (без рамок —
 *  канон полей-строк карточки). */
const valueButton =
  '-mx-1 inline-flex h-6 max-w-full items-center gap-1 rounded-md px-1 transition-colors hover:bg-accent';

/** Единый крупный чип в рамочке для полей-перечислений карточки (как у «Статуса»). */
const valueChip =
  'inline-flex h-6 max-w-full items-center gap-1.5 rounded border px-1.5 font-mono text-label font-medium tracking-[0.08em] transition-colors';

/** Цвет приоритета в общей палитре чипов/точек `stageTone`. */
const priorityStageColor: Record<TaskPriority, StageColor> = {
  low: 'neutral',
  normal: 'info',
  high: 'warning',
  urgent: 'danger',
};

/** Срок: чип — триггер календаря (DateTimePicker). Сдвиг срока родителя
 *  предлагает сдвинуть сроки открытых подзадач на тот же интервал (каскад
 *  #311, модель MS Project/Битрикс24 «сдвинуть связанные»). */
/** Срок карточки. `required` — обязательное при создании поле типа (#432):
 *  очистка недоступна, сервер ответил бы 422. */
export function TaskDeadlineField({
  task,
  required = false,
  lock,
}: {
  task: TaskDetail;
  required?: boolean;
  /** Замок срока (#496): без `canEdit` — только чтение, иначе причина. */
  lock?: TaskFieldLock;
}) {
  const update = useUpdateTask(task.id);
  const shift = useShiftSubtaskDeadlines();
  const { editable, request, dialog } = useFieldLock(lock);
  const [cascade, setCascade] = useState<{ id: string; deadline: string }[] | null>(null);

  if (!task.access.canEdit || !editable) {
    return <DeadlineChip deadline={task.deadline} state={task.stage.systemState} />;
  }

  function onChange(next: Date | null) {
    const deadline = next?.toISOString() ?? null;
    if (required && deadline === null) return;
    if (deadline === task.deadline) return;
    request((reason) => {
      update.mutate({ deadline, ...(reason ? { lockReason: reason } : {}) });
      if (!next || !task.deadline) return;
      const delta = next.getTime() - Date.parse(task.deadline);
      const moved = task.subtasks
        .filter((s) => s.deadline && isOpenState(s.stage.systemState))
        .map((s) => ({
          id: s.id,
          deadline: new Date(Date.parse(s.deadline ?? '') + delta).toISOString(),
        }));
      if (moved.length > 0 && delta !== 0) setCascade(moved);
    });
  }

  return (
    <>
      {dialog}
      <DateTimePicker
        value={task.deadline ? new Date(task.deadline) : null}
        onChange={onChange}
        ariaLabel={ui.tasks.deadline}
        clearLabel={required ? undefined : ui.tasks.removeDeadline}
      >
        <button type="button" className={valueButton}>
          <DeadlineChip deadline={task.deadline} state={task.stage.systemState} />
        </button>
      </DateTimePicker>
      <Dialog open={cascade !== null} onOpenChange={(open) => !open && setCascade(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{ui.tasks.cascadeTitle}</DialogTitle>
            <DialogDescription>{ui.tasks.cascadeText}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setCascade(null)}>
              {ui.tasks.cascadeKeep}
            </Button>
            <Button
              onClick={() => {
                if (cascade) shift.mutate(cascade);
                setCascade(null);
              }}
            >
              {ui.tasks.cascadeShift} · {cascade?.length}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function TaskPriorityField({ task, lock }: { task: TaskDetail; lock?: TaskFieldLock }) {
  const isMobile = useIsMobile();
  const [sheetOpen, setSheetOpen] = useState(false);
  const update = useUpdateTask(task.id);
  const { editable, request, dialog } = useFieldLock(lock);
  const tone = stageTone[priorityStageColor[task.priority]];
  const label = ui.tasks.priority[task.priority];

  if (!task.access.canEdit || !editable) {
    return (
      <span className={cn(valueChip, tone.chip)}>
        <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', tone.dot)} />
        <span className="truncate">{label}</span>
      </span>
    );
  }

  const pickPriority = (p: TaskPriority) => {
    setSheetOpen(false);
    if (p === task.priority) return;
    request((reason) => update.mutate({ priority: p, ...(reason ? { lockReason: reason } : {}) }));
  };

  const triggerClass = cn(
    valueChip,
    tone.chip,
    'cursor-pointer hover:brightness-125 data-[state=open]:brightness-125',
  );

  if (isMobile) {
    return (
      <>
        {dialog}
        <button
          type="button"
          aria-label={ui.tasks.fieldPriority}
          onClick={() => setSheetOpen(true)}
          className={triggerClass}
        >
          <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', tone.dot)} />
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3 shrink-0 opacity-70" strokeWidth={1.75} />
        </button>
        <AdaptiveSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          title={ui.mobile.sheet.priorityTitle}
        >
          <div className="flex flex-col gap-0.5 p-2">
            {taskPrioritySchema.options.map((p: TaskPriority) => {
              const pTone = stageTone[priorityStageColor[p]];
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => pickPriority(p)}
                  className="flex min-h-12 w-full items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
                >
                  <span aria-hidden className={cn('size-2 shrink-0 rounded-full', pTone.dot)} />
                  <span className="min-w-0 flex-1 truncate">{ui.tasks.priority[p]}</span>
                  {p === task.priority ? (
                    <Check className="size-4 shrink-0 text-primary" strokeWidth={2} />
                  ) : null}
                </button>
              );
            })}
          </div>
        </AdaptiveSheet>
      </>
    );
  }

  return (
    <>
      {dialog}
      <DropdownMenu>
        <DropdownMenuTrigger aria-label={ui.tasks.fieldPriority} className={triggerClass}>
          <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', tone.dot)} />
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3 shrink-0 opacity-70" strokeWidth={1.75} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          {taskPrioritySchema.options.map((p: TaskPriority) => {
            const pTone = stageTone[priorityStageColor[p]];
            return (
              <DropdownMenuItem key={p} onSelect={() => pickPriority(p)}>
                <span aria-hidden className={cn('size-2 shrink-0 rounded-full', pTone.dot)} />
                <span className="truncate">{ui.tasks.priority[p]}</span>
                {p === task.priority ? (
                  <Check className="ml-auto size-3.5 shrink-0 text-port" strokeWidth={2} />
                ) : null}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** Плановое время: текст «2 ч 30 м», правка — умный ввод длительности (#1265). */
export function TaskPlannedField({ task, lock }: { task: TaskDetail; lock?: TaskFieldLock }) {
  const update = useUpdateTask(task.id);
  const { editable, request, dialog } = useFieldLock(lock);
  const [editing, setEditing] = useState(false);
  const shown =
    task.plannedMinutes !== null
      ? formatDuration(task.plannedMinutes, ui.tasks.hoursShort, ui.tasks.minutesShort)
      : ui.common.notSet;
  const text = <span className="font-mono text-label-sm tabular-nums">{shown}</span>;
  if (!task.access.canEdit || !editable) return text;

  /** Сохранение нового значения с учётом замка поля и выход из режима правки. */
  function commit(minutes: number | null) {
    setEditing(false);
    if (minutes === task.plannedMinutes) return;
    request((reason) =>
      update.mutate({ plannedMinutes: minutes, ...(reason ? { lockReason: reason } : {}) }),
    );
  }

  return (
    <>
      {dialog}
      {editing ? (
        <DurationInput
          autoFocus
          value={task.plannedMinutes}
          onCommit={commit}
          onCancel={() => setEditing(false)}
          ariaLabel={ui.tasks.plannedTime}
          placeholder={ui.tasks.plannedPlaceholder}
          errorPlacement="floating"
          className="-mx-1 h-6 w-36 rounded-md bg-accent/50 px-1 text-label-sm shadow-none"
        />
      ) : (
        <button type="button" className={valueButton} onClick={() => setEditing(true)}>
          {text}
        </button>
      )}
    </>
  );
}
