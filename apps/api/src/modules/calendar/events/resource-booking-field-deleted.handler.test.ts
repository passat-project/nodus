import { describe, expect, it, vi } from 'vitest';
import { CUSTOM_FIELD_EVENTS, type DomainEvent } from '@nodus/contracts';

import { ResourceBookingFieldDeletedHandler } from './resource-booking-field-deleted.handler.js';

/** Фабрика доменного события изменения определения атрибута. */
function makeEvent(payload: Record<string, unknown>): DomainEvent<Record<string, unknown>> {
  return {
    id: 'evt-1',
    type: CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED,
    createdAt: '2026-12-01T10:00:00.000Z',
    actorId: null,
    aggregateType: 'custom_field',
    aggregateId: 'cf-1',
    payload,
  };
}

describe('ResourceBookingFieldDeletedHandler', () => {
  it('вызывает bulkRemoveCustomField при change="deleted" и строковом definitionId', async () => {
    const repo = { bulkRemoveCustomField: vi.fn().mockResolvedValue(3) };
    const handler = new ResourceBookingFieldDeletedHandler(repo as never);

    await handler.handle(makeEvent({ change: 'deleted', definitionId: 'cf-1' }));

    expect(repo.bulkRemoveCustomField).toHaveBeenCalledTimes(1);
    expect(repo.bulkRemoveCustomField).toHaveBeenCalledWith('cf-1');
  });

  it('пропускает события с другим change или без строкового definitionId', async () => {
    const repo = { bulkRemoveCustomField: vi.fn() };
    const handler = new ResourceBookingFieldDeletedHandler(repo as never);

    await handler.handle(makeEvent({ change: 'updated', definitionId: 'cf-1' }));
    await handler.handle(makeEvent({ change: 'deleted', definitionId: null }));

    expect(repo.bulkRemoveCustomField).not.toHaveBeenCalled();
  });
});
