import { useMemo, useState } from 'react';
import type {
  CustomFieldRef,
  CustomFieldValue,
  StepInputDescriptor,
  StepTaskInput,
} from '@nodus/contracts';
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

/** Сливает ссылки пользовательских полей без дублей (приоритет у свежих). */
function mergeFieldRefs(
  prev: readonly CustomFieldRef[],
  added: readonly CustomFieldRef[],
): CustomFieldRef[] {
  if (added.length === 0) return [...prev];
  const byKey = new Map<string, CustomFieldRef>();
  for (const r of prev) byKey.set(`${r.kind}:${r.id}`, r);
  for (const r of added) byKey.set(`${r.kind}:${r.id}`, r);
  return [...byKey.values()];
}

/** Ввод формы задачи шага: после первого изменения `customFields` дефолты не подмешиваются повторно. */
export function stepTaskValue(
  form: FormDescriptor,
  task: StepTaskInput | undefined,
): StepTaskInput {
  const hasCustomFields = task?.customFields !== undefined;
  return {
    ...form.defaults,
    ...(task ?? {}),
    ...(hasCustomFields
      ? { customFields: task.customFields }
      : form.defaults.customFields
        ? { customFields: { ...form.defaults.customFields } }
        : {}),
  };
}

/** Проверка полноты формы задачи шага (`hideTitle`, `assigneeRequired`, системные и `cf.*` обязательные слоты, #557). */
export function isStepTaskFormComplete(
  form: FormDescriptor,
  task: StepTaskInput | undefined,
  assigneeRequired = false,
): boolean {
  const value = stepTaskValue(form, task);
  if (!isTitleHidden(form.creation) && !value.title?.trim()) return false;
  if (assigneeRequired && !value.assigneeId) return false;
  const cf = value.customFields ?? {};
  for (const slot of creationSlots(form.creation)) {
    if (slot.preset !== null || !slot.required) continue;
    if (slot.key === 'description' && !value.description?.trim()) return false;
    if (slot.key === 'assignee' && !value.assigneeId) return false;
    if (slot.key === 'deadline' && !value.deadline) return false;
    const fieldId = customFieldIdOfKey(slot.key);
    if (fieldId && !isCustomFieldValueFilled(cf[fieldId])) return false;
  }
  return true;
}

/**
 * Форма создаваемой задачи в окне шага (#463, #557):
 * системные поля (с учётом подписей и обязательности слотов формы создания)
 * и видимые атрибуты (`cf.*`); при `hideTitle: true` поле названия скрывается.
 */
export function StepTaskForm({
  form,
  task,
  assigneeRequired = false,
  disabled,
  onChange,
}: {
  form: FormDescriptor;
  task: StepTaskInput | undefined;
  /** Шаблон задачи требует выбора исполнителя в окне (`assignee: { kind: 'ask' }`). */
  assigneeRequired?: boolean;
  disabled: boolean;
  onChange: (task: StepTaskInput) => void;
}) {
  const value = stepTaskValue(form, task);
  const titleHidden = isTitleHidden(form.creation);
  const slots = useMemo(() => creationSlots(form.creation), [form.creation]);
  const slotByKey = useMemo(() => new Map(slots.map((slot) => [slot.key, slot])), [slots]);
  const visibleCfSlots = useMemo(
    () =>
      slots
        .filter((slot) => slot.preset === null && customFieldIdOfKey(slot.key) !== null)
        .map((slot) => ({ slot, fieldId: customFieldIdOfKey(slot.key)! })),
    [slots],
  );
  const { data: taskDefs = [] } = useCustomFieldDefinitions('task', visibleCfSlots.length > 0);
  const defById = useMemo(() => new Map(taskDefs.map((d) => [d.id, d])), [taskDefs]);
  // Накапливаем refs из `onCommit` (для enum/letter/user/record-полей), чтобы выбранные
  // значения не показывались как «Запись недоступна».
  const [pickedRefs, setPickedRefs] = useState<CustomFieldRef[]>([]);
  const refs = useMemo(() => {
    const defaults = taskDefs.flatMap((d) => d.defaultRefs ?? []);
    return mergeFieldRefs(defaults, pickedRefs);
  }, [taskDefs, pickedRefs]);

  const set = (next: Partial<StepTaskInput>) => onChange({ ...value, ...next });
  const setCustomField = (
    fieldId: string,
    val: CustomFieldValue | null,
    committedRefs?: readonly CustomFieldRef[],
  ) => {
    if (committedRefs && committedRefs.length > 0) {
      setPickedRefs((prev) => mergeFieldRefs(prev, committedRefs));
    }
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
  const descSlot = slotByKey.get('description');
  const assigneeSlot = slotByKey.get('assignee');
  const deadlineSlot = slotByKey.get('deadline');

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
        <span className="text-xs text-muted-foreground">
          {descSlot?.label ?? t.description}
          {descSlot?.required ? (
            <span className="ml-0.5 text-sm font-semibold leading-none text-danger">*</span>
          ) : null}
        </span>
        <Textarea
          value={value.description ?? ''}
          maxLength={5000}
          disabled={disabled}
          onChange={(e) => set({ description: e.target.value })}
          className="min-h-16 text-sm [field-sizing:content]"
        />
      </label>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs text-muted-foreground">
          {assigneeSlot?.label ?? t.assignee}
          {assigneeSlot?.required || assigneeRequired ? (
            <span className="ml-0.5 text-sm font-semibold leading-none text-danger">*</span>
          ) : null}
        </span>
        <PeopleField
          selectedIds={value.assigneeId ? [value.assigneeId] : []}
          placeholder={ui.automation.templates.window.assigneeMissing}
          ariaLabel={assigneeSlot?.label ?? t.assignee}
          disabled={disabled}
          onToggle={(id) => set({ assigneeId: id })}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs text-muted-foreground">
          {deadlineSlot?.label ?? t.deadline}
          {deadlineSlot?.required ? (
            <span className="ml-0.5 text-sm font-semibold leading-none text-danger">*</span>
          ) : null}
        </span>
        <DateTimePicker
          value={value.deadline ? new Date(value.deadline) : null}
          onChange={(date) => set({ deadline: date ? date.toISOString() : undefined })}
          ariaLabel={deadlineSlot?.label ?? t.deadline}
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
              {slot.required ? (
                <span className="ml-0.5 text-sm font-semibold leading-none text-danger">*</span>
              ) : null}
            </span>
            <CustomFieldEditor
              definition={def}
              value={value.customFields?.[fieldId]}
              refs={refs}
              disabled={disabled}
              variant="form"
              onCommit={(val, committedRefs) => setCustomField(fieldId, val, committedRefs)}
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
