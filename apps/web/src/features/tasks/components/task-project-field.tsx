import { ChevronDown, X } from 'lucide-react';
import type { TaskDetail, TaskFieldLock } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useFieldLock } from '../../../shared/forms/field-lock-ui.js';
import { identityTone } from '../../../shared/ui/identity-tone.js';
import { ProjectPicker } from '../../../shared/ui/project-picker.js';
import { useUpdateTask } from '../api/task-edit-api.js';

/**
 * Поле «Проект» в карточке задачи: клик по названию проекта открывает карточку
 * проекта; при праве правки рядом доступна кнопка выбора/смены проекта и
 * отвязки (если поле не обязательное), а у задачи без проекта — выбор прямо
 * по клику на «Не указано».
 */
export function TaskProjectField({
  task,
  required = false,
  lock,
}: {
  task: TaskDetail;
  required?: boolean;
  lock?: TaskFieldLock;
}) {
  const openCard = useOpenCard();
  const update = useUpdateTask(task.id);
  const { editable, request, dialog } = useFieldLock(lock);
  const canEdit = task.access.canEdit && editable;

  /** Сохраняет перепривязку задачи к выбранному проекту (или отвязку при `null`). */
  function handleChange(nextProjectId: string | undefined) {
    const next = nextProjectId ?? null;
    if (required && next === null) return;
    if (next === (task.project?.id ?? null)) return;
    request((reason) =>
      update.mutate({ projectId: next, ...(reason ? { lockReason: reason } : {}) }),
    );
  }

  if (!canEdit) {
    return task.project ? (
      <button
        type="button"
        title={task.project.name}
        className="flex min-w-0 items-center gap-1.5 text-sm text-info hover:underline"
        onClick={() => openCard({ kind: 'project', id: task.project?.id ?? '' })}
      >
        <span
          aria-hidden
          className={`size-1.5 shrink-0 rounded-full ${identityTone[task.project.color].dot}`}
        />
        <span className="truncate">{task.project.name}</span>
      </button>
    ) : (
      <span>{ui.common.notSet}</span>
    );
  }

  if (!task.project) {
    return (
      <>
        {dialog}
        <ProjectPicker
          value={undefined}
          onChange={handleChange}
          ariaLabel={ui.tasks.project}
          width="inline"
        >
          <button
            type="button"
            aria-label={ui.tasks.project}
            className="-mx-1 inline-flex h-6 max-w-full items-center gap-1 rounded-md px-1 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <span className="truncate">{ui.common.notSet}</span>
            <ChevronDown className="size-3 shrink-0 opacity-70" strokeWidth={1.75} />
          </button>
        </ProjectPicker>
      </>
    );
  }

  return (
    <>
      {dialog}
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          title={task.project.name}
          className="flex min-w-0 items-center gap-1.5 text-sm text-info hover:underline"
          onClick={() => openCard({ kind: 'project', id: task.project?.id ?? '' })}
        >
          <span
            aria-hidden
            className={`size-1.5 shrink-0 rounded-full ${identityTone[task.project.color].dot}`}
          />
          <span className="truncate">{task.project.name}</span>
        </button>
        <ProjectPicker
          value={task.project.id}
          onChange={handleChange}
          ariaLabel={ui.tasks.project}
          width="inline"
        >
          <button
            type="button"
            aria-label={ui.tasks.project}
            title={ui.tasks.project}
            className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ChevronDown className="size-3" strokeWidth={1.75} />
          </button>
        </ProjectPicker>
        {!required ? (
          <button
            type="button"
            aria-label={ui.filters.reset}
            title={ui.tasks.noProject}
            onClick={() => handleChange(undefined)}
            className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="size-3" strokeWidth={1.75} />
          </button>
        ) : null}
      </div>
    </>
  );
}
