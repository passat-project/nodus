import type { CustomFieldDefinition, CustomFieldRef, CustomFieldValues } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Field, FieldLabel } from '@nodus/ui/components/field';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { CustomFieldEditor } from '../../../shared/custom-fields/value-editor.js';

/**
 * Обязательные кастомные атрибуты в форме приглашения (#815): только
 * определения с флагом `requiredOnInvite`. Необязательные employee-атрибуты
 * в приглашении не показываются — они живут в карточке сотрудника.
 * Значения не подставляются из умолчаний: карточка сотрудника их не
 * исполняет (#814), обязательное поле заполняется явно.
 */
export function InviteAttributesSection({
  definitions,
  values,
  refs,
  errors,
  loading,
  error,
  onRetry,
  onCommit,
}: {
  definitions: readonly CustomFieldDefinition[];
  values: CustomFieldValues;
  refs: readonly CustomFieldRef[];
  errors: Readonly<Record<string, string>>;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onCommit: (
    fieldId: string,
    value: CustomFieldValues[string] | null,
    picked?: readonly CustomFieldRef[],
  ) => void;
}) {
  const required = definitions.filter(
    (definition) => definition.requiredOnInvite === true && definition.bindings.employeeCard,
  );

  if (loading) {
    return (
      <div className="flex flex-col gap-2" aria-hidden>
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-8 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-start gap-1.5">
        <span className="text-xs text-muted-foreground">
          {ui.employees.inviteAttributesLoadError}
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
          {ui.common.retry}
        </Button>
      </div>
    );
  }

  if (required.length === 0) return null;

  function renderField(definition: CustomFieldDefinition) {
    return (
      <Field key={definition.id} data-invalid={errors[definition.id] ? true : undefined}>
        <FieldLabel title={definition.hint ?? undefined}>{definition.name}</FieldLabel>
        <CustomFieldEditor
          definition={definition}
          value={values[definition.id]}
          refs={refs}
          variant="form"
          autoFocus={false}
          commitOnChange
          onCommit={(value, picked) => onCommit(definition.id, value, picked)}
        />
        {errors[definition.id] ? (
          <p className="text-xs text-destructive">{errors[definition.id]}</p>
        ) : null}
      </Field>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <NodeLabel label={ui.employees.inviteRequiredAttributes} />
      {required.map(renderField)}
    </div>
  );
}
