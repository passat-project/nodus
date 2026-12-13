import { ErrorCode } from '@nodus/contracts';

import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { FieldBindingTargetReader } from '../../projects/ports/field-binding-targets.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import type { ResourceTypeReader } from '../../calendar/ports/resource-type-reader.port.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';

/** Вид цели привязки из пути API (`PUT/DELETE .../bindings/:kind/:targetId`). */
export type BindingTargetKind =
  'process-type' | 'project-type' | 'node-kind' | 'registry-kind' | 'resource-type';

/** Вид цели в таблице `field_bindings`. */
export type BindingRowKind =
  'process_type' | 'project_type' | 'node_kind' | 'registry_kind' | 'resource_type';

/** Преобразует kebab-case параметр маршрута API в значение колонки `field_bindings.target_kind`. */
export function bindingRowKind(kind: BindingTargetKind): BindingRowKind {
  if (kind === 'process-type') return 'process_type';
  if (kind === 'project-type') return 'project_type';
  if (kind === 'registry-kind') return 'registry_kind';
  if (kind === 'resource-type') return 'resource_type';
  return 'node_kind';
}

/** Проверяет существование и доступность всех целевых мест перед привязкой атрибута. */
export async function assertTargetsBindable(
  catalog: ProcessCatalogReader,
  targets: FieldBindingTargetReader,
  kind: BindingTargetKind,
  targetIds: readonly string[],
  opts: {
    allowArchived?: ReadonlySet<string>;
    registries?: RegistryReader;
    resourceTypes?: ResourceTypeReader;
    tx?: TransactionClient;
  } = {},
): Promise<void> {
  const unique = [...new Set(targetIds)];
  if (unique.length === 0) return;

  if (kind === 'resource-type') {
    if (!opts.resourceTypes) {
      throw new DomainException(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Тип ресурса недоступен для привязки атрибута',
        { targetIds: unique },
      );
    }
    const refs = await opts.resourceTypes.listRefs(unique, opts.tx);
    const known = new Map(refs.map((ref) => [ref.id, ref]));
    const missing = unique.filter((id) => !known.has(id));
    if (missing.length > 0) {
      throw new DomainException(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Нельзя привязать атрибут к несуществующему типу ресурса',
        { targetIds: missing },
      );
    }
    const invalid = unique.filter(
      (id) => known.get(id)?.archivedAt !== null && !opts.allowArchived?.has(id),
    );
    if (invalid.length > 0) {
      throw new DomainException(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Нельзя привязать атрибут к архивному типу ресурса',
        { targetIds: invalid },
      );
    }
    return;
  }

  if (kind === 'registry-kind') {
    const refs = opts.registries ? await opts.registries.listRefs(unique) : [];
    const known = new Set(refs.map((r) => r.id));
    const missing = unique.filter((id) => !known.has(id));
    if (missing.length > 0) {
      throw DomainException.notFound('Registry not found', { targetIds: missing });
    }
    return;
  }

  if (kind === 'process-type') {
    const refs = await catalog.typeRefs(unique);
    const known = new Map(refs.map((ref) => [ref.id, ref]));
    const missing = unique.filter((id) => !known.has(id));
    if (missing.length > 0) {
      throw DomainException.notFound('Process type not found', { typeIds: missing });
    }
    const live = new Set((await catalog.typeRefs(unique, { live: true })).map((ref) => ref.id));
    // Архивная цель, уже стоящая в привязках, остаётся допустимой при
    // сохранении полного набора (иначе окно атрибута нельзя сохранить —
    // #646); новую привязку к архиву по-прежнему запрещаем.
    const invalid = unique.filter((id) => !live.has(id) && !opts.allowArchived?.has(id));
    if (invalid.length > 0) {
      throw new DomainException(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Field cannot be bound to archived process types',
        { typeIds: invalid },
      );
    }
    return;
  }

  const rows = kind === 'project-type' ? await targets.projectTypes() : await targets.nodeKinds();
  const known = new Set(rows.map((row) => row.id));
  const missing = unique.filter((id) => !known.has(id));
  if (missing.length > 0) {
    throw DomainException.notFound(
      kind === 'project-type' ? 'Project type not found' : 'Node kind not found',
      { targetIds: missing },
    );
  }
}

/** Счётчик нельзя привязывать к типам ресурсов (#470): бросает 422 CUSTOM_FIELD_BINDING_INVALID. */
export function assertNoCounterResourceBindings(
  type: string,
  resourceTypeIds: readonly string[] | undefined,
): void {
  if (type === 'counter' && (resourceTypeIds?.length ?? 0) > 0) {
    throw new DomainException(
      ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      'Счётчик нельзя привязать к типу ресурса',
      { reason: 'counter_resource_type', resourceTypeIds },
    );
  }
}
