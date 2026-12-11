import {
  isFinalState,
  type DeciderSource,
  type WorkflowActorRole,
  type WorkflowCondition,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type {
  WorkflowActor,
  WorkflowEntityAdapter,
} from '../../../../core/ports/workflow-entity.port.js';
import type { TransitionDef } from '../transition-rules.js';
import type { ActionDef, LoadedWorkflow, WorkflowRepository } from '../workflow.repository.js';

/** Субъект «никто»: роли записи читаются без актора (держатели, #463/#438). */
const NOBODY: WorkflowActor = { id: '00000000-0000-0000-0000-000000000000', permissions: [] };

/** Извлекает роли и источники решающих из условий «кто видит» кнопки или действия. */
function collectConditionTargets(
  conditions: readonly WorkflowCondition[],
  defaultActionRoles: readonly WorkflowActorRole[],
  roles: Set<WorkflowActorRole>,
  deciderSources: DeciderSource[],
): void {
  let hasActorCondition = false;
  for (const condition of conditions) {
    if (condition.kind === 'role_in') {
      hasActorCondition = true;
      for (const role of condition.roles) roles.add(role);
    } else if (condition.kind === 'decider_in') {
      hasActorCondition = true;
      deciderSources.push(condition.source);
    } else if (condition.kind === 'permission' || condition.kind === 'press_participant') {
      // Право и участник сбора не делают человека держателем сами по себе,
      // но условие «кто видит» при этом НЕ пустое — роль по умолчанию не подставляется.
      hasActorCondition = true;
    }
  }
  if (!hasActorCondition) {
    for (const role of defaultActionRoles) roles.add(role);
  }
}

/** Проверяет применимость перехода к текущему статусу (включая «из любого»). */
function isTransitionApplicable(
  transition: TransitionDef,
  stageId: string,
  currentState: string | undefined,
  stageStates: ReadonlyMap<string, string>,
): boolean {
  if (transition.fromStageId === stageId) return true;
  if (transition.fromStageId !== null) return false;
  if (transition.toStageId === stageId) return false;
  if (currentState === 'closed' && stageStates.get(transition.toStageId) === 'closed') {
    return false;
  }
  return true;
}

/** Проверяет применимость действия без смены статуса к текущему статусу (#438/#633). */
function isActionApplicable(
  action: ActionDef,
  stageId: string,
  currentState: string | undefined,
): boolean {
  if (action.stageId === stageId) return true;
  if (action.stageId !== null) return false;
  return !currentState || !isFinalState(currentState);
}

/**
 * Роли и источники решающих, от которых в текущем статусе ЖДУТ кнопку (#438/#463, ADR-0026):
 * - переходы текущего статуса и «из любого» с `intent === 'action'` (не коллективные);
 * - действия без смены статуса с `intent === 'action'`;
 * - пустые условия «кто видит» → `defaultActionRole` (для задач `'assignee'`);
 * - условие `permission` держателя не даёт (возможность ≠ ожидание).
 */
export function awaitingTargets(
  workflow: Pick<LoadedWorkflow, 'stages' | 'transitions' | 'actions'>,
  stageId: string,
  options: {
    pressTransitionIds?: ReadonlySet<string>;
    excludeTransitionIds?: ReadonlySet<string>;
    includeTransitionIds?: ReadonlySet<string>;
    defaultActionRole?: WorkflowActorRole;
    defaultActionRoles?: readonly WorkflowActorRole[];
  } = {},
): { roles: WorkflowActorRole[]; deciderSources: DeciderSource[] } {
  const pressIds = options.pressTransitionIds ?? new Set<string>();
  const defaultRoles =
    options.defaultActionRoles ?? (options.defaultActionRole ? [options.defaultActionRole] : []);
  const stageStates = new Map(workflow.stages.map((s) => [s.id, s.systemState]));
  const currentState = stageStates.get(stageId);
  // Завершённая/отменённая запись никогда не должна требовать действия пользователя
  // (кнопки «Возобновить» / «Восстановить» — возврат из архива, не входящее действие).
  if (currentState && isFinalState(currentState)) {
    return { roles: [], deciderSources: [] };
  }
  const roles = new Set<WorkflowActorRole>();
  const deciderSources: DeciderSource[] = [];

  for (const transition of workflow.transitions) {
    if (!isTransitionApplicable(transition, stageId, currentState, stageStates)) continue;
    // Если адаптер передал белый список готовых ручных вех (проекты, #1416) —
    // в ожидание попадают строго переходы из этого списка.
    if (options.includeTransitionIds && !options.includeTransitionIds.has(transition.id)) continue;
    // Переходы, которые выполняет автоматика (например, авто-вехи схемы проекта),
    // не требуют ручного нажатия и не создают ожидание у руководства (#1416).
    if (options.excludeTransitionIds?.has(transition.id)) continue;
    // Коллективная кнопка (#434/#463): держателей даёт только `pressWaiting`,
    // а не роли условий — иначе нажавший оставался бы в `*_action_holders`.
    if (transition.intent !== 'action' || transition.press || pressIds.has(transition.id)) {
      continue;
    }
    collectConditionTargets(transition.rules.conditions, defaultRoles, roles, deciderSources);
  }

  // При режиме белого списка готовых вех (проекты) обычные действия вне вех не создают ожидания.
  if (!options.includeTransitionIds) {
    for (const action of workflow.actions ?? []) {
      if ((action.intent ?? 'service') !== 'action') continue;
      if (!isActionApplicable(action, stageId, currentState)) continue;
      collectConditionTargets(action.rules.conditions, defaultRoles, roles, deciderSources);
    }
  }

  return { roles: [...roles], deciderSources };
}

/**
 * Совместимая обёртка для точечного расчёта ролей только по переходам (#463).
 */
export function awaitingRoles(
  transitions: readonly TransitionDef[],
  stageId: string,
  pressTransitionIds: ReadonlySet<string> = new Set(),
): WorkflowActorRole[] {
  return awaitingTargets({ stages: [], transitions: [...transitions], actions: [] }, stageId, {
    pressTransitionIds,
  }).roles;
}

/** От кого ждут кнопку (#438/#463, ADR-0026 п.2): люди ролей кнопок-«действий»
 *  текущего статуса (и «из любого»), решающие `decider_in`, действия с `intent = 'action'`
 *  и ожидающие отметки сбора. Проекцию держателей пишет модуль-владелец записи. */
export async function awaitingOf(
  tx: TransactionClient,
  adapter: WorkflowEntityAdapter,
  workflows: Pick<WorkflowRepository, 'load'>,
  entityId: string,
): Promise<string[]> {
  if (!adapter.peopleOfRoles && !adapter.decidersOf && !adapter.pressWaiting) return [];
  const subject = await adapter.subject(tx, entityId, NOBODY, { awaitingProbe: true });
  const workflow = await workflows.load(subject.workflowId, tx);
  const { roles, deciderSources } = awaitingTargets(workflow, subject.stageId, {
    pressTransitionIds: subject.pressTransitionIds,
    excludeTransitionIds: subject.excludeAwaitingTransitionIds,
    includeTransitionIds: subject.includeAwaitingTransitionIds,
    defaultActionRole: adapter.defaultActionRole,
    defaultActionRoles: adapter.defaultActionRoles,
  });
  const people =
    roles.length > 0 && adapter.peopleOfRoles
      ? await adapter.peopleOfRoles(tx, entityId, roles)
      : [];
  const deciders =
    deciderSources.length > 0 && adapter.decidersOf
      ? await adapter.decidersOf(tx, entityId, deciderSources)
      : [];
  const waiting = (await adapter.pressWaiting?.(tx, entityId)) ?? [];
  return [...new Set([...people, ...deciders, ...waiting])];
}
