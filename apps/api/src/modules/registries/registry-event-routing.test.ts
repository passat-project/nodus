import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_REGISTRY_ACCESS,
  EMPTY_REGISTRY_ACCESS_RULE,
  ErrorCode,
  REGISTRY_EVENTS,
  RESTRICTED_REGISTRY_ACCESS,
} from '@nodus/contracts';

import {
  assertRegistryRowActionAllowed,
  emitRegistryRowEvent,
  lockAndReloadRegistryRows,
  registryRowEventRouting,
  registryRowNotFound,
} from './registry-event-routing.js';

/** Открытая на чтение всем матрица доступа реестра. */
const OPEN_VIEW_ACCESS = {
  ...DEFAULT_REGISTRY_ACCESS,
  view: { ...EMPTY_REGISTRY_ACCESS_RULE, mode: 'all' as const },
};

/**
 * Юнит-тесты безопасной WS-маршрутизации и блокировки строк реестров (CTR-05, DATA-03).
 */

describe('registry-event-routing (CTR-05, DATA-03)', () => {
  it('открытый реестр без контекстных привязок уходит широковещательно, иначе — адресно актору', () => {
    const bare = { projectId: null, nodeId: null, taskId: null, letterId: null };

    expect(registryRowEventRouting(OPEN_VIEW_ACCESS, bare, 'u1')).toEqual({
      realtimeBroadcast: true,
    });
    expect(registryRowEventRouting(OPEN_VIEW_ACCESS, { ...bare, projectId: 'p1' }, 'u1')).toEqual({
      audience: ['u1'],
    });
    expect(registryRowEventRouting(RESTRICTED_REGISTRY_ACCESS, bare, 'u1')).toEqual({
      audience: ['u1'],
    });
  });

  it('emitRegistryRowEvent пробрасывает контекст, поля и маршрутизацию в шину событий', async () => {
    const eventBus = { emit: vi.fn(async () => undefined) };
    await emitRegistryRowEvent(
      eventBus as never,
      {} as never,
      REGISTRY_EVENTS.ROW_UPDATED,
      { id: 'reg-1', accessJson: OPEN_VIEW_ACCESS },
      { id: 'row-1', projectId: null, nodeId: null, taskId: null, letterId: null },
      'u1',
      { fields: ['cf.1'], via: 'rule' },
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      REGISTRY_EVENTS.ROW_UPDATED,
      expect.objectContaining({
        registryId: 'reg-1',
        rowId: 'row-1',
        fields: ['cf.1'],
        via: 'rule',
        realtimeBroadcast: true,
      }),
      { actorId: 'u1', aggregateType: 'registry_row', aggregateId: 'row-1' },
    );
  });

  it('lockAndReloadRegistryRows перечитывает строки в порядке блокировки FOR UPDATE', async () => {
    const repo = {
      lockManyForUpdate: vi.fn(async () => ['r2', 'r1']),
      findManyByIds: vi.fn(async () => [
        { id: 'r1', v: 'fresh1' },
        { id: 'r2', v: 'fresh2' },
      ]),
    };
    const res = await lockAndReloadRegistryRows(repo as never, {} as never, [
      { id: 'r1', v: 'old1' },
      { id: 'r2', v: 'old2' },
    ]);
    expect(res).toEqual([
      { id: 'r2', v: 'fresh2' },
      { id: 'r1', v: 'fresh1' },
    ]);

    repo.lockManyForUpdate.mockResolvedValueOnce([]);
    await expect(
      lockAndReloadRegistryRows(repo as never, {} as never, [{ id: 'r1' }]),
    ).resolves.toEqual([]);
  });

  it('assertRegistryRowActionAllowed и registryRowNotFound бросают ожидаемые доменные ошибки', () => {
    expect(() =>
      assertRegistryRowActionAllowed({ archivedAt: new Date() }, true, 'denied'),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.REGISTRY_ARCHIVED }));
    expect(() => assertRegistryRowActionAllowed({ archivedAt: null }, false, 'denied')).toThrow();
    expect(registryRowNotFound()).toMatchObject({ code: ErrorCode.REGISTRY_NOT_FOUND });
  });
});
