import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { hasConditionRules } from '@nodus/contracts';
import type {
  ConditionPredicate,
  StepCondition,
  WorkflowCondition,
  WorkflowDraftDocument,
  WorkflowStep,
  WorkflowTransitionRules,
} from '@nodus/contracts';

import { useNodeKinds } from '../../../shared/api/node-kinds.js';
import { useProjectTypes } from '../../../shared/api/projects-list.js';
import { workflowDetailOptions } from '../../../shared/workflow/workflow-api.js';
import { useProcessTypes } from './automation-api.js';

/**
 * Живые факты общей выборки (#635) для проверок документа в редакторе:
 * типы, стадии их активных маршрутов, виды папок. Те же факты собирает
 * сервер на публикации (condition-facts.ts в API) — редактор и публикация
 * ругаются одинаково. Грузятся только когда в документе есть правила
 * выборки (`hasConditionRules`), иначе пусто.
 */
export function useConditionFacts(document: WorkflowDraftDocument): {
  conditionTypeFacts?: ReadonlySet<string>;
  conditionStageFacts?: ReadonlyMap<string, ReadonlySet<string>>;
  conditionNodeKindFacts?: ReadonlySet<string>;
} {
  const needed = hasConditionRules(document);
  // Живые типы задач/писем, проектов и папок (архив фильтрует сервер).
  const typesQuery = useProcessTypes();
  const projectTypesQuery = useProjectTypes();
  const nodeKindsQuery = useNodeKinds();

  const types = useMemo(() => typesQuery.data ?? [], [typesQuery.data]);
  const projectTypes = useMemo(() => projectTypesQuery.data ?? [], [projectTypesQuery.data]);
  const workflowByType = useMemo(
    () =>
      new Map([
        ...types.map((type) => [type.id, type.workflowId] as const),
        ...projectTypes.map((type) => [type.id, type.workflowId] as const),
      ]),
    [types, projectTypes],
  );
  // type_is этой выборки → стадии маршрутов этих типов (для stage_is).
  const typeIsIds = useMemo(() => {
    if (!needed) return [];
    const ids = new Set<string>();
    for (const transition of document.transitions) collectRules(transition.rules, ids);
    for (const action of document.actions ?? []) collectRules(action.rules, ids);
    // Правила типа (#448): условия правила и условия его шагов — публикация
    // проверяет шаги той же грамматикой выборки, включая вложенные «для
    // каждой записи».
    for (const rule of document.rules ?? []) {
      collectConditions(rule.conditions, ids);
      for (const step of rule.steps) collectStep(step, ids);
    }
    return [...ids];
  }, [needed, document]);

  const stageQueries = useQueries({
    queries: typeIsIds.map((typeId) => workflowDetailOptions(workflowByType.get(typeId) ?? '')),
  });

  return useMemo(() => {
    if (!needed) return {};
    const conditionStageFacts = new Map<string, ReadonlySet<string>>();
    let stagesReady = typeIsIds.length > 0;
    typeIsIds.forEach((typeId, index) => {
      const detail = stageQueries[index]?.data;
      if (detail) {
        conditionStageFacts.set(typeId, new Set(detail.document.stages.map((stage) => stage.id)));
      } else {
        stagesReady = false;
      }
    });
    const nodeKinds = nodeKindsQuery.data;
    return {
      conditionTypeFacts:
        typesQuery.data && projectTypesQuery.data
          ? new Set([...types.map((type) => type.id), ...projectTypes.map((type) => type.id)])
          : undefined,
      conditionNodeKindFacts: nodeKinds
        ? new Set(nodeKinds.filter((kind) => kind.archivedAt === null).map((kind) => kind.id))
        : undefined,
      // Стадии — только полным набором: неполный факт молча пропустил бы
      // мёртвую ссылку stage_is.
      ...(typeIsIds.length === 0 || stagesReady ? { conditionStageFacts } : {}),
    };
  }, [
    needed,
    typeIsIds,
    stageQueries,
    types,
    projectTypes,
    typesQuery.data,
    projectTypesQuery.data,
    nodeKindsQuery.data,
  ]);
}

function collectTypeIs(where: readonly ConditionPredicate[], ids: Set<string>): void {
  for (const predicate of where) {
    if (predicate.kind === 'type_is') ids.add(predicate.typeId);
    else if (predicate.kind === 'type_in') {
      for (const tid of predicate.typeIds) ids.add(tid);
    }
  }
}

/** Условия владельца кнопки (переход/действие): условия и проверки records. */
function collectRules(rules: WorkflowTransitionRules, ids: Set<string>): void {
  for (const rule of rules.validators) {
    if (rule.kind === 'records') collectTypeIs(rule.query.where, ids);
  }
  collectConditions(rules.conditions, ids);
  // Условия шагов кнопки (#634) — как на сервере (publish condition-facts).
  for (const step of rules.steps) collectStep(step, ids);
}

/** Условия правила или шага: общая выборка records несёт предикаты type_is. */
function collectConditions(
  conditions: readonly (StepCondition | WorkflowCondition)[],
  ids: Set<string>,
): void {
  for (const condition of conditions) {
    if (condition.kind === 'records') collectTypeIs(condition.query.where, ids);
  }
}

/** Условие шага и вложенных шагов «для каждой записи» (#448, #634). У
 *  служебных шагов перехода условия нет — их пропускаем. */
function collectStep(step: WorkflowStep, ids: Set<string>): void {
  if ('condition' in step && step.condition?.kind === 'records') {
    collectTypeIs(step.condition.query.where, ids);
  }
  if (step.kind === 'for_each') {
    for (const nested of step.steps) collectStep(nested, ids);
  }
}
