import { useRef, useState } from 'react';
import { ui } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { useFieldLock } from '../../../shared/forms/field-lock-ui.js';
import { useTaskDraftDirty } from '../../../shared/tasks/task-draft-guard.js';
import { useTaskDetail } from '../api/tasks-api.js';
import { useUpdateTask } from '../api/task-edit-api.js';

/** Название задачи в хроме слайдера (вердикт владельца: главное название —
 *  рядом с X, в теле не дублируется) — правится на месте кликом (модель
 *  Jira/Битрикс24): Enter/blur — сохранить, Esc — отмена. Без права правки —
 *  просто текст. Закреплённое название (#496, Р10) правит постановщик или
 *  право `task.edit_locked` — через окно причины. При потере доступа (403/404)
 *  скрывает кэшированное название задачи без F5 (#1910). */
export function TaskTitle({ taskId }: { taskId: string }) {
  const { data: task, error } = useTaskDetail(taskId);
  const isRevokedOrNotFound =
    error instanceof ApiError && (error.status === 404 || error.status === 403);
  const update = useUpdateTask(taskId);
  const [draft, setDraft] = useState<string | null>(null);
  /** Защита от двойного commit (Enter + немедленный blur при размонтировании). */
  const committedRef = useRef(false);
  const lock = task?.fieldLocks.find((entry) => entry.key === 'title');
  const stageReadOnly = task?.stageReadOnlyKeys?.includes('title') ?? false;
  const field = useFieldLock(lock);
  const canEdit = Boolean(task?.access.canEdit) && field.editable && !stageReadOnly;
  const hasUnsavedDraft =
    Boolean(task) && draft !== null && draft.trim() !== (task?.title.trim() ?? '');
  // Защищаем несохранённый черновик названия при закрытии карточки (#1968).
  useTaskDraftDirty('title', hasUnsavedDraft);

  if (!task || isRevokedOrNotFound) return <>{ui.tasks.task}</>;
  if (!canEdit) return <>{task.title}</>;

  function commit() {
    if (draft === null || committedRef.current) return;
    committedRef.current = true;
    const submitted = draft;
    const value = submitted.trim();
    setDraft(null);
    if (value && task && value !== task.title) {
      field.request((reason) =>
        update.mutate(
          { title: value, ...(reason ? { lockReason: reason } : {}) },
          {
            // При ошибке сохранения возвращаем поле ввода с введённым названием (#1968).
            onError: () => {
              committedRef.current = false;
              setDraft((current) => (current === null ? submitted : current));
            },
          },
        ),
      );
    }
  }

  if (draft !== null) {
    return (
      <input
        autoFocus
        value={draft}
        maxLength={200}
        aria-label={ui.tasks.editTitle}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
          if (e.key === 'Escape') {
            // Esc гасит правку, а не закрывает карточку (SliderPanel слушает Esc).
            e.preventDefault();
            e.stopPropagation();
            committedRef.current = true;
            setDraft(null);
          }
        }}
        // Ширина поля — своя (обёртка хрома подгоняется под содержимое):
        // длинному названию есть где редактироваться.
        className="w-[min(60vw,48rem)] max-w-full min-w-0 rounded-md bg-accent/50 px-1.5 text-lg font-semibold text-foreground outline-none"
      />
    );
  }

  return (
    <>
      {field.dialog}
      <button
        type="button"
        title={ui.tasks.editTitle}
        onClick={() => {
          committedRef.current = false;
          setDraft(task.title);
        }}
        // БЕЗ отрицательных отступов и padding: обёртка хрома (truncate,
        // ширина по содержимому) резала кнопку ровно на отступы — «т…» вместо
        // названия (фидбек владельца #311). Режем только когда не влезает.
        className="block max-w-full cursor-text truncate text-left decoration-muted-foreground/50 decoration-dotted underline-offset-4 hover:underline"
      >
        {task.title}
      </button>
    </>
  );
}
