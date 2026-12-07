import {
  ErrorCode,
  isFieldFormSlot,
  type AttributeForm,
  type AuthUser,
  type CustomFieldDefinition,
  type CustomFieldValue,
  type RegistryAccess,
  type RegistryRow,
} from '@nodus/contracts';
import { Prisma } from '../../generated/prisma/client.js';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../custom-fields/ports/formula-cells.port.js';
import { materializeRegistryRowBindings } from './events/registry-formula-recalc.handler.js';
import type { RegistriesRepository, RegistryRecord } from './registries.repository.js';
import { parseRegistryForm } from './registries.service.js';
import type { RegistryAccessService } from './registry-access.service.js';
import { emitRegistryRowEvent, registryRowNotFound } from './registry-event-routing.js';
import type { RegistryRowsHydrator } from './registry-rows-hydrator.js';
import type { RegistryRowRecord, RegistryRowsRepository } from './registry-rows.repository.js';

/** Проверяет, что `titleFieldId` и все поля формы принадлежат атрибутам этого реестра (#636). */
export async function assertRegistryBoundFields(
  cfRegistry: CustomFieldRegistry | undefined,
  registryId: string,
  titleFieldId: string | null | undefined,
  form: AttributeForm | undefined,
  tx: TransactionClient,
): Promise<void> {
  if (!cfRegistry) return;
  const slotIds = (form?.fields ?? []).filter(isFieldFormSlot).map((s) => s.fieldId);
  const wanted = [...new Set([...(titleFieldId ? [titleFieldId] : []), ...slotIds])];
  if (wanted.length === 0) return;
  const defs = await cfRegistry.definitions(
    { target: { kind: 'registry_kind', id: registryId } },
    tx,
  );
  const bound = new Set(defs.map((d) => d.id));
  const unbound = wanted.filter((fid) => !bound.has(fid));
  if (unbound.length > 0) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Form or title references attributes not bound to this registry',
      { fieldIds: unbound },
      422,
    );
  }
}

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

/** Проверяет, что целевой реестр существует и не архивирован (404 / 409). */
export async function requireActiveRegistry(
  registries: Pick<RegistriesRepository, 'findById'>,
  registryId: string,
  tx: TransactionClient,
): Promise<RegistryRecord> {
  const registry = await registries.findById(registryId, tx);
  if (!registry) {
    throw new DomainException(ErrorCode.REGISTRY_NOT_FOUND, 'Registry not found', undefined, 404);
  }
  if (registry.archivedAt) {
    throw new DomainException(ErrorCode.REGISTRY_ARCHIVED, 'Registry is archived', undefined, 409);
  }
  return registry;
}

/**
 * Перепроверяет внутри транзакции, что реестр не архивирован (`FOR SHARE` на `registries`
 * до блокировки строки, чтобы исключить TOCTOU-гонку с `POST /registries/:id/archive`).
 */
export async function assertFreshRegistryActive(
  tx: TransactionClient,
  registry: RegistryRecord,
): Promise<void> {
  if (typeof tx.$queryRaw === 'function') {
    const rows = await tx.$queryRaw<{ archived_at: Date | null }[]>(
      Prisma.sql`SELECT archived_at FROM registries WHERE id = ${registry.id}::uuid FOR SHARE`,
    );
    if (rows[0]?.archived_at) {
      throw new DomainException(
        ErrorCode.REGISTRY_ARCHIVED,
        'Registry is archived',
        undefined,
        409,
      );
    }
    return;
  }
  const freshMeta =
    tx.registry && typeof tx.registry.findUnique === 'function'
      ? await tx.registry.findUnique({ where: { id: registry.id }, select: { archivedAt: true } })
      : null;
  if (freshMeta?.archivedAt) {
    throw new DomainException(ErrorCode.REGISTRY_ARCHIVED, 'Registry is archived', undefined, 409);
  }
}

/** Перепроверяет `appendOnly` и архивность реестра внутри транзакции (защита от TOCTOU). */
export async function assertFreshRegistryAllowsDelete(
  tx: TransactionClient,
  registry: RegistryRecord,
): Promise<void> {
  if (typeof tx.$queryRaw === 'function') {
    const rows = await tx.$queryRaw<{ append_only: boolean; archived_at: Date | null }[]>(
      Prisma.sql`SELECT append_only, archived_at FROM registries WHERE id = ${registry.id}::uuid FOR SHARE`,
    );
    if (rows[0]) {
      assertRegistryAllowsDelete({
        ...registry,
        appendOnly: rows[0].append_only,
        archivedAt: rows[0].archived_at,
      });
    }
    return;
  }
  const freshMeta =
    tx.registry && typeof tx.registry.findUnique === 'function'
      ? await tx.registry.findUnique({
          where: { id: registry.id },
          select: { appendOnly: true, archivedAt: true },
        })
      : null;
  if (freshMeta) assertRegistryAllowsDelete({ ...registry, ...freshMeta });
}

/**
 * Сливает пользовательский ввод окна шага (`form: true`) и системные значения `step.writes`:
 * пользовательские поля фильтруются по видимым слотам формы реестра и `lockedFieldIds`.
 */
export function mergeStepAddValues(
  formJson: unknown,
  values: Record<string, CustomFieldValue>,
  userValues?: Record<string, CustomFieldValue>,
  lockedFieldIds?: readonly string[],
): Record<string, CustomFieldValue> {
  const merged: Record<string, CustomFieldValue> = {};
  if (userValues) {
    const allowedUserIds = new Set(
      parseRegistryForm(formJson)
        .fields.filter(isFieldFormSlot)
        .filter((slot) => slot.state !== 'hidden')
        .map((slot) => slot.fieldId),
    );
    const lockedIds = new Set(lockedFieldIds ?? []);
    for (const [fieldId, value] of Object.entries(userValues)) {
      if (value === null || value === undefined) continue;
      if (lockedIds.has(fieldId) || !allowedUserIds.has(fieldId)) continue;
      merged[fieldId] = value;
    }
  }
  for (const [fieldId, value] of Object.entries(values)) {
    if (value !== null && value !== undefined) merged[fieldId] = value;
  }
  return merged;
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

/**
 * Завершает создание/обновление строки реестра (BIZ-08):
 * материализует формулы привязки в JSONB, публикует outbox-событие и гидрирует DTO.
 */
export async function finalizeRegistryRowMutation(
  deps: {
    rows: RegistryRowsRepository;
    formulaCells: FormulaCells;
    eventBus: EventBus;
    hydrator: RegistryRowsHydrator;
  },
  args: {
    tx: TransactionClient;
    user: AuthUser;
    registry: RegistryRecord;
    defs: readonly CustomFieldDefinition[];
    row: RegistryRowRecord;
    fields: Record<string, CustomFieldValue>;
    eventType: Parameters<typeof emitRegistryRowEvent>[2];
    changedFieldIds?: readonly string[];
  },
): Promise<RegistryRow> {
  let current = args.row;
  const materialized = await materializeRegistryRowBindings(
    args.tx,
    deps.rows,
    deps.formulaCells,
    args.registry.id,
    current.id,
    args.fields,
  );
  if (materialized.changedFields.length > 0) {
    current = { ...current, customFields: materialized.customFields as Prisma.JsonValue };
  }
  const extra = args.changedFieldIds
    ? {
        fields: [
          ...new Set([
            ...args.changedFieldIds.map((fid) => `cf.${fid}`),
            ...materialized.changedFields.map((fid) => `cf.${fid}`),
          ]),
        ],
      }
    : undefined;
  await emitRegistryRowEvent(
    deps.eventBus,
    args.tx,
    args.eventType,
    args.registry,
    current,
    args.user.id,
    extra,
  );
  const [dto] = await deps.hydrator.hydrateMany(
    args.user,
    args.registry,
    [current],
    args.defs,
    args.tx,
  );
  return dto!;
}
