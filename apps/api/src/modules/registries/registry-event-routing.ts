import { ErrorCode, REGISTRY_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import { parseRegistryAccess } from './registry-access.service.js';
import type { RegistryRowsRepository } from './registry-rows.repository.js';

/** Контекстные поля строки реестра для маршрутизации и payload WS-события. */
export interface RegistryRowEventMeta {
  id: string;
  projectId: string | null;
  nodeId: string | null;
  taskId: string | null;
  letterId: string | null;
}

/**
 * Безопасная WS-маршрутизация события строки реестра (CTR-05):
 * открытый реестр без привязки к проекту/папке/задаче/письму уходит широковещательно
 * (gateway сужает payload до `{ registryId }`), иначе — адресно актору.
 */
export function registryRowEventRouting(
  accessRaw: unknown,
  row: Omit<RegistryRowEventMeta, 'id'>,
  actorId: string,
): { realtimeBroadcast?: true; audience?: string[] } {
  const isOpen = parseRegistryAccess(accessRaw).view.mode === 'all';
  if (isOpen && !row.projectId && !row.nodeId && !row.taskId && !row.letterId) {
    return { realtimeBroadcast: true };
  }
  return { audience: [actorId] };
}

/** Единый эмиттер доменных событий `registry.row_*` с безопасной маршрутизацией (I5, CTR-05). */
export async function emitRegistryRowEvent(
  eventBus: EventBus,
  tx: TransactionClient,
  type:
    | typeof REGISTRY_EVENTS.ROW_CREATED
    | typeof REGISTRY_EVENTS.ROW_UPDATED
    | typeof REGISTRY_EVENTS.ROW_DELETED
    | typeof REGISTRY_EVENTS.ROW_ANNULLED,
  registry: { id: string; accessJson: unknown },
  row: RegistryRowEventMeta,
  actorId: string,
  extra?: { fields?: readonly string[]; via?: unknown; reason?: string },
): Promise<void> {
  await eventBus.emit(
    tx,
    type,
    {
      registryId: registry.id,
      rowId: row.id,
      projectId: row.projectId,
      nodeId: row.nodeId,
      taskId: row.taskId,
      letterId: row.letterId,
      ...(extra?.fields ? { fields: extra.fields } : {}),
      ...(extra?.reason !== undefined ? { reason: extra.reason } : {}),
      ...(extra?.via ? { via: extra.via } : {}),
      ...registryRowEventRouting(registry.accessJson, row, actorId),
    },
    { actorId, aggregateType: 'registry_row', aggregateId: row.id },
  );
}

/**
 * Блокирует целевые строки реестра в стабильном порядке `FOR UPDATE` и перечитывает
 * свежий JSONB, чтобы шаг автоматизации не затирал параллельные правки (DATA-03).
 */
export async function lockAndReloadRegistryRows<T extends { id: string }>(
  rowsRepo: RegistryRowsRepository,
  tx: TransactionClient,
  targets: readonly T[],
): Promise<T[]> {
  if (typeof rowsRepo.lockManyForUpdate !== 'function') return [...targets];
  const lockedIds = await rowsRepo.lockManyForUpdate(
    tx,
    targets.map((row) => row.id),
  );
  if (lockedIds.length === 0) return [];
  const freshRows = await rowsRepo.findManyByIds(lockedIds, tx);
  const byId = new Map(freshRows.map((row) => [row.id, row]));
  return lockedIds
    .map((id) => byId.get(id) as T | undefined)
    .filter((row): row is T => Boolean(row));
}

/** Проверяет, что реестр не архивирован и у пользователя есть требуемое право записи (I5). */
export function assertRegistryRowActionAllowed(
  registry: { archivedAt: Date | null },
  allowed: boolean,
  forbiddenMessage: string,
): void {
  if (registry.archivedAt) {
    throw new DomainException(ErrorCode.REGISTRY_ARCHIVED, 'Registry is archived', undefined, 409);
  }
  if (!allowed) {
    throw DomainException.forbidden(forbiddenMessage);
  }
}

/** Единое исключение 404 для отсутствующей или недоступной строки реестра (I5). */
export function registryRowNotFound(): DomainException {
  return new DomainException(
    ErrorCode.REGISTRY_NOT_FOUND,
    'Registry row not found',
    undefined,
    404,
  );
}
