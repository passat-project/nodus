import {
  REGISTRY_EVENTS,
  type AnnulRegistryRowBody,
  type AuthUser,
  type RegistryRow,
} from '@nodus/contracts';

import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { RegistryAccessService } from './registry-access.service.js';
import { assertRegistryRowActionAllowed, emitRegistryRowEvent } from './registry-event-routing.js';
import {
  assertFreshRegistryActive,
  assertRegistryRowNotAnnulled,
  lockVisibleRegistryRow,
} from './registry-rows-guards.js';
import type { RegistryRowsHydrator } from './registry-rows-hydrator.js';
import type { RegistryRowsQueryService } from './registry-rows-query.service.js';
import type { RegistryRowsRepository } from './registry-rows.repository.js';

/** Зависимости операции аннулирования строки реестра (#557). */
export interface AnnulRegistryRowDeps {
  query: RegistryRowsQueryService;
  rows: RegistryRowsRepository;
  access: RegistryAccessService;
  hydrator: RegistryRowsHydrator;
  txRunner: TransactionRunner;
  eventBus: EventBus;
  cfRegistry: CustomFieldRegistry;
}

/**
 * Аннулирует строку реестра с обязательной причиной (#557):
 * проверяет право `canAnnul`, актуальность реестра (`FOR SHARE`), видимость и блокировку
 * строки (`FOR UPDATE`), фиксирует `annulledAt`/`annulledBy`/`annulReason` и эмитит событие.
 */
export async function executeAnnulRegistryRow(
  deps: AnnulRegistryRowDeps,
  user: AuthUser,
  registryId: string,
  rowId: string,
  body: AnnulRegistryRowBody,
): Promise<RegistryRow> {
  const { registry, viewer } = await deps.query.requireRegistryAccess(user, registryId, 'view');
  assertRegistryRowActionAllowed(registry, Boolean(viewer.canAnnul), 'No annul access to registry');
  const defs = await deps.cfRegistry.definitions({
    target: { kind: 'registry_kind', id: registry.id },
  });

  return deps.txRunner.run(async (tx) => {
    await assertFreshRegistryActive(tx, registry);
    const current = await lockVisibleRegistryRow(deps.rows, deps.access, tx, registry, rowId, user);
    assertRegistryRowNotAnnulled(current, 'Registry row is already annulled');
    const updated = await deps.rows.annul(
      rowId,
      { annulledAt: new Date(), annulledBy: user.id, annulReason: body.reason },
      tx,
    );
    await emitRegistryRowEvent(
      deps.eventBus,
      tx,
      REGISTRY_EVENTS.ROW_ANNULLED,
      registry,
      updated,
      user.id,
      { reason: body.reason },
    );
    const [dto] = await deps.hydrator.hydrateMany(user, registry, [updated], defs, tx);
    return dto!;
  });
}
