import type { CustomFieldDefinition, StepCondition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Badge } from '@nodus/ui/components/badge';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { useDictionaryItems } from '../../../../shared/dictionaries/queries.js';
import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import { SchemeSelectField, type SchemeSelectOption } from './scheme-select-field.js';

/** Типы атрибутов, поддерживаемые компактным редактором равенства `eq`. */
const SUPPORTED_TYPES = new Set([
  'bool',
  'number',
  'duration',
  'money',
  'enum',
  'multienum',
  'text',
  'link',
]);

/** Извлекает простое равенство одного поля (`where: [{ kind: 'field', op: 'eq' }]`) с сохранением типа значения. */
function extractSimpleEqCondition(
  condition: StepCondition | null | undefined,
  defsByKey: ReadonlyMap<string, CustomFieldDefinition>,
): { field: string; value: unknown; def: CustomFieldDefinition } | null {
  if (!condition || condition.kind !== 'records') return null;
  if (condition.query.subject.kind !== 'self' || condition.query.quantifier !== 'any') return null;
  if (condition.query.where.length !== 1) return null;
  const rule = condition.query.where[0];
  if (!rule || rule.kind !== 'field' || rule.op !== 'eq') return null;
  const def = defsByKey.get(rule.field);
  if (!def || !SUPPORTED_TYPES.has(def.type)) return null;
  // Защита от порчи данных: проверяем совпадение типа значения с типом атрибута.
  if (def.type === 'bool' && typeof rule.value !== 'boolean') return null;
  if (
    (def.type === 'number' || def.type === 'duration' || def.type === 'money') &&
    typeof rule.value !== 'number'
  ) {
    return null;
  }
  if (
    (def.type === 'enum' ||
      def.type === 'multienum' ||
      def.type === 'text' ||
      def.type === 'link') &&
    typeof rule.value !== 'string'
  ) {
    return null;
  }
  return { field: rule.field, value: rule.value, def };
}

/** Значение по умолчанию для выбранного атрибута с правильным типом данных (для строгого `===` на сервере). */
function defaultConditionValue(def: CustomFieldDefinition): string | number | boolean {
  if (def.type === 'bool') return true;
  if (def.type === 'number' || def.type === 'duration' || def.type === 'money') return 0;
  return '';
}

/** Собирает простое `StepCondition` для равенства одного поля с типизированным значением. */
function buildSimpleEqCondition(field: string, value: string | number | boolean): StepCondition {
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
 * Типизированный редактор условия включения области или карточки (`StepCondition`, #38 п.11):
 * сохраняет точный тип значения (`boolean` / `number` / `optionId` / `string`),
 * совпадающий со строгим сравнением `evaluateSchemeCondition`, а сложные условия
 * показывает бейджем без порчи AST.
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
  const defsByKey = new Map<string, CustomFieldDefinition>(
    defs.map((d) => [`cf.${d.id}`, d] as const),
  );
  const simple = extractSimpleEqCondition(condition, defsByKey);
  const isComplex = Boolean(condition) && simple === null;

  const dictCode =
    simple && (simple.def.type === 'enum' || simple.def.type === 'multienum')
      ? (simple.def.dictionary?.code ?? null)
      : null;
  const { data: dictItems = [] } = useDictionaryItems(dictCode);

  const fieldOptions: SchemeSelectOption[] = [
    { value: '__none__', label: s.conditionNone },
    ...defs
      .filter((d) => SUPPORTED_TYPES.has(d.type))
      .map((d) => ({ value: `cf.${d.id}`, label: d.name })),
  ];

  if (isComplex) {
    return (
      <PanelField label={s.conditionLabel}>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-accent/50 px-3 py-2">
          <Badge variant="secondary" className="h-5 shrink-0 leading-none font-normal">
            <span className="optical-center">{s.conditionComplexBadge}</span>
          </Badge>
          {!disabled ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-auto min-h-7 shrink-0 px-2 py-1 text-xs whitespace-nowrap"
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
            if (val === '__none__') {
              onChange(null);
              return;
            }
            const nextDef = defsByKey.get(val);
            if (!nextDef) return;
            onChange(buildSimpleEqCondition(val as `cf.${string}`, defaultConditionValue(nextDef)));
          }}
        />
        {simple ? (
          simple.def.type === 'bool' ? (
            <SchemeSelectField
              value={simple.value === true ? 'true' : 'false'}
              options={[
                { value: 'true', label: ui.customFields.value.yes },
                { value: 'false', label: ui.customFields.value.no },
              ]}
              placeholder={ui.customFields.value.yes}
              ariaLabel={s.conditionValuePlaceholder}
              disabled={disabled}
              onChange={(val) => onChange(buildSimpleEqCondition(simple.field, val === 'true'))}
            />
          ) : simple.def.type === 'number' ||
            simple.def.type === 'duration' ||
            simple.def.type === 'money' ? (
            <Input
              type="number"
              value={typeof simple.value === 'number' ? String(simple.value) : '0'}
              disabled={disabled}
              placeholder={s.conditionValuePlaceholder}
              aria-label={s.conditionValuePlaceholder}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) {
                  onChange(buildSimpleEqCondition(simple.field, parsed));
                }
              }}
            />
          ) : simple.def.type === 'enum' || simple.def.type === 'multienum' ? (
            <SchemeSelectField
              value={typeof simple.value === 'string' && simple.value ? simple.value : null}
              options={dictItems
                .filter((i) => i.isActive)
                .map((i) => ({ value: i.id, label: i.name }))}
              placeholder={s.conditionValuePlaceholder}
              ariaLabel={s.conditionValuePlaceholder}
              disabled={disabled}
              onChange={(optionId) => onChange(buildSimpleEqCondition(simple.field, optionId))}
            />
          ) : (
            <Input
              value={typeof simple.value === 'string' ? simple.value : ''}
              disabled={disabled}
              placeholder={s.conditionValuePlaceholder}
              aria-label={s.conditionValuePlaceholder}
              onChange={(e) => onChange(buildSimpleEqCondition(simple.field, e.target.value))}
            />
          )
        ) : null}
      </div>
    </PanelField>
  );
}
