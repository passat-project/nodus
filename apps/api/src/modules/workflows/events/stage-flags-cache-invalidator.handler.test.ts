import { describe, expect, it, vi } from 'vitest';
import { WORKFLOW_EVENTS } from '@nodus/contracts';

import { StageFlagsCacheInvalidatorHandler } from './stage-flags-cache-invalidator.handler.js';

describe('StageFlagsCacheInvalidatorHandler (#1431)', () => {
  it('сбрасывает кэш флагов стадий при событиях каталога процессов', async () => {
    const catalog = { invalidateStageFlagsCache: vi.fn() };
    const handler = new StageFlagsCacheInvalidatorHandler(catalog as never);

    await handler.handle();

    expect(catalog.invalidateStageFlagsCache).toHaveBeenCalledTimes(1);
    expect(StageFlagsCacheInvalidatorHandler.eventTypes).toContain(WORKFLOW_EVENTS.TYPE_UPDATED);
  });
});
