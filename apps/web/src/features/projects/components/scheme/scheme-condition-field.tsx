import type { StepCondition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Badge } from '@nodus/ui/components/badge';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import { SchemeSelectField, type SchemeSelectOption } from './scheme-select-field.js';

/** Проверяет, является ли `StepCondition` простым равенством одного поля (`where: [{ kind: 'field', op: 'eq' }]`). */
function extractSimpleEqCondition(
  condition: StepCondition | null | undefined,
): { field: string; value: string } | null {
  if (!condition || condition.kind !== 'records') return null;
  if (condition.query.subject.kind !== 'self' || condition.query.quantifier !== 'any') return null;
  if (condition.query.where.length !== 1) return null;
  const rule = condition.query.where[0];
  if (!rule || rule.kind !== 'field' || rule.op !== 'eq') return null;
  return { field: rule.field, value: String(rule.value ?? '') };
}

/** Собирает простое `StepCondition` для равенства одного поля. */
function buildSimpleEqCondition(field: string, value: string): StepCondition {
  return {
    kind: 'records',
    query: {
      subject: { kind: 'self' },
      where: [{ kind: 'field', field: field as `cf.${string}`, op: 'eq', value }],
      quantifier: 'any',
    },
  };
}

/**
 * Компактный редактор условия включения области или карточки (`StepCondition`, #38 п.11):
 * позволяет задать равенство атрибута либо безопасно сохранить сложное условие из посева.
 */
export function SchemeSimpleConditionField({
  condition,
  disabled,
  onChange,
}: {
  condition: StepCondition | null | undefined;
  disabled: boolean;
  onChange: (next: StepCondition | null) => void;
}) {
  const s = ui.projectScheme.scheme;
  const { data: defs = [] } = useCustomFieldDefinitions();
  const simple = extractSimpleEqCondition(condition);
  const isComplex = Boolean(condition) && simple === null;

  const fieldOptions: SchemeSelectOption[] = [
    { value: '__none__', label: s.conditionNone },
    ...defs.map((d) => ({ value: `cf.${d.id}`, label: d.name })),
  ];

  if (isComplex) {
    return (
      <PanelField label={s.conditionLabel}>
        <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
          <Badge variant="secondary" className="h-5 leading-none font-normal">
            <span className="optical-center">{s.cardTitleFormulaBadge}</span>
          </Badge>
          {!disabled ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => onChange(null)}
            >
              {s.conditionNone}
            </Button>
          ) : null}
        </div>
      </PanelField>
    );
  }

  return (
    <PanelField label={s.conditionLabel}>
      <div className="flex flex-col gap-2">
        <SchemeSelectField
          value={simple?.field ?? '__none__'}
          options={fieldOptions}
          placeholder={s.conditionNone}
          ariaLabel={s.conditionLabel}
          disabled={disabled}
          onChange={(val) => {
            if (val === '__none__') onChange(null);
            else onChange(buildSimpleEqCondition(val, simple?.value ?? ''));
          }}
        />
        {simple ? (
          <Input
            value={simple.value}
            disabled={disabled}
            placeholder={s.conditionValuePlaceholder}
            aria-label={s.conditionValuePlaceholder}
            onChange={(e) => onChange(buildSimpleEqCondition(simple.field, e.target.value))}
          />
        ) : null}
      </div>
    </PanelField>
  );
}
