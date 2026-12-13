import {
  isFieldFormSlot,
  type CustomFieldDefinition,
  type CustomFieldRef,
  type CustomFieldValues,
  type ResourceType,
} from '@nodus/contracts';

import { CustomFieldEditor } from '../../../../shared/custom-fields/value-editor.js';
import { FormDecorView, type FormGridItem } from '../../../../shared/forms/form-grid.js';

/** Одна форма из «Автоматизации» для календаря встреч и прямой брони. */
export function resourceFormItems(
  type: ResourceType | undefined | null,
  definitions: readonly CustomFieldDefinition[],
  values: CustomFieldValues,
  refs: CustomFieldRef[],
  onChange: (values: CustomFieldValues, refs: CustomFieldRef[]) => void,
): FormGridItem[] {
  const items: FormGridItem[] = [];
  if (!type) return items;
  const byId = new Map(definitions.map((d) => [d.id, d]));
  for (const slot of type.form.fields) {
    if (!isFieldFormSlot(slot)) {
      items.push({
        id: `decor-${items.length}`,
        width: 'full',
        node: <FormDecorView decor={slot} />,
      });
      continue;
    }
    const def = byId.get(slot.fieldId);
    if (slot.state === 'hidden' || !def) continue;
    items.push({
      id: slot.fieldId,
      width: slot.width ?? 'full',
      node: (
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-foreground">
            {slot.label || def.name}
            {slot.state === 'required' ? <span className="ml-0.5 text-danger">*</span> : null}
          </label>
          <CustomFieldEditor
            definition={def}
            value={values[def.id]}
            refs={refs}
            variant="form"
            autoFocus={false}
            commitOnChange
            onCommit={(value, added) => {
              const next = { ...values };
              if (value === null) delete next[def.id];
              else next[def.id] = value;
              onChange(next, added?.length ? [...refs, ...added] : refs);
            }}
          />
        </div>
      ),
    });
  }
  return items;
}
