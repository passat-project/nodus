import type { CustomFieldBindings } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ResourceTypeReader } from '../../calendar/ports/resource-type-reader.port.js';
import type { FieldBindingFormCleaner } from '../../projects/ports/field-binding-form-cleaner.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import type { ProcessTypeFormCleaner } from '../../workflows/ports/process-type-form-cleaner.port.js';
import type { FieldDefinitionRow } from './definition.mapper.js';

/**
 * Синхронно очищает слоты форм мест при снятии привязок атрибута (#646),
 * чтобы required-слот отвязанного поля не блокировал создание записей.
 * Вынесено из `definition-guards.ts` по правилу I5 (≤ 300 строк).
 */
export async function cleanRemovedFormSlots(
  formCleaner: FieldBindingFormCleaner,
  current: FieldDefinitionRow,
  next: CustomFieldBindings,
  actorId: string,
  tx: TransactionClient,
  processTypeCleaner?: ProcessTypeFormCleaner,
  registries?: RegistryReader,
  resourceTypes?: ResourceTypeReader,
): Promise<void> {
  const removed = current.bindings.filter(
    (binding) =>
      (binding.targetKind === 'project_type' && !next.projectTypeIds.includes(binding.targetId)) ||
      (binding.targetKind === 'node_kind' && !next.nodeKindIds.includes(binding.targetId)),
  );
  for (const binding of removed) {
    await formCleaner.removeFieldFromForm(
      { kind: binding.targetKind as 'project_type' | 'node_kind', id: binding.targetId },
      current.id,
      actorId,
      tx,
    );
  }
  const nextRegistryIds = next.registryIds ?? [];
  const removedRegistries = current.bindings
    .filter((b) => b.targetKind === 'registry_kind' && !nextRegistryIds.includes(b.targetId))
    .map((b) => b.targetId);
  if (removedRegistries.length > 0 && registries) {
    await registries.removeFieldFromForms(current.id, removedRegistries, tx);
  }
  const nextResourceTypeIds = next.resourceTypeIds ?? [];
  const removedResourceTypes = current.bindings
    .filter((b) => b.targetKind === 'resource_type' && !nextResourceTypeIds.includes(b.targetId))
    .map((b) => b.targetId);
  if (removedResourceTypes.length > 0 && resourceTypes) {
    await resourceTypes.removeFieldFromForms(current.id, removedResourceTypes, tx);
  }
  const removedProcessTypes = current.bindings.some(
    (b) => b.targetKind === 'process_type' && !next.processTypeIds.includes(b.targetId),
  );
  if (removedProcessTypes && processTypeCleaner) {
    await processTypeCleaner.removeFieldFromCreationForms(
      current.id,
      actorId,
      tx,
      next.processTypeIds,
    );
  }
}
