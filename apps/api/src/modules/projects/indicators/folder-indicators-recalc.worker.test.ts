import { describe, expect, it, vi } from 'vitest';

import { FolderIndicatorsRecalcWorker } from './folder-indicators-recalc.worker.js';

const KIND_ID = '10000000-0000-4000-8000-000000000001';
const PROJ_1 = '20000000-0000-4000-8000-000000000001';
const PROJ_2 = '20000000-0000-4000-8000-000000000002';

describe('FolderIndicatorsRecalcWorker (#865)', () => {
  it('при выключенных воркерах пересчитывает inline чанками по проектам', async () => {
    const prevDisabled = process.env.DISABLE_WORKERS;
    process.env.DISABLE_WORKERS = 'true';
    try {
      const recalcNodes = vi.fn(async () => undefined);
      const listByKindPage = vi.fn().mockResolvedValueOnce([
        { id: 'n1', projectId: PROJ_1 },
        { id: 'n2', projectId: PROJ_2 },
        { id: 'n3', projectId: PROJ_1 },
      ]);

      const worker = new FolderIndicatorsRecalcWorker(
        { listByKindPage } as never,
        { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
        { recalcNodes } as never,
        { setContext: vi.fn(), warn: vi.fn() } as never,
      );

      worker.onModuleInit();
      await worker.enqueueKindRecalc(KIND_ID, 'u1');
      await worker.onModuleDestroy();

      expect(listByKindPage).toHaveBeenCalledWith(KIND_ID, null, 100);
      expect(recalcNodes).toHaveBeenCalledWith(expect.anything(), PROJ_1, ['n1', 'n3'], 'u1');
      expect(recalcNodes).toHaveBeenCalledWith(expect.anything(), PROJ_2, ['n2'], 'u1');
    } finally {
      if (prevDisabled === undefined) delete process.env.DISABLE_WORKERS;
      else process.env.DISABLE_WORKERS = prevDisabled;
    }
  });
});
