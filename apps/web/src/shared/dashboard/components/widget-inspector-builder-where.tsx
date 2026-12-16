import { useContext } from 'react';
import { QueryClientContext, useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import {
  ui,
  type BiBuilderFieldMeta,
  type BiBuilderQuery,
  type ConditionFieldOp,
  type ConditionPredicate,
  type ProcessType,
  type StageOutcome,
  type TaskSystemState,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { api } from '../../api-client.js';
import { automationKeys } from '../../api/automation-keys.js';

const FILTER_OPS: readonly { value: ConditionFieldOp; label: string; needsValue: boolean }[] = [
  { value: 'eq', label: ui.reports.labels.filterOpEq, needsValue: true },
  { value: 'ne', label: ui.reports.labels.filterOpNe, needsValue: true },
  { value: 'contains', label: ui.reports.labels.filterOpContains, needsValue: true },
  { value: 'gt', label: ui.reports.labels.filterOpGt, needsValue: true },
  { value: 'gte', label: ui.reports.labels.filterOpGte, needsValue: true },
  { value: 'lt', label: ui.reports.labels.filterOpLt, needsValue: true },
  { value: 'lte', label: ui.reports.labels.filterOpLte, needsValue: true },
  { value: 'filled', label: ui.reports.labels.filterOpFilled, needsValue: false },
  { value: 'not_filled', label: ui.reports.labels.filterOpNotFilled, needsValue: false },
];

const SYSTEM_STATES: readonly { value: TaskSystemState; label: string }[] = [
  { value: 'backlog', label: ui.automation.bands.backlog },
  { value: 'active', label: ui.automation.bands.active },
  { value: 'paused', label: ui.automation.bands.paused },
  { value: 'done', label: ui.automation.bands.done },
  { value: 'closed', label: ui.automation.bands.closed },
];

const OUTCOMES: readonly { value: StageOutcome; label: string }[] = [
  { value: 'success', label: ui.automation.outcomeSuccess },
  { value: 'rejected', label: ui.automation.outcomeRejected },
  { value: 'cancelled', label: ui.automation.outcomeCancelled },
];

const NUMERIC_KINDS = new Set(['number', 'money', 'duration']);
const SYSTEM_FILTER_KEYS = new Set(['typeId', 'status', 'stageOutcome']);

const isDynamicFieldKey = (key: string) =>
  key.startsWith('cf.') || key.startsWith('ind.') || key.startsWith('ancestor.');

/** Возвращает ключ поля конструктора, соответствующий текущему предикату. */
function fieldKeyOf(pred: ConditionPredicate): string | null {
  if (pred.kind === 'field') return pred.field;
  if (pred.kind === 'type_is') return 'typeId';
  if (pred.kind === 'system_state') return 'status';
  if (pred.kind === 'outcome') return 'stageOutcome';
  if (pred.kind === 'stage_is') return 'stageId';
  return null;
}

/** Создаёт предикат по умолчанию для выбранного ключа поля конструктора (#1616). */
function defaultPredicateFor(key: string, defaultTypeId: string): ConditionPredicate {
  if (key === 'typeId') return { kind: 'type_is', typeId: defaultTypeId };
  if (key === 'status') return { kind: 'system_state', state: 'active' };
  if (key === 'stageOutcome') return { kind: 'outcome', outcome: 'success' };
  return { kind: 'field', field: key as `cf.${string}`, op: 'filled' };
}

/** Преобразует ввод пользователя в `number` для числовых/денежных/duration полей (#1616). */
function coerceFieldInput(raw: string, meta: BiBuilderFieldMeta | undefined): string | number {
  if (meta && NUMERIC_KINDS.has(meta.valueKind)) {
    const trimmed = raw.trim().replace(',', '.');
    if (trimmed !== '') {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return raw;
}

/** Секция настройки фильтров виджета (`query.where`: системные `type_is`/`system_state`/`outcome` и динамические `cf.*`/`ind.*`/`ancestor.*`). */
export function BuilderWhereSection(props: {
  fields: readonly BiBuilderFieldMeta[];
  where: BiBuilderQuery['where'];
  onChangeWhere: (next: BiBuilderQuery['where']) => void;
}) {
  const queryClient = useContext(QueryClientContext);
  const hasTypeField = props.fields.some((f) => f.key === 'typeId' && f.filterable);
  if (queryClient && hasTypeField) {
    return <BuilderWhereWithTaskTypes {...props} />;
  }
  return <BuilderWhereBody {...props} taskTypes={[]} />;
}

/** Обёртка с загрузкой каталога типов задач при наличии `QueryClientProvider`. */
function BuilderWhereWithTaskTypes(props: {
  fields: readonly BiBuilderFieldMeta[];
  where: BiBuilderQuery['where'];
  onChangeWhere: (next: BiBuilderQuery['where']) => void;
}) {
  const { data: taskTypes = [] } = useQuery<ProcessType[]>({
    queryKey: automationKeys.types('exclude', 'task'),
    queryFn: () => api<ProcessType[]>('/workflows/types?category=task'),
    staleTime: 60_000,
  });
  return <BuilderWhereBody {...props} taskTypes={taskTypes} />;
}

/** Основная отрисовка списка фильтров конструктора виджета. */
function BuilderWhereBody({
  fields,
  where,
  taskTypes,
  onChangeWhere,
}: {
  fields: readonly BiBuilderFieldMeta[];
  where: BiBuilderQuery['where'];
  taskTypes: readonly ProcessType[];
  onChangeWhere: (next: BiBuilderQuery['where']) => void;
}) {
  const firstTypeId = taskTypes[0]?.id ?? '';
  const filterable = fields.filter(
    (f) =>
      f.filterable &&
      (isDynamicFieldKey(f.key) ||
        (SYSTEM_FILTER_KEYS.has(f.key) && (f.key !== 'typeId' || firstTypeId !== ''))),
  );
  if (filterable.length === 0 && where.length === 0) return null;

  const addFilter = () => {
    const first = filterable[0];
    if (!first || where.length >= 10) return;
    onChangeWhere([...where, defaultPredicateFor(first.key, firstTypeId)]);
  };

  const updateAt = (idx: number, nextPred: ConditionPredicate) =>
    onChangeWhere(where.map((item, i) => (i === idx ? nextPred : item)));

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">
          {ui.reports.builder.filtersLabel}
        </span>
        {filterable.length > 0 && where.length < 10 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-xs"
            onClick={addFilter}
          >
            <Plus className="mr-1 size-3" />
            {ui.reports.builder.addFilter}
          </Button>
        ) : null}
      </div>
      {where.map((pred, idx) => {
        const currentKey = fieldKeyOf(pred);
        if (!currentKey) return null;
        const fieldMeta = fields.find((f) => f.key === currentKey);
        return (
          <div key={idx} className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-2">
            <div className="flex items-center gap-1.5">
              <Select
                value={currentKey}
                onValueChange={(v) => {
                  if (pred.kind === 'field' && isDynamicFieldKey(v)) {
                    const nextMeta = fields.find((f) => f.key === v);
                    const nextVal =
                      typeof pred.value === 'string' || typeof pred.value === 'number'
                        ? coerceFieldInput(String(pred.value), nextMeta)
                        : pred.value;
                    updateAt(idx, {
                      ...pred,
                      field: v as typeof pred.field,
                      ...(nextVal !== undefined ? { value: nextVal } : {}),
                    });
                    return;
                  }
                  updateAt(idx, defaultPredicateFor(v, firstTypeId));
                }}
              >
                <SelectTrigger className="h-8 flex-1 text-xs">
                  <SelectValue placeholder={ui.reports.labels.filterSelectField} />
                </SelectTrigger>
                <SelectContent position="popper">
                  {filterable.map((f) => (
                    <SelectItem key={f.key} value={f.key}>
                      {f.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={ui.reports.aria.removeRule}
                onClick={() => onChangeWhere(where.filter((_, i) => i !== idx))}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>

            {pred.kind === 'type_is' ? (
              <Select
                value={pred.typeId}
                onValueChange={(v) => updateAt(idx, { kind: 'type_is', typeId: v })}
              >
                <SelectTrigger className="h-8 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {taskTypes.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : pred.kind === 'system_state' ? (
              <Select
                value={pred.state}
                onValueChange={(v) =>
                  updateAt(idx, { kind: 'system_state', state: v as TaskSystemState })
                }
              >
                <SelectTrigger className="h-8 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {SYSTEM_STATES.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : pred.kind === 'outcome' ? (
              <Select
                value={pred.outcome}
                onValueChange={(v) =>
                  updateAt(idx, { kind: 'outcome', outcome: v as StageOutcome })
                }
              >
                <SelectTrigger className="h-8 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {OUTCOMES.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : pred.kind === 'field' ? (
              <DynamicFieldPredicateRow
                pred={pred}
                fieldMeta={fieldMeta}
                onChange={(next) => updateAt(idx, next)}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** Строка оператора и значения для динамического предиката (`kind: 'field'`). */
function DynamicFieldPredicateRow({
  pred,
  fieldMeta,
  onChange,
}: {
  pred: Extract<ConditionPredicate, { kind: 'field' }>;
  fieldMeta: BiBuilderFieldMeta | undefined;
  onChange: (next: ConditionPredicate) => void;
}) {
  const opMeta = FILTER_OPS.find((o) => o.value === pred.op) ?? FILTER_OPS[0]!;
  const isNumeric = fieldMeta !== undefined && NUMERIC_KINDS.has(fieldMeta.valueKind);
  return (
    <div className="flex items-center gap-1.5">
      <Select
        value={pred.op}
        onValueChange={(v) => {
          const op = v as ConditionFieldOp;
          const needsVal = op !== 'filled' && op !== 'not_filled';
          onChange({
            ...pred,
            op,
            value: needsVal ? (pred.value ?? (isNumeric ? 0 : '')) : undefined,
          });
        }}
      >
        <SelectTrigger className="h-8 w-32 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          {FILTER_OPS.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {opMeta.needsValue ? (
        <Input
          type={isNumeric ? 'number' : 'text'}
          value={
            typeof pred.value === 'string' || typeof pred.value === 'number'
              ? String(pred.value)
              : ''
          }
          placeholder={ui.reports.labels.filterValuePlaceholder}
          onChange={(e) =>
            onChange({ ...pred, value: coerceFieldInput(e.target.value, fieldMeta) })
          }
          className="h-8 flex-1 text-xs"
        />
      ) : null}
    </div>
  );
}
