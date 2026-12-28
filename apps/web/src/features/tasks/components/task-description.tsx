import { Plus } from 'lucide-react';
import { useState } from 'react';
import type { TaskDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { TaskLockBadge, useFieldLock } from '../../../shared/forms/field-lock-ui.js';
import { RichTextEditor } from '../../../shared/rich-text/rich-text-editor.js';
import { RichTextView } from '../../../shared/rich-text/rich-text-view.js';
import { useTaskDraftDirty } from '../../../shared/tasks/task-draft-guard.js';
import { useUpdateTask } from '../api/task-edit-api.js';

/** Описание задачи — правка на месте (модель Jira): клик по тексту
 *  открывает поле, Ctrl+Enter — сохранить, Esc — отмена. Пустое описание
 *  приглашает «Добавить описание»; без права правки — только текст.
 *  Закреплённое описание (#496, Р10): значок у текста; правит постановщик
 *  или право `task.edit_locked` — через окно причины. */
export function TaskDescription({ task }: { task: TaskDetail }) {
  const update = useUpdateTask(task.id);
  const [draft, setDraft] = useState<string | null>(null);
  const lock = task.fieldLocks.find((entry) => entry.key === 'description');
  const stageReadOnly = task.stageReadOnlyKeys?.includes('description') ?? false;
  const field = useFieldLock(lock);
  const canEdit = task.access.canEdit && field.editable && !stageReadOnly;
  const hasUnsavedDraft = draft !== null && draft.trim() !== task.description.trim();
  // Защищаем несохранённый черновик описания от молчаливой потери при закрытии карточки (#1968).
  useTaskDraftDirty('description', hasUnsavedDraft);

  function save() {
    if (draft === null) return;
    const submitted = draft;
    const value = submitted.trim();
    setDraft(null);
    if (value !== task.description) {
      field.request((reason) =>
        update.mutate(
          { description: value, ...(reason ? { lockReason: reason } : {}) },
          {
            // При ошибке сети/500 возвращаем редактор с введённым текстом,
            // сохраняя оптимистичный UI в успешном сценарии (I4, #1968).
            onError: () => {
              setDraft((current) => (current === null ? submitted : current));
            },
          },
        ),
      );
    }
  }

  if (draft !== null) {
    return (
      <div className="flex flex-col gap-2">
        <RichTextEditor
          autoFocus
          value={draft}
          maxLength={5000}
          onChange={setDraft}
          onSubmitShortcut={save}
          onCancelShortcut={() => setDraft(null)}
          placeholder={ui.tasks.descriptionPlaceholder}
          ariaLabel={ui.tasks.description}
          minHeightClass="min-h-24"
        />
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={save} disabled={draft.length > 5000}>
            {ui.common.save}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
            {ui.common.cancel}
          </Button>
        </div>
      </div>
    );
  }

  const badge = lock ? <TaskLockBadge lock={lock} /> : null;

  if (!task.description) {
    return (
      <div className="flex flex-col gap-1">
        {badge}
        {canEdit ? (
          <button
            type="button"
            onClick={() => setDraft('')}
            className="-mx-1 flex items-center gap-1.5 rounded-md px-1 py-0.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Plus className="size-3.5" strokeWidth={1.75} />
            {ui.tasks.addDescription}
          </button>
        ) : null}
        {field.dialog}
      </div>
    );
  }

  // Ссылки в описании кликабельны (клик по ссылке не открывает правку —
  // UrlLink гасит всплытие); клик по тексту — правка на месте.
  return (
    <div className="flex flex-col gap-1">
      {badge}
      {canEdit ? (
        <div
          role="button"
          tabIndex={0}
          title={ui.tasks.descriptionEdit}
          onClick={(e) => {
            if (!e.currentTarget.contains(e.target as Node)) return;
            setDraft(task.description);
          }}
          onKeyDown={(e) => {
            if (!e.currentTarget.contains(e.target as Node)) return;
            if (e.key !== 'Enter') return;
            // Enter на кнопках/ссылках внутри описания (кнопки таблицы, ссылки)
            // — их собственное действие, а не вход в правку (#1702).
            if (e.target instanceof Element && e.target.closest('button, a')) return;
            setDraft(task.description);
          }}
          className="-mx-2 cursor-text rounded-md px-2 py-1 text-foreground/90 transition-colors hover:bg-accent/40"
        >
          <RichTextView markdown={task.description} density="card" />
        </div>
      ) : (
        <div className="text-foreground/90">
          <RichTextView markdown={task.description} density="card" />
        </div>
      )}
      {field.dialog}
    </div>
  );
}
