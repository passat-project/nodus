import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import {
  hasConditionRules,
  hasCreationPreset,
  typeAllowedInProjectType,
  typeConfigOf,
} from '@nodus/contracts';
import type {
  ConditionPredicate,
  StepCondition,
  WorkflowCondition,
  WorkflowDraftDocument,
  WorkflowStep,
  WorkflowTransitionRules,
} from '@nodus/contracts';

import { useNodeKinds } from '../../../shared/api/node-kinds.js';
import { projectsAvailable } from '../../../shared/api/projects-available.js';
import { useProjectsList, useProjectTypes } from '../../../shared/api/projects-list.js';
import { workflowDetailOptions } from '../../../shared/workflow/workflow-api.js';
import { useProcessTypes } from './automation-api.js';

/**
 * Живые факты общей выборки (#635) для проверок документа в редакторе:
 * типы, стадии их активных маршрутов, виды папок. Те же факты собирает
 * сервер на публикации (condition-facts.ts в API) — редактор и публикация
 * ругаются одинаково. Грузятся только когда в документе есть правила
 * выборки (`hasConditionRules`), иначе пусто.
 */
export function useConditionFacts(
  document: WorkflowDraftDocument,
  ownerTypeId?: string,
): {
  conditionTypeFacts?: ReadonlySet<string>;
  conditionStageFacts?: ReadonlyMap<string, ReadonlySet<string>>;
  conditionNodeKindFacts?: ReadonlySet<string>;
  conditionIndicatorFacts?: ReadonlySet<string>;
  activeProjectIds?: ReadonlySet<string>;
} {
  const needed = hasConditionRules(document);
  // Пресет проекта проверяется и в базовой форме создания, и в кастомных формах веток старта.
  const projectPresetNeeded =
    projectsAvailable() &&
    ((Boolean(document.creation) && hasCreationPreset(document.creation!, 'project')) ||
      (document.startBranches ?? []).some(
        (b) => b.formMode === 'custom' && Boolean(b.form) && hasCreationPreset(b.form!, 'project'),
      ));
  // Живые типы задач/писем, проектов и папок (архив фильтрует сервер).
  const typesQuery = useProcessTypes();
  const projectTypesQuery = useProjectTypes();
  const nodeKindsQuery = useNodeKinds();
  const projectsQuery = useProjectsList({ enabled: projectPresetNeeded });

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
    const ownerType = ownerTypeId ? types.find((entry) => entry.id === ownerTypeId) : undefined;
    const ownerScope = ownerType ? typeConfigOf(ownerType).creation : null;
    // Живые проекты, разрешённые в «Где создаётся» типа (#1390): живая проверка
    // пресета поля «Проект» в редакторе совпадает с серверной публикацией.
    const activeProjectIds =
      projectPresetNeeded && projectsQuery.data
        ? new Set(
            projectsQuery.data.items
              .filter(
                (project) =>
                  !ownerScope ||
                  !project.type?.id ||
                  typeAllowedInProjectType(ownerScope, project.type.id),
              )
              .map((project) => project.id),
          )
        : undefined;
    if (!needed) return activeProjectIds ? { activeProjectIds } : {};
    const typesLoaded = Boolean(typesQuery.data && projectTypesQuery.data);
    const conditionStageFacts = new Map<string, ReadonlySet<string>>();
    let stagesReady = typeIsIds.length > 0;
    typeIsIds.forEach((typeId, index) => {
      const wfId = workflowByType.get(typeId);
      if (!wfId) {
        // Когда каталоги загружены, отсутствующий тип не имеет стадий и не должен блокировать проверку остальных типов.
        if (typesLoaded) conditionStageFacts.set(typeId, new Set());
        else stagesReady = false;
        return;
      }
      const detail = stageQueries[index]?.data;
      if (detail) {
        conditionStageFacts.set(typeId, new Set(detail.document.stages.map((stage) => stage.id)));
      } else {
        stagesReady = false;
      }
    });
    const nodeKinds = nodeKindsQuery.data;
    const liveKinds = nodeKinds ? nodeKinds.filter((kind) => kind.archivedAt === null) : undefined;
    return {
      conditionTypeFacts: typesLoaded
        ? new Set([...types.map((type) => type.id), ...projectTypes.map((type) => type.id)])
        : undefined,
      conditionNodeKindFacts: liveKinds ? new Set(liveKinds.map((kind) => kind.id)) : undefined,
      conditionIndicatorFacts: liveKinds
        ? new Set(liveKinds.flatMap((k) => (k.indicators ?? []).map((ind) => ind.id)))
        : undefined,
      // Стадии — только полным набором: неполный факт молча пропустил бы
      // мёртвую ссылку stage_is.
      ...(typeIsIds.length === 0 || stagesReady ? { conditionStageFacts } : {}),
      ...(activeProjectIds ? { activeProjectIds } : {}),
    };
  }, [
    needed,
    projectPresetNeeded,
    ownerTypeId,
    projectsQuery.data,
    typeIsIds,
    workflowByType,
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

/** Условие шага, выборка цели шага и вложенные шаги «для каждой записи» (#448, #634). У
 *  служебных шагов перехода условия нет — их пропускаем. */
function collectStep(step: WorkflowStep, ids: Set<string>): void {
  if ('condition' in step && step.condition?.kind === 'records') {
    collectTypeIs(step.condition.query.where, ids);
  }
  if ('target' in step && step.target?.where) {
    collectTypeIs(step.target.where, ids);
  }
  if (step.kind === 'for_each') {
    for (const nested of step.steps) collectStep(nested, ids);
  }
}
