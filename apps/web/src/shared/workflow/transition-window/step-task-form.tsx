import type { StepInputDescriptor, StepTaskInput } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Textarea } from '@nodus/ui/components/textarea';

import { DateTimePicker } from '../../ui/date-time-picker.js';
import { PeopleField } from '../../ui/people-field.js';

type FormDescriptor = NonNullable<StepInputDescriptor['form']>;

/** Ввод формы задачи шага: введённое поверх значений шаблона. */
export function stepTaskValue(
  form: FormDescriptor,
  task: StepTaskInput | undefined,
): StepTaskInput {
  return { ...form.defaults, ...(task ?? {}) };
}

/**
 * Форма создаваемой задачи в окне шага (#463, «Полная форма» поручения):
 * название, описание, исполнитель, соисполнители, наблюдатели, срок —
 * значения шаблона подставлены (название — текст резолюции, срок — срок
 * письма), человек правит. Обязательность формы типа проверяет сервер
 * тем же правилом, что у «Создать задачу».
 */
export function StepTaskForm({
  form,
  task,
  disabled,
  onChange,
}: {
  form: FormDescriptor;
  task: StepTaskInput | undefined;
  disabled: boolean;
  onChange: (task: StepTaskInput) => void;
}) {
  const value = stepTaskValue(form, task);
  const set = (next: Partial<StepTaskInput>) => onChange({ ...value, ...next });
  const toggle = (ids: readonly string[] | undefined, id: string) => {
    const list = ids ?? [];
    return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  };
  const t = ui.tasks;

  return (
    <div className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2.5">
      <label className="col-span-2 flex min-w-0 flex-col gap-1">
        <span className="text-xs text-muted-foreground">{t.fieldTitle}</span>
        <Input
          autoFocus
          value={value.title ?? ''}
          maxLength={200}
          disabled={disabled}
          onChange={(e) => set({ title: e.target.value })}
        />
      </label>
      <label className="col-span-2 flex min-w-0 flex-col gap-1">
        <span className="text-xs text-muted-foreground">{t.description}</span>
        <Textarea
          value={value.description ?? ''}
          maxLength={5000}
          disabled={disabled}
          onChange={(e) => set({ description: e.target.value })}
          className="min-h-16 text-sm [field-sizing:content]"
        />
      </label>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs text-muted-foreground">{t.assignee}</span>
        <PeopleField
          selectedIds={value.assigneeId ? [value.assigneeId] : []}
          placeholder={ui.automation.templates.window.assigneeMissing}
          ariaLabel={t.assignee}
          disabled={disabled}
          onToggle={(id) => set({ assigneeId: id })}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs text-muted-foreground">{t.deadline}</span>
        <DateTimePicker
          value={value.deadline ? new Date(value.deadline) : null}
          onChange={(date) => set({ deadline: date ? date.toISOString() : undefined })}
          ariaLabel={t.deadline}
          clearLabel={t.removeDeadline}
        >
          <Button type="button" variant="outline" disabled={disabled} className="justify-start">
            {value.deadline
              ? new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' }).format(
                  new Date(value.deadline),
                )
              : ui.common.noDeadline}
          </Button>
        </DateTimePicker>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs text-muted-foreground">{t.participants}</span>
        <PeopleField
          selectedIds={value.coexecutorIds ?? []}
          placeholder={ui.common.notSet}
          ariaLabel={t.participants}
          disabled={disabled}
          onToggle={(id) => set({ coexecutorIds: toggle(value.coexecutorIds, id) })}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs text-muted-foreground">{t.watchers}</span>
        <PeopleField
          selectedIds={value.observerIds ?? []}
          placeholder={ui.common.notSet}
          ariaLabel={t.watchers}
          disabled={disabled}
          onToggle={(id) => set({ observerIds: toggle(value.observerIds, id) })}
        />
      </div>
    </div>
  );
}
