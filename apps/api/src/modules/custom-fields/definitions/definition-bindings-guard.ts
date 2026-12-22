import type { CreateCustomFieldBody, CustomFieldBindings } from '@nodus/contracts';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ResourceTypeReader } from '../../calendar/ports/resource-type-reader.port.js';
import type { FieldBindingTargetReader } from '../../projects/ports/field-binding-targets.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import { assertTargetsBindable } from './binding-targets.js';
import type { DefinitionsRepository } from './definitions.repository.js';

/**
 * Проверки и запись привязок определения атрибута (`field_bindings`).
 * Вынесено из `definition-guards.ts` ради соблюдения лимита строк I5.
 */

const EMPTY_BINDINGS: CustomFieldBindings = {
  processTypeIds: [],
  projectTypeIds: [],
  nodeKindIds: [],
  registryIds: [],
  resourceTypeIds: [],
  employeeCard: false,
};

/** Привязки тела создания/правки: цели существуют и живые (Р3). */
export async function assertBindingsUsable(
  catalog: ProcessCatalogReader,
  targets: FieldBindingTargetReader,
  bindings: {
    processTypeIds: readonly string[];
    projectTypeIds: readonly string[];
    nodeKindIds: readonly string[];
    registryIds?: readonly string[];
    resourceTypeIds?: readonly string[];
  },
  opts: {
    allowArchivedProcessTypeIds?: ReadonlySet<string>;
    allowArchivedResourceTypeIds?: ReadonlySet<string>;
    registries?: RegistryReader;
    resourceTypes?: ResourceTypeReader;
    tx?: TransactionClient;
  } = {},
): Promise<void> {
  await assertTargetsBindable(catalog, targets, 'process-type', bindings.processTypeIds, {
    ...(opts.allowArchivedProcessTypeIds
      ? { allowArchived: opts.allowArchivedProcessTypeIds }
      : {}),
  });
  await assertTargetsBindable(catalog, targets, 'project-type', bindings.projectTypeIds);
  await assertTargetsBindable(catalog, targets, 'node-kind', bindings.nodeKindIds);
  if (bindings.registryIds && bindings.registryIds.length > 0) {
    await assertTargetsBindable(catalog, targets, 'registry-kind', bindings.registryIds, {
      registries: opts.registries,
    });
  }
  if (bindings.resourceTypeIds && bindings.resourceTypeIds.length > 0) {
    await assertTargetsBindable(catalog, targets, 'resource-type', bindings.resourceTypeIds, {
      ...(opts.allowArchivedResourceTypeIds
        ? { allowArchived: opts.allowArchivedResourceTypeIds }
        : {}),
      resourceTypes: opts.resourceTypes,
      tx: opts.tx,
    });
  }
}

/** Привязки создания (#631): глобальная переменная привязок не имеет — 422. */
export function createBindings(dto: CreateCustomFieldBody): CustomFieldBindings {
  if (!dto.isCompany) return dto.bindings ?? EMPTY_BINDINGS;
  const requested = dto.bindings;
  const bound =
    requested !== undefined &&
    (requested.processTypeIds.length > 0 ||
      requested.projectTypeIds.length > 0 ||
      requested.nodeKindIds.length > 0 ||
      (requested.registryIds?.length ?? 0) > 0 ||
      (requested.resourceTypeIds?.length ?? 0) > 0 ||
      requested.employeeCard);
  if (bound) {
    throw new DomainException(
      ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      'Company variable cannot have bindings',
      { reason: 'company' },
    );
  }
  return EMPTY_BINDINGS;
}

/** Замена всех наборов привязок (тело с `bindings`). */
export async function replaceBindings(
  definitions: DefinitionsRepository,
  id: string,
  bindings: {
    processTypeIds: readonly string[];
    projectTypeIds: readonly string[];
    nodeKindIds: readonly string[];
    registryIds?: readonly string[];
    resourceTypeIds?: readonly string[];
  },
  tx: Parameters<DefinitionsRepository['replaceTargets']>[3],
): Promise<void> {
  await definitions.replaceTargets(id, 'process_type', bindings.processTypeIds, tx);
  await definitions.replaceTargets(id, 'project_type', bindings.projectTypeIds, tx);
  await definitions.replaceTargets(id, 'node_kind', bindings.nodeKindIds, tx);
  await definitions.replaceTargets(id, 'registry_kind', bindings.registryIds ?? [], tx);
  await definitions.replaceTargets(id, 'resource_type', bindings.resourceTypeIds ?? [], tx);
}
