import { describe, expect, it, vi } from 'vitest';
import { PROJECT_EVENTS } from '@nodus/contracts';

import { ProjectHoldersService } from './project-holders.service.js';

describe('ProjectHoldersService (#1416)', () => {
  it('пересчитывает держателей активного проекта и эмитит project.holders_changed при изменении состава', async () => {
    const projects = {
      findById: vi.fn().mockResolvedValue({
        id: 'p1',
        archivedAt: null,
        systemState: 'active',
      }),
    };
    const holders = {
      replaceHolders: vi.fn().mockResolvedValue({ added: ['u1'], removed: ['u2'] }),
    };
    const engine = { awaiting: vi.fn().mockResolvedValue(['u1']) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };

    const service = new ProjectHoldersService(
      projects as never,
      holders as never,
      engine as never,
      eventBus as never,
    );
    const res = await service.recompute({} as never, 'p1');

    expect(res).toEqual({ awaiting: ['u1'], added: ['u1'], removed: ['u2'] });
    expect(engine.awaiting).toHaveBeenCalledWith({}, 'p1', 'project');
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      PROJECT_EVENTS.HOLDERS_CHANGED,
      { projectId: 'p1', audience: ['u1', 'u2'] },
      { aggregateType: 'project', aggregateId: 'p1' },
    );
  });

  it('очищает держателей для архивного и завершённого проекта без вызова engine.awaiting', async () => {
    const projects = {
      findById: vi.fn().mockResolvedValue({
        id: 'p2',
        archivedAt: new Date(),
        systemState: 'active',
      }),
    };
    const holders = {
      replaceHolders: vi.fn().mockResolvedValue({ added: [], removed: ['u1'] }),
    };
    const engine = { awaiting: vi.fn() };
    const service = new ProjectHoldersService(projects as never, holders as never, engine as never);

    const res = await service.recompute({} as never, 'p2');
    expect(res.awaiting).toEqual([]);
    expect(engine.awaiting).not.toHaveBeenCalled();
    expect(holders.replaceHolders).toHaveBeenCalledWith({}, 'p2', []);
  });
});
