import type { CustomFieldValues, FormulaHostKind, WorkflowStartBranch } from '@nodus/contracts';
import { isPreOpenBranchCondition } from '@nodus/contracts';
import { evaluate, type FormulaResolver } from '@nodus/formula-engine';

import { findDemoNodeRow } from '../../mocks/data/project-nodes.js';
import { getMockActor } from '../../mocks/mock-actor.js';

import { findDemoTask } from './formula-state.js';
import { isTaskVisible, projectRecord, resolverForHost } from './formula-resolver.js';

/** Системные роли ещё не созданной записи (зеркало серверного `buildCreationHostData`, #1808 Р11). */
function creationSystemFor(
  hostKind: FormulaHostKind,
  actorId: string,
  extra?: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const base: Record<string, unknown> =
    hostKind === 'task'
      ? { creator: actorId, assignee: actorId }
      : hostKind === 'project'
        ? { manager: actorId }
        : hostKind === 'letter'
          ? { executor: actorId }
          : hostKind === 'registry_row'
            ? { createdBy: actorId }
            : {};
  return extra ? { ...base, ...extra } : base;
}

/**
 * Резолвер ещё не созданной записи (префилл окна создания и ветки старта, Р12/#1808):
 * место задаёт проект/папка/родитель, роли берутся от актёра. Невидимое или
 * несуществующее место — null (мок-эндпоинт отвечает 404).
 */
export function demoCreationResolver(creation: {
  hostKind: FormulaHostKind;
  projectId?: string | null;
  nodeId?: string | null;
  parentId?: string | null;
  customFields?: CustomFieldValues;
  system?: Readonly<Record<string, unknown>>;
}): FormulaResolver | null {
  let effectiveProjectId = creation.projectId ?? null;
  let effectiveNodeId = creation.nodeId ?? null;
  if (creation.parentId) {
    const parent = findDemoTask(creation.parentId);
    if (!parent || !isTaskVisible(parent)) return null;
    if (!effectiveProjectId && parent.project?.id) effectiveProjectId = parent.project.id;
    if (!effectiveNodeId && parent.nodeId && effectiveProjectId === (parent.project?.id ?? null)) {
      effectiveNodeId = parent.nodeId;
    }
  }
  if (effectiveNodeId) {
    const node = findDemoNodeRow(effectiveNodeId);
    if (!node) return null;
    if (effectiveProjectId && node.projectId !== effectiveProjectId) return null;
    if (!effectiveProjectId) effectiveProjectId = node.projectId;
  }
  if (effectiveProjectId && !projectRecord(effectiveProjectId)) return null;
  const actorId = getMockActor().id;
  return resolverForHost({
    kind: creation.hostKind,
    id: '00000000-0000-4000-8000-000000000000',
    customFields: creation.customFields ?? {},
    projectId: effectiveProjectId,
    nodeId: effectiveNodeId,
    parentId: creation.parentId ?? null,
    system: creationSystemFor(creation.hostKind, actorId, creation.system),
  });
}

/**
 * Оценка условных веток старта по принципу `match_first` в моке (#1808 Р7/Р8):
 * при ошибке вычисления формулы ветка безопасно пропускается (как на сервере).
 */
export function matchDemoStartBranch(
  branches: readonly WorkflowStartBranch[],
  resolver: FormulaResolver,
  opts: { preOpenOnly?: boolean } = {},
): WorkflowStartBranch | null {
  if (branches.length === 0) return null;
  for (const branch of branches) {
    if (opts.preOpenOnly && !isPreOpenBranchCondition(branch.condition)) continue;
    const res = evaluate(branch.condition, resolver);
    if (!res.error && res.value === true) return branch;
  }
  return null;
}
