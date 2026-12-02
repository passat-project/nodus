import { describe, expect, it, vi } from 'vitest';

import { WorkflowPressRoundsProvider } from './workflow-press-rounds.provider.js';

describe('WorkflowPressRoundsProvider (#434)', () => {
  it('открытые кнопки маршрута — через хост категории `task`', async () => {
    const host = { openTransitionIdsForWorkflow: vi.fn(async () => ['t1', 't2']) };
    const hosts = { get: vi.fn(() => host), has: vi.fn(() => true) };
    const provider = new WorkflowPressRoundsProvider(hosts as never);
    await expect(provider.openTransitionIds('wf-1')).resolves.toEqual(new Set(['t1', 't2']));
    expect(hosts.get).toHaveBeenCalledWith('task');
    expect(host.openTransitionIdsForWorkflow).toHaveBeenCalledWith('wf-1', undefined);
  });
});
