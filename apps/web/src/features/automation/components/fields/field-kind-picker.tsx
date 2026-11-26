import { EMPTY_CUSTOM_FIELD_BINDINGS, ui } from '@nodus/contracts';
import { Users } from 'lucide-react';

import type { FieldDraft } from '../../lib/field-draft.js';
import { KindOption } from './field-kind-option.js';

/** Радиогруппа «Вид использования» окна атрибута (#631/#814): атрибут
 *  записей / сотрудника / глобальная переменная. Вынесена из
 *  `field-dialog-form.tsx` (I5); следствие вида-сотрудника живёт здесь же,
 *  а не отдельной «потерянной» подсказкой между секциями (C8, #814). */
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
  /** Вид после создания не меняется (PATCH не принимает isCompany/isEmployee). */
  kindLocked: boolean;
  onChange: (next: Partial<FieldDraft>) => void;
}) {
  return (
    <>
      <div
        className="flex flex-col gap-1.5"
        role="radiogroup"
        aria-label={ui.customFields.dialog.kind}
      >
        <KindOption
          title={ui.customFields.dialog.kindRecord}
          hint={ui.customFields.dialog.kindRecordHint}
          on={!draft.isCompany && !draft.isEmployee}
          disabled={disabled || kindLocked}
          onSelect={() => onChange({ isCompany: false, isEmployee: false })}
        />
        <KindOption
          title={ui.customFields.dialog.kindEmployee}
          hint={ui.customFields.dialog.kindEmployeeHint}
          on={draft.isEmployee}
          disabled={disabled || kindLocked}
          onSelect={() =>
            onChange({
              isEmployee: true,
              isCompany: false,
              bindings: EMPTY_CUSTOM_FIELD_BINDINGS,
              defaultMode: 'none',
              defaultValue: null,
              defaultRefs: [],
              defaultOptionIds: [],
              // Счётчик у атрибута сотрудника недоступен (#814): выбранный
              // «Счётчик» при смене вида сбрасывается на простой текст.
              ...(family === 'counter'
                ? { family: 'text' as const, modifier: false, settings: {} }
                : {}),
            })
          }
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
              isEmployee: false,
              bindings: EMPTY_CUSTOM_FIELD_BINDINGS,
              defaultMode: 'none',
              defaultValue: null,
              defaultRefs: [],
              defaultOptionIds: [],
            })
          }
        />
      </div>
      {draft.isEmployee ? (
        <div className="flex items-start gap-2 rounded-lg bg-secondary/50 px-2.5 py-2 text-xs text-muted-foreground">
          <Users className="mt-px size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
          <span className="min-w-0">{ui.customFields.dialog.employeeAllCards}</span>
        </div>
      ) : null}
    </>
  );
}
