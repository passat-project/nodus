import type { CustomFieldRef, CustomFieldValues } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import { CustomFieldEditor } from '../../../shared/custom-fields/value-editor.js';
import { ProfileField } from './employee-profile-dialog-field.js';
import { ProfileSectionHeading } from './profile-section-heading.js';

/**
 * Секция «Кастомные атрибуты» окна «Редактировать профиль» (#814): значения
 * всех атрибутов сотрудника последней секцией внизу. Правит только
 * администратор (`directory.manage`); сотрудник в своей карточке видит
 * значения без возможности правки. Нет определений — секции нет; загрузка —
 * скелеты; ошибка реестра — строка с повтором (значения не теряются).
 */
export function EmployeeProfileCustomFields({
  fields,
  refs,
  canManage,
  onChange,
}: {
  /** Значения черновика: отсутствие ключа — «не задано». */
  fields: CustomFieldValues;
  refs: readonly CustomFieldRef[];
  canManage: boolean;
  onChange: (patch: {
    customFields: CustomFieldValues;
    customFieldRefs?: CustomFieldRef[];
  }) => void;
}) {
  const query = useCustomFieldDefinitions('employee');
  const definitions = query.data ?? [];

  if (query.isLoading) {
    return (
      <section className="flex flex-col gap-2.5">
        <ProfileSectionHeading label={ui.employees.customAttributes} />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-2/3" />
      </section>
    );
  }

  if (query.isError) {
    return (
      <section className="flex flex-col gap-2.5">
        <ProfileSectionHeading label={ui.employees.customAttributes} />
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          {ui.customFields.block.loadError}
          <span aria-hidden>·</span>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="rounded px-1 font-medium text-foreground underline-offset-2 hover:underline"
          >
            {ui.customFields.block.retry}
          </button>
        </span>
      </section>
    );
  }

  if (definitions.length === 0) return null;

  function commit(
    fieldId: string,
    value: CustomFieldValues[string] | null,
    picked?: CustomFieldRef[],
  ) {
    const customFields = { ...fields };
    if (value === null) delete customFields[fieldId];
    else customFields[fieldId] = value;
    if (!picked || picked.length === 0) {
      onChange({ customFields });
      return;
    }
    const merged = new Map(refs.map((ref) => [`${ref.kind}:${ref.id}`, ref]));
    for (const ref of picked) merged.set(`${ref.kind}:${ref.id}`, ref);
    onChange({ customFields, customFieldRefs: [...merged.values()] });
  }

  return (
    <section className="flex flex-col gap-2.5">
      <ProfileSectionHeading label={ui.employees.customAttributes} count={definitions.length} />
      <div className="grid grid-cols-1 gap-3 @min-[32rem]:grid-cols-2">
        {definitions.map((definition) => (
          <ProfileField
            key={definition.id}
            label={definition.name}
            hint={definition.hint ?? undefined}
          >
            <CustomFieldEditor
              definition={definition}
              value={fields[definition.id]}
              refs={refs}
              disabled={!canManage}
              variant="form"
              onCommit={(value, picked) => commit(definition.id, value, picked)}
            />
          </ProfileField>
        ))}
      </div>
      {!canManage ? (
        <p className="text-xs text-muted-foreground">{ui.customFields.dialog.kindEmployeeHint}</p>
      ) : null}
    </section>
  );
}
