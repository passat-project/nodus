import { EMPTY_CUSTOM_FIELD_BINDINGS, ui } from '@nodus/contracts';

import type { FieldDraft } from '../../lib/field-draft.js';
import { KindOption } from './field-kind-option.js';

/** Радиогруппа «Вид использования» окна атрибута (#631/#814): атрибут
 *  записей или глобальная переменная. «Карточка сотрудника» — не вид, а
 *  место использования в «Где используется». Вынесена из
 *  `field-dialog-form.tsx` (I5). */
export function FieldKindOptions({
  draft,
  family,
  disabled,
  kindLocked,
  onChange,
}: {
  draft: FieldDraft;
  family: string | null;
  disabled: boolean;
  /** Вид после создания не меняется (PATCH не принимает isCompany). */
  kindLocked: boolean;
  onChange: (next: Partial<FieldDraft>) => void;
}) {
  return (
    <div
      className="flex flex-col gap-1.5"
      role="radiogroup"
      aria-label={ui.customFields.dialog.kind}
    >
      <KindOption
        title={ui.customFields.dialog.kindRecord}
        hint={ui.customFields.dialog.kindRecordHint}
        on={!draft.isCompany}
        disabled={disabled || kindLocked}
        onSelect={() => onChange({ isCompany: false })}
      />
      <KindOption
        title={ui.customFields.dialog.kindCompany}
        hint={
          family === 'counter'
            ? ui.customFields.dialog.counter.kindCompanyUnavailable
            : ui.customFields.dialog.kindCompanyHint
        }
        on={draft.isCompany}
        disabled={disabled || kindLocked || family === 'counter'}
        onSelect={() =>
          onChange({
            isCompany: true,
            bindings: EMPTY_CUSTOM_FIELD_BINDINGS,
            bindingFormulas: {},
            requiredOnInvite: false,
            defaultMode: 'none',
            defaultValue: null,
            defaultRefs: [],
            defaultOptionIds: [],
          })
        }
      />
    </div>
  );
}
