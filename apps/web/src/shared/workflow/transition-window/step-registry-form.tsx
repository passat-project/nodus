import { useMemo, useState } from 'react';
import {
  isCustomFieldValueFilled,
  isFieldFormSlot,
  type CustomFieldRef,
  type CustomFieldValue,
  type StepInputDescriptor,
} from '@nodus/contracts';

import { useCustomFieldDefinitions } from '../../custom-fields/queries.js';
import { CustomFieldEditor } from '../../custom-fields/value-editor.js';

type RegistryFormDescriptor = NonNullable<StepInputDescriptor['registryForm']>;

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

/** Эффективные значения формы строки реестра: после правок дефолты не воскрешают очищенные поля. */
export function stepRegistryValue(
  descriptor: RegistryFormDescriptor,
  values: Readonly<Record<string, CustomFieldValue>> | undefined,
): Record<string, CustomFieldValue> {
  return values !== undefined ? { ...values } : { ...(descriptor.defaults ?? {}) };
}

/**
 * Проверяет заполненность обязательных пользовательских полей формы строки реестра
 * в окне нажатия (`add_registry_row` с `form: true`, #557).
 * Поля из `lockedFieldIds` (заполняются шагом автоматически) не проверяются.
 */
export function isRegistryFormComplete(
  descriptor: RegistryFormDescriptor,
  values: Readonly<Record<string, CustomFieldValue>> | undefined,
): boolean {
  const locked = new Set(descriptor.lockedFieldIds);
  const current = stepRegistryValue(descriptor, values);
  for (const slot of descriptor.form.fields) {
    if (!isFieldFormSlot(slot)) continue;
    if (slot.state !== 'required' || locked.has(slot.fieldId)) continue;
    if (!isCustomFieldValueFilled(current[slot.fieldId])) return false;
  }
  return true;
}

/**
 * Форма ввода колонок новой строки реестра в окне шага (`add_registry_row` с `form: true`, #557):
 * показывает все видимые поля формы реестра, кроме предзаполняемых шагом (`lockedFieldIds`),
 * счётчиков и формульных колонок; использует единый `CustomFieldEditor` с сохранением `refs`.
 */
export function StepRegistryForm({
  registryForm,
  values,
  disabled,
  onChange,
}: {
  registryForm: RegistryFormDescriptor;
  values: Readonly<Record<string, CustomFieldValue>> | undefined;
  disabled: boolean;
  onChange: (next: Record<string, CustomFieldValue>) => void;
}) {
  const { data: allDefs = [] } = useCustomFieldDefinitions('registry');
  const locked = useMemo(() => new Set(registryForm.lockedFieldIds), [registryForm.lockedFieldIds]);
  const defById = useMemo(
    () =>
      new Map(
        allDefs
          .filter((d) => d.bindings.registryIds.includes(registryForm.registryId))
          .map((d) => [d.id, d]),
      ),
    [allDefs, registryForm.registryId],
  );

  // Накапливаем refs из `onCommit`, чтобы выбранные справочные и ссылочные значения
  // отображались именем записи, а не как «Запись недоступна».
  const [pickedRefs, setPickedRefs] = useState<CustomFieldRef[]>([]);
  const refs = useMemo(() => {
    const defaults = [...defById.values()].flatMap((d) => d.defaultRefs ?? []);
    return mergeFieldRefs(defaults, pickedRefs);
  }, [defById, pickedRefs]);

  const visibleSlots = useMemo(() => {
    const slots = registryForm.form.fields.filter(isFieldFormSlot);
    return slots.filter((slot) => {
      if (slot.state === 'hidden' || locked.has(slot.fieldId)) return false;
      const def = defById.get(slot.fieldId);
      if (!def) return false;
      if (def.type === 'counter') return false;
      if (def.bindingFormulas?.[registryForm.registryId]) return false;
      return true;
    });
  }, [registryForm.form.fields, registryForm.registryId, locked, defById]);

  const current = stepRegistryValue(registryForm, values);

  if (visibleSlots.length === 0) return null;

  return (
    <div className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2.5">
      {visibleSlots.map((slot) => {
        const def = defById.get(slot.fieldId)!;
        const fullWidth = slot.width === 'full' || def.type === 'long_text' || def.type === 'link';
        return (
          <div
            key={slot.fieldId}
            className={
              fullWidth ? 'col-span-2 flex min-w-0 flex-col gap-1' : 'flex min-w-0 flex-col gap-1'
            }
          >
            <span className="text-xs text-muted-foreground">
              {def.name}
              {slot.state === 'required' ? (
                <span className="ml-0.5 text-sm font-semibold leading-none text-danger">*</span>
              ) : null}
            </span>
            <CustomFieldEditor
              definition={def}
              value={current[slot.fieldId]}
              refs={refs}
              disabled={disabled}
              variant="form"
              onCommit={(val, committedRefs) => {
                if (committedRefs && committedRefs.length > 0) {
                  setPickedRefs((prev) => mergeFieldRefs(prev, committedRefs));
                }
                const next = { ...current };
                if (val === null) delete next[slot.fieldId];
                else next[slot.fieldId] = val;
                onChange(next);
              }}
            />
          </div>
        );
      })}
    </div>
  );
}
