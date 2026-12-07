import {
  CONDITION_FIELD_OPS_BY_TYPE,
  customFieldIdOfKey,
  customFieldKey,
  ui,
  type ConditionFieldOp,
  type ConditionPredicate,
  type CustomFieldDefinition,
  type CustomFieldValue,
} from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { CustomFieldEditor } from '../custom-fields/value-editor.js';

/** Операторы без значения: редактор значения не показываем. */
const NO_VALUE_OPS = new Set<ConditionFieldOp>(['filled', 'not_filled']);
const UNKNOWN_FIELD = '__unknown__';

/** Контролы предиката `field`: атрибут → оператор → значение через `CustomFieldEditor`. */
export function FieldPredicateInline({
  predicate,
  definitions,
  readOnly,
  onChange,
}: {
  predicate: Extract<ConditionPredicate, { kind: 'field' }>;
  definitions: readonly CustomFieldDefinition[];
  readOnly: boolean;
  onChange: (next: ConditionPredicate) => void;
}) {
  const t = ui.automation.condition;
  const def = definitions.find((d) => customFieldIdOfKey(predicate.field) === d.id);
  const ops = def
    ? CONDITION_FIELD_OPS_BY_TYPE[def.type]
    : (Object.keys(t.predicateOps) as ConditionFieldOp[]);

  return (
    <>
      <Select
        value={def ? predicate.field : UNKNOWN_FIELD}
        disabled={readOnly}
        onValueChange={(field) => {
          const nextDef = definitions.find((d) => customFieldKey(d.id) === field);
          const op = CONDITION_FIELD_OPS_BY_TYPE[nextDef?.type ?? 'text'][0] ?? 'eq';
          onChange({ kind: 'field', field: field as typeof predicate.field, op });
        }}
      >
        <SelectTrigger className="h-8 w-48 min-w-0 text-sm" aria-label={t.predicateField}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          {!def ? (
            <SelectItem value={UNKNOWN_FIELD} disabled>
              {ui.automation.creation.unknownAttribute}
            </SelectItem>
          ) : null}
          {definitions.map((d) => (
            <SelectItem key={d.id} value={customFieldKey(d.id)}>
              {d.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        value={predicate.op}
        disabled={readOnly}
        onValueChange={(op) =>
          onChange({
            kind: 'field',
            field: predicate.field,
            op: op as ConditionFieldOp,
            ...(NO_VALUE_OPS.has(op as ConditionFieldOp) ? {} : { value: predicate.value ?? null }),
          })
        }
      >
        <SelectTrigger className="h-8 w-40 min-w-0 text-sm" aria-label={t.predicateOp}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          {ops.map((op) => (
            <SelectItem key={op} value={op}>
              {t.predicateOps[op]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {def && !NO_VALUE_OPS.has(predicate.op) ? (
        <div className="min-w-44 flex-1">
          <CustomFieldEditor
            definition={def}
            value={predicate.value ?? undefined}
            refs={[]}
            disabled={readOnly}
            variant="form"
            onCommit={(value: CustomFieldValue | null) =>
              onChange({
                kind: 'field',
                field: predicate.field,
                op: predicate.op,
                value: value ?? null,
              })
            }
          />
        </div>
      ) : null}
    </>
  );
}
