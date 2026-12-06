import type {
  ConditionFieldOp,
  ConditionPredicate,
  CustomFieldDefinition,
  CustomFieldValue,
} from '@nodus/contracts';
import {
  CONDITION_FIELD_OPS_BY_TYPE,
  customFieldIdOfKey,
  customFieldKey,
  ui,
} from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { CustomFieldEditor } from '../../../../../shared/custom-fields/value-editor.js';

/** Операторы без значения: поле значения не спрашиваем. */
const NO_VALUE_OPS = new Set<ConditionFieldOp>(['filled', 'not_filled']);

/** Ключ псевдо-пункта удалённого атрибута (снять ссылку можно здесь же). */
const UNKNOWN = '__unknown__';

type FieldPredicate = Extract<ConditionPredicate, { kind: 'field' }>;

/** Атрибут → оператор (по матрице типа атрибута) → значение тем же
 *  редактором, что в карточке (одна грамматика значений). */
export function FieldPredicateControls({
  predicate,
  definitions,
  readOnly,
  onChange,
}: {
  predicate: FieldPredicate;
  definitions: readonly CustomFieldDefinition[];
  readOnly: boolean;
  onChange: (predicate: ConditionPredicate) => void;
}) {
  const t = ui.automation.condition;
  const definition = definitions.find((d) => customFieldIdOfKey(predicate.field) === d.id);
  const ops = definition ? CONDITION_FIELD_OPS_BY_TYPE[definition.type] : null;
  const opAllowed = ops === null || ops.includes(predicate.op);
  const withOp = (op: ConditionFieldOp) =>
    onChange({
      kind: 'field',
      field: predicate.field,
      op,
      ...(NO_VALUE_OPS.has(op) ? {} : { value: predicate.value ?? null }),
    });

  return (
    <>
      <Select
        value={definition ? predicate.field : UNKNOWN}
        disabled={readOnly}
        onValueChange={(field) => {
          const next = definitions.find((d) => customFieldKey(d.id) === field);
          const op = CONDITION_FIELD_OPS_BY_TYPE[next?.type ?? 'text'][0] ?? 'eq';
          onChange({ kind: 'field', field: field as FieldPredicate['field'], op });
        }}
      >
        <SelectTrigger className="w-52 min-w-0" aria-label={t.predicateField}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" className="nokey">
          {!definition ? (
            <SelectItem value={UNKNOWN} disabled>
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
        onValueChange={(op) => withOp(op as ConditionFieldOp)}
      >
        <SelectTrigger
          className="w-44 min-w-0"
          aria-label={t.predicateOp}
          aria-invalid={!opAllowed || undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" className="nokey">
          {(ops ?? (Object.keys(t.predicateOps) as ConditionFieldOp[])).map((op) => (
            <SelectItem key={op} value={op}>
              {t.predicateOps[op]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {definition && !NO_VALUE_OPS.has(predicate.op) ? (
        <div className="min-w-48 flex-1">
          <CustomFieldEditor
            definition={definition}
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
      {!opAllowed ? (
        <p className="w-full text-xs break-words text-danger">
          {ui.automation.problems.condition_field_op_incompatible}
        </p>
      ) : null}
    </>
  );
}
