import { afterEach, describe, expect, it, vi } from 'vitest';

const bullMocks = vi.hoisted(() => ({
  createRedisClient: vi.fn(() => ({ status: 'ready', disconnect: vi.fn() })),
  queueAdd: vi.fn(async () => undefined),
  queueOn: vi.fn(),
  workerOn: vi.fn(),
  queueClose: vi.fn(async () => undefined),
  workerClose: vi.fn(async () => undefined),
}));

vi.mock('../../../core/redis/redis-connection.js', () => ({
  createRedisClient: bullMocks.createRedisClient,
}));

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    add = bullMocks.queueAdd;
    on = bullMocks.queueOn;
    close = bullMocks.queueClose;
  },
  Worker: class MockWorker {
    on = bullMocks.workerOn;
    close = bullMocks.workerClose;
  },
}));

import { FolderIndicatorsRecalcWorker } from './folder-indicators-recalc.worker.js';

const KIND_ID = '10000000-0000-4000-8000-000000000001';
const PROJ_1 = '20000000-0000-4000-8000-000000000001';
const PROJ_2 = '20000000-0000-4000-8000-000000000002';

describe('FolderIndicatorsRecalcWorker (#865)', () => {
  const prevDisabled = process.env.DISABLE_WORKERS;
  const prevRedisUrl = process.env.REDIS_URL;

  afterEach(() => {
    vi.clearAllMocks();
    if (prevDisabled === undefined) delete process.env.DISABLE_WORKERS;
    else process.env.DISABLE_WORKERS = prevDisabled;
    if (prevRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = prevRedisUrl;
  });

  it('при выключенных воркерах пересчитывает inline чанками по 20 и передаёт stageData', async () => {
    process.env.DISABLE_WORKERS = 'true';
    const stageData = { stages: new Map() };
    const prefetchStageData = vi.fn(async () => stageData);
    const recalcNodes = vi.fn(async () => undefined);
    // 20 записей на первой странице + 2 на второй проверяют keyset-пагинацию по CHUNK_SIZE = 20.
    const firstPage = Array.from({ length: 20 }, (_, i) => ({
      id: `n-${String(i + 1).padStart(2, '0')}`,
      projectId: i % 2 === 0 ? PROJ_1 : PROJ_2,
    }));
    const secondPage = [{ id: 'n-21', projectId: PROJ_1 }];
    const listByKindPage = vi
      .fn()
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(secondPage);

    const worker = new FolderIndicatorsRecalcWorker(
      { listByKindPage } as never,
      { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
      { prefetchStageData, recalcNodes } as never,
      { setContext: vi.fn(), warn: vi.fn() } as never,
    );

    worker.onModuleInit();
    await worker.enqueueKindRecalc(KIND_ID, 'u1');
    await worker.onModuleDestroy();

    expect(prefetchStageData).toHaveBeenCalledTimes(1);
    expect(listByKindPage).toHaveBeenNthCalledWith(1, KIND_ID, null, 20);
    expect(listByKindPage).toHaveBeenNthCalledWith(2, KIND_ID, 'n-20', 20);
    expect(recalcNodes).toHaveBeenCalledWith(
      expect.anything(),
      PROJ_1,
      firstPage.filter((r) => r.projectId === PROJ_1).map((r) => r.id),
      'u1',
      stageData,
    );
    expect(recalcNodes).toHaveBeenCalledWith(
      expect.anything(),
      PROJ_2,
      firstPage.filter((r) => r.projectId === PROJ_2).map((r) => r.id),
      'u1',
      stageData,
    );
    expect(recalcNodes).toHaveBeenCalledWith(expect.anything(), PROJ_1, ['n-21'], 'u1', stageData);
  });

  it('при включённых воркерах ставит задачи с deduplication и подписывается на error очереди и воркера', async () => {
    delete process.env.DISABLE_WORKERS;
    process.env.REDIS_URL = 'redis://localhost:6379/1';
    const logger = { setContext: vi.fn(), warn: vi.fn() };

    const worker = new FolderIndicatorsRecalcWorker(
      { listByKindPage: vi.fn() } as never,
      { run: vi.fn() } as never,
      { recalcNodes: vi.fn() } as never,
      logger as never,
    );

    worker.onModuleInit();

    // Подписки queue.on('error') и worker.on('error') обязательны, чтобы ошибки Redis не роняли процесс.
    const queueErrorHandler = bullMocks.queueOn.mock.calls.find(([evt]) => evt === 'error')?.[1] as
      ((err: Error) => void) | undefined;
    const workerErrorHandler = bullMocks.workerOn.mock.calls.find(
      ([evt]) => evt === 'error',
    )?.[1] as ((err: Error) => void) | undefined;
    expect(queueErrorHandler).toBeTypeOf('function');
    expect(workerErrorHandler).toBeTypeOf('function');

    queueErrorHandler!(new Error('queue err'));
    workerErrorHandler!(new Error('worker err'));
    expect(logger.warn).toHaveBeenCalledTimes(2);

    await worker.enqueueKindRecalc(KIND_ID, 'u1');
    expect(bullMocks.queueAdd).toHaveBeenCalledWith(
      'recalc-kind',
      { kindId: KIND_ID, actorId: 'u1' },
      {
        deduplication: { id: `kind-${KIND_ID}`, ttl: 2_000, extend: true, replace: true },
        delay: 500,
      },
    );

    await worker.onModuleDestroy();
  });
});
