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
  indicatorFieldKey,
  indicatorIdOfKey,
  ui,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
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

/** Операторы, допустимые для показателя папки (`ind.<uuid>`, #557). */
const INDICATOR_OPS: readonly ConditionFieldOp[] = ['filled', 'not_filled', 'eq', 'ne', 'gt', 'lt'];

/** Атрибут или показатель папки → оператор → значение. */
export function FieldPredicateControls({
  predicate,
  definitions,
  indicators = [],
  readOnly,
  onChange,
}: {
  predicate: FieldPredicate;
  definitions: readonly CustomFieldDefinition[];
  /** Показатели папок (`ind.<uuid>`, #557) при выборке по папкам. */
  indicators?: readonly { id: string; name: string }[];
  readOnly: boolean;
  onChange: (predicate: ConditionPredicate) => void;
}) {
  const t = ui.automation.condition;
  const definition = definitions.find((d) => customFieldIdOfKey(predicate.field) === d.id);
  const indicator = indicators.find((i) => indicatorIdOfKey(predicate.field) === i.id);
  const ops = definition
    ? CONDITION_FIELD_OPS_BY_TYPE[definition.type]
    : indicator
      ? INDICATOR_OPS
      : null;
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
        value={definition || indicator ? predicate.field : UNKNOWN}
        disabled={readOnly}
        onValueChange={(field) => {
          const nextInd = indicators.find((i) => indicatorFieldKey(i.id) === field);
          if (nextInd) {
            onChange({ kind: 'field', field: field as FieldPredicate['field'], op: 'filled' });
            return;
          }
          const next = definitions.find((d) => customFieldKey(d.id) === field);
          const op = CONDITION_FIELD_OPS_BY_TYPE[next?.type ?? 'text'][0] ?? 'eq';
          onChange({ kind: 'field', field: field as FieldPredicate['field'], op });
        }}
      >
        <SelectTrigger className="w-52 min-w-0" aria-label={t.predicateField}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" className="nokey">
          {!definition && !indicator ? (
            <SelectItem value={UNKNOWN} disabled>
              {ui.automation.creation.unknownAttribute}
            </SelectItem>
          ) : null}
          {indicators.map((ind) => (
            <SelectItem key={ind.id} value={indicatorFieldKey(ind.id)}>
              {ind.name}
            </SelectItem>
          ))}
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
      {indicator && !NO_VALUE_OPS.has(predicate.op) ? (
        <div className="min-w-40 flex-1">
          <Input
            value={predicate.value == null ? '' : String(predicate.value)}
            disabled={readOnly}
            className="h-8 text-sm"
            onChange={(e) =>
              onChange({
                kind: 'field',
                field: predicate.field,
                op: predicate.op,
                value: e.target.value || null,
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
