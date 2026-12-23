import {
  ErrorCode,
  Permission,
  type WorkflowRule,
  type WorkflowRuleRunReason,
} from '@nodus/contracts';

import { isRetryableTransactionError } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { RoleMembershipReader } from '../../../core/ports/role-membership.port.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { LetterRefReader } from '../../correspondence/ports/letter-ref-reader.port.js';
import type { ConditionHost } from '../../custom-fields/ports/condition-records.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import type { TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import type { RuleJobData } from './workflow-rules.queue.js';

/** Транзиентные коды Prisma и PostgreSQL, при которых правило нужно отправить
 *  на повтор BullMQ, а не фиксировать `failed` и не автоотключать правило. */
const TRANSIENT_PRISMA_CODES = new Set(['P2028', 'P2034', 'P1001', 'P1008', 'P1017']);
const TRANSIENT_PG_CODES = new Set(['40P01', '40001', '55P03', '57P01', '57P02', '57P03']);

/** Определяет, является ли ошибка временным сбоем БД/транзакции/блокировки. */
export function isTransientRuleError(error: unknown): boolean {
  if (error instanceof DomainException) return false;
  if (isRetryableTransactionError(error)) return true;
  if (typeof error !== 'object' || error === null) return false;
  const err = error as {
    code?: unknown;
    cause?: { code?: unknown };
    meta?: { code?: unknown; driverAdapterError?: { cause?: { originalCode?: unknown } } };
  };
  const codes = [
    err.code,
    err.cause?.code,
    err.meta?.code,
    err.meta?.driverAdapterError?.cause?.originalCode,
  ];
  return codes.some(
    (code) =>
      typeof code === 'string' &&
      (TRANSIENT_PRISMA_CODES.has(code) || TRANSIENT_PG_CODES.has(code)),
  );
}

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

/** Порты проверки владельца правила на хост-записи всех категорий (fail-closed). */
export interface RuleOwnerHostDeps {
  projects?: ProjectReader;
  roles?: RoleMembershipReader;
  profiles?: UserProfileReader;
  tasks?: TaskRefReader;
  letters?: LetterRefReader;
  registries?: RegistryReader;
}

/** Проверяет доступ владельца (без `workflow.manage`) к контексту строки реестра. */
async function canOwnerAccessRegistryHost(
  recordId: string,
  ownerId: string,
  payload: Record<string, unknown>,
  deps: RuleOwnerHostDeps,
  eventKind?: WorkflowRule['event']['kind'],
): Promise<boolean> {
  if (!deps.registries) return false;
  const registryId = typeof payload['registryId'] === 'string' ? payload['registryId'] : null;
  if (!registryId) return false;
  const actor = { id: ownerId, permissions: [] as string[] };
  if (eventKind === 'registry_row_deleted') {
    const canView = await deps.registries.canViewRegistry(registryId, actor);
    if (!canView) return false;
    const projectId = typeof payload['projectId'] === 'string' ? payload['projectId'] : null;
    if (projectId) {
      if (!deps.projects) return false;
      const refs = await deps.projects.refsFor(actor, [projectId]);
      if (!refs.some((ref) => ref.id === projectId)) return false;
    }
    const nodeId = typeof payload['nodeId'] === 'string' ? payload['nodeId'] : null;
    if (nodeId) {
      if (!deps.projects || typeof deps.projects.numberContext !== 'function') return false;
      const ctx = await deps.projects.numberContext([], [nodeId]);
      const nodeProjectId = ctx.nodes[0]?.projectId ?? null;
      if (!nodeProjectId) return false;
      const refs = await deps.projects.refsFor(actor, [nodeProjectId]);
      if (!refs.some((ref) => ref.id === nodeProjectId)) return false;
    }
    const taskId = typeof payload['taskId'] === 'string' ? payload['taskId'] : null;
    if (taskId) {
      if (!deps.tasks) return false;
      if (!(await deps.tasks.visibleFor(taskId, actor))) return false;
    }
    const letterId = typeof payload['letterId'] === 'string' ? payload['letterId'] : null;
    if (letterId) {
      if (!deps.letters) return false;
      if (!(await deps.letters.visibleFor(letterId, actor))) return false;
    }
    return true;
  }
  return deps.registries.rowVisibleFor(recordId, registryId, actor);
}

/**
 * Проверяет, имеет ли активный владелец правила (`ownerId !== null`) право исполнять
 * правило на хост-записи любого вида (`project | node | task | letter | registry_row`, fail-closed):
 * - деактивированный пользователь (`filterActiveUserIds`) отклоняется всегда;
 * - безусловный обход — только при `Permission.WORKFLOW_MANAGE`;
 * - для остальных проверяется видимость хоста с пустыми правами (без read-only надзора).
 */
export async function canOwnerRunOnProjectHost(
  data: Pick<RuleJobData, 'recordKind' | 'recordId'>,
  ownerId: string | null,
  payload: Record<string, unknown>,
  deps: RuleOwnerHostDeps,
  eventKind?: WorkflowRule['event']['kind'],
): Promise<boolean> {
  if (!ownerId) return true;
  if (!deps.roles || !deps.profiles) return false;
  const active = await deps.profiles.filterActiveUserIds([ownerId]);
  if (!active.includes(ownerId)) return false;
  const permissions = await deps.roles.effectivePermissions(ownerId);
  if (permissions.includes(Permission.WORKFLOW_MANAGE)) return true;

  const actor = { id: ownerId, permissions: [] as string[] };
  if (data.recordKind === 'project' || data.recordKind === 'node') {
    if (!deps.projects) return false;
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
    const refs = await deps.projects.refsFor(actor, [projectId]);
    return refs.some((ref) => ref.id === projectId);
  }
  if (data.recordKind === 'task') {
    return deps.tasks ? deps.tasks.visibleFor(data.recordId, actor) : false;
  }
  if (data.recordKind === 'letter') {
    return deps.letters ? deps.letters.visibleFor(data.recordId, actor) : false;
  }
  if (data.recordKind === 'registry_row') {
    return canOwnerAccessRegistryHost(data.recordId, ownerId, payload, deps, eventKind);
  }
  return false;
}

/**
 * Скрывает `ownerId` при автоотключении правила, если владелец деактивирован или не
 * имеет доступа к хост-записи любого вида (защита от утечки факта активности).
 */
export async function safeDisabledOwnerId(
  data: Pick<RuleJobData, 'recordKind' | 'recordId'>,
  ownerId: string | null,
  payload: Record<string, unknown>,
  deps: RuleOwnerHostDeps,
  eventKind?: WorkflowRule['event']['kind'],
): Promise<string | null> {
  if (!ownerId) return null;
  if (!deps.roles || !deps.profiles) return null;
  const active = await deps.profiles.filterActiveUserIds([ownerId]);
  if (!active.includes(ownerId)) return null;
  const permissions = await deps.roles.effectivePermissions(ownerId);
  if (permissions.includes(Permission.WORKFLOW_MANAGE)) return ownerId;
  if (
    (data.recordKind === 'project' || data.recordKind === 'node') &&
    permissions.includes(Permission.PROJECT_VIEW_SECRET)
  ) {
    return ownerId;
  }
  return (await canOwnerRunOnProjectHost(data, ownerId, payload, deps, eventKind)) ? ownerId : null;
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

export {
  createRulesWorker,
  lockRuleHost,
  recordRuleFailure,
  recordRuleRun,
} from './workflow-rules.worker-io.helpers.js';
