import {
  ErrorCode,
  type AuthUser,
  type CustomFieldDefinition,
  type RegistryAccess,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { RegistryRecord } from './registries.repository.js';
import type { RegistryAccessService } from './registry-access.service.js';
import { registryRowNotFound } from './registry-event-routing.js';
import type { RegistryRowRecord, RegistryRowsRepository } from './registry-rows.repository.js';

/** Запрещает правку счётчиков и формульных колонок привязки в `PATCH` строки реестра. */
export function assertRegistryPatchMutable(
  registryId: string,
  defs: readonly CustomFieldDefinition[],
  patchKeys: readonly string[],
): void {
  const counterIds = new Set(defs.filter((d) => d.type === 'counter').map((d) => d.id));
  for (const key of patchKeys) {
    if (counterIds.has(key)) {
      throw new DomainException(
        ErrorCode.NUMBER_CELL_IMMUTABLE,
        'Counter cell is immutable',
        { fieldId: key },
        422,
      );
    }
  }
  const boundFormulaIds = new Set(
    defs.filter((d) => Boolean(d.bindingFormulas?.[registryId])).map((d) => d.id),
  );
  const lockedBound = patchKeys.filter((k) => boundFormulaIds.has(k));
  if (lockedBound.length > 0) {
    throw new DomainException(
      ErrorCode.FORMULA_CELL_LOCKED,
      'Formula cell cannot be edited manually',
      { fieldIds: lockedBound },
      422,
    );
  }
}

/** Блокирует строку `FOR UPDATE`, читает её и проверяет контекстную видимость (404 без оракула). */
export async function lockVisibleRegistryRow(
  rows: RegistryRowsRepository,
  access: RegistryAccessService,
  tx: TransactionClient,
  registry: RegistryRecord,
  rowId: string,
  user: AuthUser,
): Promise<RegistryRowRecord> {
  if (typeof rows.lockForUpdate === 'function') {
    const locked = await rows.lockForUpdate(tx, registry.id, rowId);
    if (!locked) throw registryRowNotFound();
  }
  const current = await rows.findById(registry.id, rowId, tx);
  if (!current || !(await access.isRowContextVisible(current, user, { fresh: true }))) {
    throw registryRowNotFound();
  }
  return current;
}

/** Отклоняет мутацию аннулированной строки реестра (409 `REGISTRY_ROW_ANNULLED`). */
export function assertRegistryRowNotAnnulled(row: RegistryRowRecord, message: string): void {
  if (row.annulledAt) {
    throw new DomainException(ErrorCode.REGISTRY_ROW_ANNULLED, message, undefined, 409);
  }
}

/** Отклоняет удаление строки в реестре с флагом `appendOnly` (409 `REGISTRY_APPEND_ONLY`). */
export function assertRegistryAllowsDelete(registry: RegistryRecord): void {
  if (registry.archivedAt) {
    throw new DomainException(ErrorCode.REGISTRY_ARCHIVED, 'Registry is archived', undefined, 409);
  }
  if (registry.appendOnly) {
    throw new DomainException(
      ErrorCode.REGISTRY_APPEND_ONLY,
      'Registry is append-only; rows cannot be deleted',
      undefined,
      409,
    );
  }
}

/** Маскирует списки субъектов доступа реестра для обычного зрителя без `canManage`. */
export function maskRegistryAccessForViewer(
  parsedAccess: RegistryAccess,
  canManage: boolean,
): RegistryAccess {
  if (canManage) return parsedAccess;
  const mask = (s: { mode: 'all' | 'restricted' }) => ({
    mode: s.mode,
    roleIds: [],
    departmentIds: [],
    userIds: [],
  });
  return {
    view: mask(parsedAccess.view),
    create: mask(parsedAccess.create),
    edit: mask(parsedAccess.edit),
    delete: mask(parsedAccess.delete),
    ...(parsedAccess.annul ? { annul: mask(parsedAccess.annul) } : {}),
  };
}
