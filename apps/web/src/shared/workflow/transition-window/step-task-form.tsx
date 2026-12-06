import { useMemo } from 'react';
import type { CustomFieldValue, StepInputDescriptor, StepTaskInput } from '@nodus/contracts';
import {
  creationSlots,
  customFieldIdOfKey,
  isCustomFieldValueFilled,
  isTitleHidden,
  ui,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Textarea } from '@nodus/ui/components/textarea';

import { useCustomFieldDefinitions } from '../../custom-fields/queries.js';
import { CustomFieldEditor } from '../../custom-fields/value-editor.js';
import { DateTimePicker } from '../../ui/date-time-picker.js';
import { PeopleField } from '../../ui/people-field.js';

type FormDescriptor = NonNullable<StepInputDescriptor['form']>;

/** Ввод формы задачи шага: введённое поверх значений шаблона. */
export function stepTaskValue(
  form: FormDescriptor,
  task: StepTaskInput | undefined,
): StepTaskInput {
  return {
    ...form.defaults,
    ...(task ?? {}),
    ...(form.defaults.customFields || task?.customFields
      ? {
          customFields: {
            ...(form.defaults.customFields ?? {}),
            ...(task?.customFields ?? {}),
          },
        }
      : {}),
  };
}

/** Проверка полноты формы задачи шага (учитывает `hideTitle` и обязательные `cf.*` слоты, #557). */
export function isStepTaskFormComplete(
  form: FormDescriptor,
  task: StepTaskInput | undefined,
): boolean {
  const value = stepTaskValue(form, task);
  if (!isTitleHidden(form.creation) && !value.title?.trim()) return false;
  const cf = value.customFields ?? {};
  for (const slot of creationSlots(form.creation)) {
    if (slot.preset !== null || !slot.required) continue;
    const fieldId = customFieldIdOfKey(slot.key);
    if (fieldId && !isCustomFieldValueFilled(cf[fieldId])) return false;
  }
  return true;
}

/**
 * Форма создаваемой задачи в окне шага (#463, #557):
 * системные поля + видимые атрибуты формы создания типа задачи (`cf.*`);
 * при `hideTitle: true` поле названия скрывается (вычисляется сервером).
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
  const titleHidden = isTitleHidden(form.creation);
  const visibleCfSlots = useMemo(
    () =>
      creationSlots(form.creation)
        .filter((slot) => slot.preset === null && customFieldIdOfKey(slot.key) !== null)
        .map((slot) => ({ slot, fieldId: customFieldIdOfKey(slot.key)! })),
    [form.creation],
  );
  const { data: taskDefs = [] } = useCustomFieldDefinitions('task', visibleCfSlots.length > 0);
  const defById = useMemo(() => new Map(taskDefs.map((d) => [d.id, d])), [taskDefs]);

  const set = (next: Partial<StepTaskInput>) => onChange({ ...value, ...next });
  const setCustomField = (fieldId: string, val: CustomFieldValue | null) => {
    const nextCf: Record<string, CustomFieldValue> = { ...(value.customFields ?? {}) };
    if (val === null) delete nextCf[fieldId];
    else nextCf[fieldId] = val;
    set({ customFields: nextCf });
  };
  const toggle = (ids: readonly string[] | undefined, id: string) => {
    const list = ids ?? [];
    return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  };
  const t = ui.tasks;

  return (
    <div className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2.5">
      {titleHidden ? null : (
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
      )}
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
      {visibleCfSlots.map(({ slot, fieldId }) => {
        const def = defById.get(fieldId);
        if (!def || def.type === 'counter') return null;
        const fullWidth = def.type === 'long_text' || def.type === 'link';
        return (
          <div
            key={fieldId}
            className={
              fullWidth ? 'col-span-2 flex min-w-0 flex-col gap-1' : 'flex min-w-0 flex-col gap-1'
            }
          >
            <span className="text-xs text-muted-foreground">
              {slot.label ?? def.name}
              {slot.required ? <span className="ml-0.5 text-danger">*</span> : null}
            </span>
            <CustomFieldEditor
              definition={def}
              value={value.customFields?.[fieldId]}
              refs={[]}
              disabled={disabled}
              variant="form"
              onCommit={(val) => setCustomField(fieldId, val)}
            />
          </div>
        );
      })}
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
