import { Lock } from 'lucide-react';
import type { CustomFieldRef, CustomFieldValues } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import { CustomFieldEditor } from '../../../shared/custom-fields/value-editor.js';
import { ProfileField } from './employee-profile-dialog-field.js';
import { ProfileSectionHeading } from './profile-section-heading.js';

/** Пустое значение в контроле: текст и абзац рисуются голым `Input` без
 *  подсказки — в окне профиля «Не задано» видно у дат, времён и списков, но
 *  не у текстовых атрибутов. Пояснение ставится поверх поля и исчезает при
 *  фокусе (там, где редактор уже показывает каретку). */
function isEmptyValue(value: CustomFieldValues[string] | undefined): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/**
 * Секция «Кастомные атрибуты» окна «Редактировать профиль» (#814): значения
 * всех атрибутов сотрудника последней секцией внизу. Правит только
 * администратор (`directory.manage`); сотрудник в своей карточке видит
 * значения без возможности правки. Нет определений — секции нет; загрузка —
 * скелеты полей; ошибка реестра — строка с повтором (значения не теряются).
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
        <div className="grid grid-cols-1 gap-3 @min-[32rem]:grid-cols-2" aria-hidden>
          {[0, 1].map((i) => (
            <div key={i} className="flex flex-col gap-1.5">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-8 w-full" />
            </div>
          ))}
        </div>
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
      {/* Метка секции и причина только-чтения — в одной строке: записка
          ПОД полями сдвигала бы сетку и нарушала «метка — поле» (канон
          форм). У администратора пометки нет: поля правятся. */}
      <div className="flex items-baseline justify-between gap-3">
        <ProfileSectionHeading label={ui.employees.customAttributes} />
        {canManage ? null : (
          <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
            <Lock className="size-3" strokeWidth={1.75} aria-hidden />
            {ui.employees.customAttributesAdmin}
          </span>
        )}
      </div>
      <div className="grid grid-cols-1 gap-3 @min-[32rem]:grid-cols-2">
        {definitions.map((definition) => {
          const empty = isEmptyValue(fields[definition.id]);
          const textLike = definition.type === 'text' || definition.type === 'long_text';
          return (
            <ProfileField
              key={definition.id}
              label={definition.name}
              hint={definition.hint ?? undefined}
            >
              <div className="group relative min-w-0">
                <CustomFieldEditor
                  definition={definition}
                  value={fields[definition.id]}
                  refs={refs}
                  disabled={!canManage}
                  variant="form"
                  onCommit={(value, picked) => commit(definition.id, value, picked)}
                />
                {empty && textLike ? (
                  <span
                    aria-hidden
                    className={
                      definition.type === 'long_text'
                        ? 'pointer-events-none absolute inset-0 flex items-start px-[calc(0.625rem+1px)] py-2 text-sm text-muted-foreground group-focus-within:hidden'
                        : 'pointer-events-none absolute inset-0 flex items-center px-[calc(0.625rem+1px)] text-sm text-muted-foreground group-focus-within:hidden'
                    }
                  >
                    {ui.customFields.value.empty}
                  </span>
                ) : null}
              </div>
            </ProfileField>
          );
        })}
      </div>
    </section>
  );
}
