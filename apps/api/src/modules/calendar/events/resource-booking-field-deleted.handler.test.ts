import { describe, expect, it, vi } from 'vitest';
import { CUSTOM_FIELD_EVENTS, type DomainEvent } from '@nodus/contracts';

import { ResourceBookingFieldDeletedHandler } from './resource-booking-field-deleted.handler.js';

const FIELD_ID = '00000000-0000-4000-8000-000000000901';

/** Фабрика доменного события изменения определения атрибута. */
function makeEvent(payload: Record<string, unknown>): DomainEvent<Record<string, unknown>> {
  return {
    id: 'evt-1',
    type: CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED,
    createdAt: '2026-12-01T10:00:00.000Z',
    actorId: null,
    aggregateType: 'custom_field',
    aggregateId: FIELD_ID,
    payload,
  };
}

describe('ResourceBookingFieldDeletedHandler', () => {
  it('вызывает bulkRemoveCustomField и страховочную очистку form_json при change="deleted"', async () => {
    const repo = { bulkRemoveCustomField: vi.fn().mockResolvedValue(3) };
    const typesRepo = { removeFieldFromForms: vi.fn().mockResolvedValue(['t1']) };
    const txObj = { tag: 'tx' };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(txObj)) };
    const handler = new ResourceBookingFieldDeletedHandler(
      repo as never,
      typesRepo as never,
      txRunner as never,
    );

    await handler.handle(makeEvent({ change: 'deleted', definitionId: FIELD_ID }));

    expect(repo.bulkRemoveCustomField).toHaveBeenCalledTimes(1);
    expect(repo.bulkRemoveCustomField).toHaveBeenCalledWith(FIELD_ID);
    expect(typesRepo.removeFieldFromForms).toHaveBeenCalledWith(FIELD_ID, null, txObj);
  });

  it('пропускает события с другим change или невалидным definitionId', async () => {
    const repo = { bulkRemoveCustomField: vi.fn() };
    const handler = new ResourceBookingFieldDeletedHandler(repo as never);

    await handler.handle(makeEvent({ change: 'updated', definitionId: FIELD_ID }));
    await handler.handle(makeEvent({ change: 'deleted', definitionId: 'not-a-uuid' }));
    await handler.handle(makeEvent({ change: 'deleted', definitionId: null }));

    expect(repo.bulkRemoveCustomField).not.toHaveBeenCalled();
  });
});
