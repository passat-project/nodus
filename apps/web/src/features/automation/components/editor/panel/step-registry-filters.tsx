import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import {
  CONDITION_LIMITS,
  customFieldIdOfKey,
  customFieldKey,
  ui,
  type CustomFieldDefinition,
  type CustomFieldValue,
  type ProcessCategory,
  type RegistryRowFilter,
  type RegistryRowFilterOp,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { TypeFormulaControl } from '../../../../../shared/custom-fields/formula/type-formula-control.js';
import { CustomFieldEditor } from '../../../../../shared/custom-fields/value-editor.js';
import { PanelAction } from '../../../../../shared/ui/panel/panel-kit.js';

type FilterValueMode = 'value' | 'formula' | 'actor';

const FILTER_OPS: readonly RegistryRowFilterOp[] = [
  'eq',
  'ne',
  'contains',
  'not_contains',
  'gt',
  'gte',
  'lt',
  'lte',
  'filled',
  'not_filled',
];

/**
 * Редактор динамических условий поиска строк реестра в шагах изменения и удаления (#636):
 * позволяет искать строки без ручного ID — по любым колонкам реестра в сравнении со
 * статическим значением, формулой от текущей записи (напр. «Сотрудник = Ответственный»)
 * или нажавшим кнопку.
 */
export function RegistryStepFilters({
  filters,
  registryColumns,
  hostDefinitions,
  category,
  readOnly,
  onChange,
}: {
  filters: readonly RegistryRowFilter[];
  registryColumns: readonly CustomFieldDefinition[];
  hostDefinitions: readonly CustomFieldDefinition[];
  category: ProcessCategory;
  readOnly: boolean;
  onChange: (next: RegistryRowFilter[]) => void;
}) {
  const t = ui.registries.steps;
  const s = ui.automation.steps;
  const [pendingFormula, setPendingFormula] = useState<ReadonlySet<number>>(new Set());

  const update = (index: number, next: RegistryRowFilter) =>
    onChange(filters.map((item, i) => (i === index ? next : item)));
  const remove = (index: number) => {
    setPendingFormula((prev) => {
      const next = new Set<number>();
      for (const idx of prev) {
        if (idx < index) next.add(idx);
        else if (idx > index) next.add(idx - 1);
      }
      return next;
    });
    onChange(filters.filter((_, i) => i !== index));
  };
  const firstColumn = registryColumns[0];

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {filters.length === 0 ? (
        <span className="flex h-8 items-center text-sm text-muted-foreground">{t.whereEmpty}</span>
      ) : null}

      {filters.map((filter, index) => {
        const fieldId = customFieldIdOfKey(filter.field);
        const definition = fieldId ? registryColumns.find((d) => d.id === fieldId) : undefined;
        const unary = filter.op === 'filled' || filter.op === 'not_filled';
        const mode: FilterValueMode =
          filter.value?.kind === 'actor'
            ? 'actor'
            : filter.value?.kind === 'formula' || pendingFormula.has(index)
              ? 'formula'
              : 'value';
        const isUserField = definition?.type === 'user';

        return (
          <div
            key={`${filter.field}:${index}`}
            className="flex min-w-0 flex-wrap items-center gap-2"
          >
            <Select
              value={filter.field}
              disabled={readOnly}
              onValueChange={(field) =>
                update(index, {
                  field: field as RegistryRowFilter['field'],
                  op: filter.op,
                  ...(unary ? {} : { value: { kind: 'value', value: null } }),
                })
              }
            >
              <SelectTrigger className="w-44 min-w-0" aria-label={t.whereLabel}>
                <SelectValue placeholder={s.writeFieldPlaceholder} />
              </SelectTrigger>
              <SelectContent position="popper" className="nokey">
                {registryColumns.map((col) => (
                  <SelectItem key={col.id} value={customFieldKey(col.id)}>
                    {col.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={filter.op}
              disabled={readOnly}
              onValueChange={(nextOp) => {
                const op = nextOp as RegistryRowFilterOp;
                const nextUnary = op === 'filled' || op === 'not_filled';
                update(index, {
                  field: filter.field,
                  op,
                  ...(nextUnary ? {} : { value: filter.value ?? { kind: 'value', value: null } }),
                });
              }}
            >
              <SelectTrigger className="w-36 min-w-0" aria-label={t.whereOps[filter.op]}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="nokey">
                {FILTER_OPS.map((op) => (
                  <SelectItem key={op} value={op}>
                    {t.whereOps[op]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {!unary ? (
              <>
                <Select
                  value={mode}
                  disabled={readOnly}
                  onValueChange={(nextMode) => {
                    if (nextMode === mode) return;
                    const rest = new Set(pendingFormula);
                    if (nextMode === 'formula') rest.add(index);
                    else rest.delete(index);
                    setPendingFormula(rest);
                    if (nextMode === 'value') {
                      update(index, { ...filter, value: { kind: 'value', value: null } });
                    } else if (nextMode === 'actor') {
                      update(index, { ...filter, value: { kind: 'actor' } });
                    }
                  }}
                >
                  <SelectTrigger className="w-32 min-w-0" aria-label={s.valueModes.value}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" className="nokey">
                    <SelectItem value="value">{s.valueModes.value}</SelectItem>
                    <SelectItem value="formula">{s.valueModes.formula}</SelectItem>
                    {isUserField ? (
                      <SelectItem value="actor">{s.valueModes.actor}</SelectItem>
                    ) : null}
                  </SelectContent>
                </Select>

                <div className="min-w-44 flex-1">
                  {mode === 'actor' ? (
                    <span className="flex h-8 items-center text-sm text-muted-foreground">
                      {s.valueModes.actorHint}
                    </span>
                  ) : mode === 'formula' ? (
                    <TypeFormulaControl
                      hostKind={category}
                      definition={definition}
                      targetType={definition?.type ?? 'text'}
                      label={definition?.name ?? t.whereLabel}
                      ownDefinitions={[...hostDefinitions]}
                      value={filter.value?.kind === 'formula' ? filter.value.formula : null}
                      readOnly={readOnly}
                      allowRelated
                      removable={false}
                      onChange={(formula) =>
                        formula && update(index, { ...filter, value: { kind: 'formula', formula } })
                      }
                    />
                  ) : definition ? (
                    <CustomFieldEditor
                      definition={definition}
                      value={
                        filter.value?.kind === 'value'
                          ? (filter.value.value ?? undefined)
                          : undefined
                      }
                      refs={[]}
                      disabled={readOnly}
                      variant="form"
                      onCommit={(val: CustomFieldValue | null) =>
                        update(index, { ...filter, value: { kind: 'value', value: val ?? null } })
                      }
                    />
                  ) : null}
                </div>
              </>
            ) : null}

            {!readOnly ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground hover:text-danger"
                aria-label={t.removeWhere}
                title={t.removeWhere}
                onClick={() => remove(index)}
              >
                <X />
              </Button>
            ) : null}
          </div>
        );
      })}

      {!readOnly && filters.length < CONDITION_LIMITS.predicates && firstColumn ? (
        <PanelAction
          icon={Plus}
          onClick={() =>
            onChange([
              ...filters,
              {
                field: customFieldKey(firstColumn.id),
                op: 'eq',
                value: { kind: 'value', value: null },
              },
            ])
          }
        >
          {t.addWhere}
        </PanelAction>
      ) : null}
    </div>
  );
}
