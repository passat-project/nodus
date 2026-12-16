import { useContext } from 'react';
import { QueryClientContext, useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import {
  ui,
  type BiBuilderFieldMeta,
  type BiBuilderQuery,
  type ConditionPredicate,
  type ProcessType,
  type StageOutcome,
  type TaskSystemState,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { api } from '../../api-client.js';
import { automationKeys } from '../../api/automation-keys.js';
import {
  coerceFieldInput,
  DynamicFieldPredicateRow,
  OUTCOMES,
  SYSTEM_STATES,
} from './widget-inspector-builder-where-row.js';

/** Допустимые системные поля `where` по сущности конструктора (#1616). */
function allowedSystemFilterKeys(entity: BiBuilderQuery['entity']): ReadonlySet<string> {
  if (entity === 'tasks') return new Set(['typeId', 'status', 'stageOutcome']);
  if (entity === 'letters') return new Set(['status']);
  return new Set();
}

const isDynamicFieldKey = (key: string) =>
  key.startsWith('cf.') || key.startsWith('ind.') || key.startsWith('ancestor.');

/** Возвращает ключ поля конструктора, соответствующий текущему предикату. */
function fieldKeyOf(pred: ConditionPredicate, allowedSystem: ReadonlySet<string>): string | null {
  if (pred.kind === 'field') return pred.field;
  if (pred.kind === 'type_is') return allowedSystem.has('typeId') ? 'typeId' : null;
  if (pred.kind === 'system_state') return allowedSystem.has('status') ? 'status' : null;
  if (pred.kind === 'outcome') return allowedSystem.has('stageOutcome') ? 'stageOutcome' : null;
  return null;
}

/** Создаёт предикат по умолчанию для выбранного ключа поля конструктора (#1616). */
function defaultPredicateFor(key: string, defaultTypeId: string): ConditionPredicate {
  if (key === 'typeId') return { kind: 'type_is', typeId: defaultTypeId };
  if (key === 'status') return { kind: 'system_state', state: 'active' };
  if (key === 'stageOutcome') return { kind: 'outcome', outcome: 'success' };
  return { kind: 'field', field: key as `cf.${string}`, op: 'filled' };
}

/** Секция настройки фильтров виджета (`query.where`: системные `type_is`/`system_state`/`outcome` и динамические `cf.*`/`ind.*`/`ancestor.*`). */
export function BuilderWhereSection(props: {
  entity?: BiBuilderQuery['entity'];
  fields: readonly BiBuilderFieldMeta[];
  where: BiBuilderQuery['where'];
  onChangeWhere: (next: BiBuilderQuery['where']) => void;
}) {
  const entity = props.entity ?? 'tasks';
  const queryClient = useContext(QueryClientContext);
  const hasTypeField =
    entity === 'tasks' && props.fields.some((f) => f.key === 'typeId' && f.filterable);
  if (queryClient && hasTypeField) {
    return <BuilderWhereWithTaskTypes {...props} entity={entity} />;
  }
  return <BuilderWhereBody {...props} entity={entity} taskTypes={[]} />;
}

/** Обёртка с загрузкой каталога типов задач при наличии `QueryClientProvider`. */
function BuilderWhereWithTaskTypes(props: {
  entity: BiBuilderQuery['entity'];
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
  entity,
  fields,
  where,
  taskTypes,
  onChangeWhere,
}: {
  entity: BiBuilderQuery['entity'];
  fields: readonly BiBuilderFieldMeta[];
  where: BiBuilderQuery['where'];
  taskTypes: readonly ProcessType[];
  onChangeWhere: (next: BiBuilderQuery['where']) => void;
}) {
  const allowedSystem = allowedSystemFilterKeys(entity);
  const firstTypeId = taskTypes[0]?.id ?? '';
  const filterable = fields.filter(
    (f) =>
      f.filterable &&
      (isDynamicFieldKey(f.key) ||
        (allowedSystem.has(f.key) && (f.key !== 'typeId' || firstTypeId !== ''))),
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
        const currentKey = fieldKeyOf(pred, allowedSystem);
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
