import { describe, expect, it, vi } from 'vitest';

import { ProcessCatalogReaderProvider } from './process-catalog-reader.provider.js';

describe('ProcessCatalogReaderProvider.liveStageFlags кэш и singleflight (#1431)', () => {
  it('кэширует флаги стадий на 30с, дедуплицирует параллельные вызовы и сбрасывает через invalidateStageFlagsCache', async () => {
    const types = {
      list: vi.fn(async () => [{ id: 't1' }]),
      workflowMap: vi.fn(async () => new Map([['t1', 'wf1']])),
    };
    const workflows = {
      findStagesOfWorkflows: vi.fn(async () => [
        {
          id: 's1',
          workflowId: 'wf1',
          code: 'new',
          sortOrder: 1,
          systemState: 'backlog',
          outcome: null,
          resultIssued: false,
        },
      ]),
    };
    const provider = new ProcessCatalogReaderProvider(
      types as never,
      workflows as never,
      {} as never,
    );

    const [a, b] = await Promise.all([
      provider.liveStageFlags('letter'),
      provider.liveStageFlags('letter'),
    ]);
    expect(a).toHaveLength(1);
    expect(b).toEqual(a);
    expect(types.list).toHaveBeenCalledTimes(1);
    expect(workflows.findStagesOfWorkflows).toHaveBeenCalledTimes(1);

    // Повторный вызов из кэша.
    expect(await provider.liveStageFlags('letter')).toEqual(a);
    expect(types.list).toHaveBeenCalledTimes(1);

    // Сброс кэша → свежий запрос в БД.
    provider.invalidateStageFlagsCache();
    await provider.liveStageFlags('letter');
    expect(types.list).toHaveBeenCalledTimes(2);

    // Пустой список маршрутов возвращает [].
    types.list.mockResolvedValueOnce([]);
    provider.invalidateStageFlagsCache();
    expect(await provider.liveStageFlags('task')).toEqual([]);
  });
});
