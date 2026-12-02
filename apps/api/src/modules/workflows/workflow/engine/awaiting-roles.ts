import type { WorkflowActorRole } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type {
  WorkflowActor,
  WorkflowEntityAdapter,
} from '../../../../core/ports/workflow-entity.port.js';
import type { TransitionDef } from '../transition-rules.js';
import type { WorkflowRepository } from '../workflow.repository.js';

/** Субъект «никто»: роли записи читаются без актора (держатели, #463). */
const NOBODY: WorkflowActor = { id: '00000000-0000-0000-0000-000000000000', permissions: [] };

/**
 * Роли, от которых в статусе ЖДУТ кнопку (#463, ADR-0026 п.2): кнопки-
 * переходы из текущего статуса с назначением «действие» и условием «роль
 * записи». Условие «право» держателя не даёт (возможность ≠ ожидание),
 * служебные кнопки и действия без смены статуса — тоже: «+ Поручение» на
 * «В работе» не делает исполнителя письма должником. Коллективная кнопка
 * (#434) держателей даёт отметками сбора, а не ролью — её пропускаем.
 */
export function awaitingRoles(
  transitions: readonly TransitionDef[],
  stageId: string,
  pressTransitionIds: ReadonlySet<string> = new Set(),
): WorkflowActorRole[] {
  const roles = new Set<WorkflowActorRole>();
  for (const transition of transitions) {
    if (transition.fromStageId !== stageId) continue;
    // Коллективная кнопка (#434/#463): держателей даёт только `pressWaiting`,
    // а не роли условий — иначе нажавший оставался бы в `letter_action_holders`.
    if (
      transition.intent !== 'action' ||
      transition.press ||
      pressTransitionIds.has(transition.id)
    ) {
      continue;
    }
    for (const condition of transition.rules.conditions) {
      if (condition.kind === 'role_in') for (const role of condition.roles) roles.add(role);
    }
  }
  return [...roles];
}

/** От кого ждут кнопку (#463, ADR-0026 п.2): люди ролей кнопок-«действий»
 *  текущего статуса + ожидающие отметки сбора. Чистая функция маршрута и
 *  записи — проекцию держателей пишет модуль-владелец записи. */
export async function awaitingOf(
  tx: TransactionClient,
  adapter: WorkflowEntityAdapter,
  workflows: Pick<WorkflowRepository, 'load'>,
  entityId: string,
): Promise<string[]> {
  if (!adapter.peopleOfRoles) return [];
  const subject = await adapter.subject(tx, entityId, NOBODY);
  const workflow = await workflows.load(subject.workflowId, tx);
  const press = subject.pressTransitionIds ?? new Set<string>();
  const roles = awaitingRoles(workflow.transitions, subject.stageId, press);
  const people = roles.length > 0 ? await adapter.peopleOfRoles(tx, entityId, roles) : [];
  const waiting = (await adapter.pressWaiting?.(tx, entityId)) ?? [];
  return [...new Set([...people, ...waiting])];
}
