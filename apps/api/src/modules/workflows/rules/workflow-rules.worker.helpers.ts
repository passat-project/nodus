import {
  ErrorCode,
  Permission,
  type WorkflowRule,
  type WorkflowRuleRunReason,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { RoleMembershipReader } from '../../../core/ports/role-membership.port.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ConditionHost } from '../../custom-fields/ports/condition-records.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { RuleJobData } from './workflow-rules.queue.js';

/**
 * Причина отказа в журнале: отказ шага — его детали (номер шага и причина),
 * отказ домена — наша формулировка (настройщику её можно показать), прочие
 * ошибки — нейтральный текст: подробности исключения (SQL, пути, тексты
 * драйверов) остаются только в логе воркера.
 */
export function failureReasonOf(error: unknown): WorkflowRuleRunReason {
  if (error instanceof DomainException) {
    if (error.code === ErrorCode.WORKFLOW_STEP_FAILED) {
      return { kind: 'step', details: error.details ?? {} };
    }
    return { kind: 'error', message: error.message.slice(0, 500) };
  }
  return { kind: 'error', message: 'internal error' };
}

/**
 * Глубина цепочки правил события (#448): изменение сделано правилом или
 * шагом кнопки цели, вызванной правилом через `runTargetSteps: true` —
 * учитываем числовой `chain` любого `via` (защита от бесконечного цикла);
 * обычное нажатие кнопки человеком `chain` не несёт (возвращает 0).
 */
export function eventChainOf(payload: Record<string, unknown>): number {
  const via = payload['via'];
  if (typeof via !== 'object' || via === null) return 0;
  const mark = via as { kind?: unknown; chain?: unknown };
  if (typeof mark.chain === 'number') return mark.chain;
  return mark.kind === 'rule' ? 1 : 0;
}

/** Порты проверки владельца правила на проекте-хосте (fail-closed, #856). */
export interface RuleOwnerHostDeps {
  projects?: ProjectReader;
  roles?: RoleMembershipReader;
  profiles?: UserProfileReader;
}

/**
 * Проверяет, имеет ли активный владелец правила (`ownerId !== null`) право исполнять
 * правило на проекте-хосте (`recordKind: 'project' | 'node'`, fail-closed, #856):
 * - деактивированный пользователь (`filterActiveUserIds`) всегда отклоняется;
 * - безусловный обход — только при `Permission.WORKFLOW_MANAGE` (read-only надзор
 *   `project.view_secret` не может мутировать чужой секретный проект);
 * - для остальных проверяется `refsFor` с пустыми правами (проходят только открытые
 *   проекты и секретные проекты, где владелец — реальный участник).
 */
export async function canOwnerRunOnProjectHost(
  data: Pick<RuleJobData, 'recordKind' | 'recordId'>,
  ownerId: string | null,
  payload: Record<string, unknown>,
  deps: RuleOwnerHostDeps,
): Promise<boolean> {
  if (!ownerId || (data.recordKind !== 'project' && data.recordKind !== 'node')) return true;
  if (!deps.projects || !deps.roles || !deps.profiles) return false;
  const active = await deps.profiles.filterActiveUserIds([ownerId]);
  if (!active.includes(ownerId)) return false;
  const permissions = await deps.roles.effectivePermissions(ownerId);
  if (permissions.includes(Permission.WORKFLOW_MANAGE)) return true;
  let projectId: string | null =
    data.recordKind === 'project'
      ? data.recordId
      : typeof payload['projectId'] === 'string'
        ? payload['projectId']
        : null;
  if (
    !projectId &&
    data.recordKind === 'node' &&
    typeof deps.projects.numberContext === 'function'
  ) {
    const ctx = await deps.projects.numberContext([], [data.recordId]);
    projectId = ctx.nodes[0]?.projectId ?? null;
  }
  if (!projectId) return false;
  // Пустые права: `project.view_secret` не даёт прав на исполнение мутаций в чужом секретном проекте.
  const refs = await deps.projects.refsFor({ id: ownerId, permissions: [] }, [projectId]);
  return refs.some((ref) => ref.id === projectId);
}

/**
 * Скрывает `ownerId` при автоотключении правила на невидимом владельцу проекте
 * (защита от side-channel оракула по секретным проектам, #856).
 */
export async function safeDisabledOwnerId(
  data: Pick<RuleJobData, 'recordKind' | 'recordId'>,
  ownerId: string | null,
  payload: Record<string, unknown>,
  deps: RuleOwnerHostDeps,
): Promise<string | null> {
  if (!ownerId) return null;
  if (data.recordKind !== 'project' && data.recordKind !== 'node') return ownerId;
  if (!deps.projects || !deps.roles || !deps.profiles) return null;
  const active = await deps.profiles.filterActiveUserIds([ownerId]);
  if (!active.includes(ownerId)) return null;
  const permissions = await deps.roles.effectivePermissions(ownerId);
  if (
    permissions.includes(Permission.WORKFLOW_MANAGE) ||
    permissions.includes(Permission.PROJECT_VIEW_SECRET)
  ) {
    return ownerId;
  }
  return (await canOwnerRunOnProjectHost(data, ownerId, payload, deps)) ? ownerId : null;
}

/** Строит `ConditionHost` для запуска правила (со снимком контекста для `registry_row_deleted`, #636). */
export function conditionHostOf(
  recordKind: RuleJobData['recordKind'],
  recordId: string,
  eventKind: WorkflowRule['event']['kind'],
  payload: Record<string, unknown>,
): ConditionHost {
  const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  return {
    kind: recordKind,
    id: recordId,
    ...(recordKind === 'registry_row' &&
    eventKind === 'registry_row_deleted' &&
    typeof payload.registryId === 'string'
      ? {
          snapshot: {
            typeId: payload.registryId,
            projectId: strOrNull(payload.projectId),
            nodeId: strOrNull(payload.nodeId),
            taskId: strOrNull(payload.taskId),
            letterId: strOrNull(payload.letterId),
            values: {},
          },
        }
      : {}),
  };
}
