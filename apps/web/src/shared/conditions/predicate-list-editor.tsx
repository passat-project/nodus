import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import {
  CONDITION_FIELD_OPS_BY_TYPE,
  CONDITION_LIMITS,
  customFieldKey,
  ui,
  type ConditionPredicate,
  type CustomFieldDefinition,
  type ProcessType,
} from '@nodus/contracts';

import { workflowDetailOptions } from '../workflow/workflow-api.js';
import { AddRuleMenu } from './condition-phrase.js';
import { PredicateRow } from './predicate-row.js';

/** Доступные виды предикатов по типу сущности выборки. */
export type PredicateTargetModule = 'task' | 'registry' | 'node' | 'project';

const PREDICATE_KINDS: Record<PredicateTargetModule, readonly ConditionPredicate['kind'][]> = {
  task: ['type_is', 'type_in', 'field', 'stage_is', 'system_state', 'outcome', 'result_issued'],
  registry: ['field'],
  node: ['field'],
  project: ['field'],
};

/**
 * Полноценный визуальный редактор списка предикатов `ConditionPredicate[]` (#865):
 * используется для произвольных условий `where` и `match` показателей типа папки,
 * а также внутри условий показа и проверок действий папки.
 */
export function PredicateListEditor({
  predicates,
  targetModule,
  definitions,
  taskTypes = [],
  contextTypeIds = [],
  readOnly,
  emptyHint,
  maxItems = CONDITION_LIMITS.predicates,
  onChange,
}: {
  predicates: readonly ConditionPredicate[];
  targetModule: PredicateTargetModule;
  definitions: readonly CustomFieldDefinition[];
  taskTypes?: readonly ProcessType[];
  /** Уже зафиксированные типы задач источника (например, `source.typeIds` показателя). */
  contextTypeIds?: readonly string[];
  readOnly: boolean;
  emptyHint?: string;
  maxItems?: number;
  onChange: (next: ConditionPredicate[]) => void;
}) {
  const t = ui.automation.condition;
  const allowedKinds = PREDICATE_KINDS[targetModule];

  const stageTypeIds = useMemo(() => {
    const ids = new Set<string>(contextTypeIds);
    for (const p of predicates) {
      if (p.kind === 'type_is' && p.typeId) ids.add(p.typeId);
      else if (p.kind === 'type_in') {
        for (const tid of p.typeIds) if (tid) ids.add(tid);
      }
    }
    return [...ids];
  }, [contextTypeIds, predicates]);

  const typeById = useMemo(() => new Map(taskTypes.map((type) => [type.id, type])), [taskTypes]);
  const workflowQueries = useQueries({
    queries: stageTypeIds.map((id) => workflowDetailOptions(typeById.get(id)?.workflowId ?? '')),
  });
  const stagesByType = useMemo(() => {
    const map = new Map<string, readonly { id: string; name: string }[]>();
    stageTypeIds.forEach((id, index) => {
      const detail = workflowQueries[index]?.data;
      if (detail) {
        map.set(
          id,
          detail.document.stages.map(({ id: sid, name }) => ({ id: sid, name })),
        );
      }
    });
    return map;
  }, [stageTypeIds, workflowQueries]);

  /** Создать заготовку предиката выбранного вида. */
  function makePredicate(kind: ConditionPredicate['kind']): ConditionPredicate {
    switch (kind) {
      case 'type_is':
        return { kind: 'type_is', typeId: taskTypes[0]?.id ?? '' };
      case 'type_in':
        return { kind: 'type_in', typeIds: taskTypes[0]?.id ? [taskTypes[0].id] : [] };
      case 'field': {
        const first = definitions[0];
        const op = CONDITION_FIELD_OPS_BY_TYPE[first?.type ?? 'text'][0] ?? 'eq';
        return {
          kind: 'field',
          field: customFieldKey(first?.id ?? '00000000-0000-0000-0000-000000000000'),
          op,
        };
      }
      case 'stage_is': {
        const firstStage = stageTypeIds.flatMap((id) => stagesByType.get(id) ?? [])[0];
        return { kind: 'stage_is', stageId: firstStage?.id ?? '' };
      }
      case 'system_state':
        return { kind: 'system_state', state: 'active' };
      case 'outcome':
        return { kind: 'outcome', outcome: 'success' };
      case 'result_issued':
        return { kind: 'result_issued' };
    }
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      {predicates.length === 0 && emptyHint ? (
        <p className="text-xs text-muted-foreground">{emptyHint}</p>
      ) : null}

      {predicates.map((predicate, index) => (
        <PredicateRow
          key={`${predicate.kind}:${index}`}
          predicate={predicate}
          allowedKinds={allowedKinds}
          definitions={definitions}
          taskTypes={taskTypes}
          stageTypeIds={stageTypeIds}
          stagesByType={stagesByType}
          readOnly={readOnly}
          makePredicate={makePredicate}
          onChange={(next) => onChange(predicates.map((item, i) => (i === index ? next : item)))}
          onRemove={() => onChange(predicates.filter((_, i) => i !== index))}
        />
      ))}

      {!readOnly && predicates.length < maxItems ? (
        <div>
          <AddRuleMenu
            label={ui.nodeKinds.indicators.addPredicate}
            items={allowedKinds.map((kind) => ({
              id: kind,
              label: t.predicates[kind],
              disabled:
                (kind === 'field' && definitions.length === 0) ||
                ((kind === 'type_is' || kind === 'type_in') && taskTypes.length === 0) ||
                (kind === 'stage_is' && stageTypeIds.length === 0),
              title:
                kind === 'stage_is' && stageTypeIds.length === 0 ? t.stageNeedsType : undefined,
              onSelect: () => onChange([...predicates, makePredicate(kind)]),
            }))}
          />
        </div>
      ) : null}
    </div>
  );
}
