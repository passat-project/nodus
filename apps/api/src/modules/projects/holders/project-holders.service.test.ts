import { describe, expect, it, vi } from 'vitest';
import { PROJECT_EVENTS } from '@nodus/contracts';

import { ProjectHoldersService } from './project-holders.service.js';

describe('ProjectHoldersService (#1416)', () => {
  it('пересчитывает держателей активного проекта под FOR UPDATE и эмитит project.holders_changed', async () => {
    const projects = {
      lockForUpdate: vi.fn().mockResolvedValue({
        id: 'p1',
        stageId: 'st-1',
        archivedAt: null,
        systemState: 'active',
      }),
    };
    const holders = {
      replaceHolders: vi.fn().mockResolvedValue({ added: ['u1'], removed: ['u2'], reset: [] }),
    };
    const engine = { awaiting: vi.fn().mockResolvedValue(['u1']) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };

    const service = new ProjectHoldersService(
      projects as never,
      holders as never,
      engine as never,
      undefined,
      eventBus as never,
    );
    const res = await service.recompute({} as never, 'p1');

    expect(projects.lockForUpdate).toHaveBeenCalledWith({}, 'p1');
    expect(res).toEqual({ awaiting: ['u1'], added: ['u1'], removed: ['u2'] });
    expect(engine.awaiting).toHaveBeenCalledWith({}, 'p1', 'project');
    expect(holders.replaceHolders).toHaveBeenCalledWith({}, 'p1', ['u1'], 'st-1');
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      PROJECT_EVENTS.HOLDERS_CHANGED,
      { projectId: 'p1', audience: ['u1', 'u2'] },
      { aggregateType: 'project', aggregateId: 'p1' },
    );
  });

  it('recompute передаёт milestoneKey по готовым вехам и эмитит HOLDERS_CHANGED при reset.length > 0', async () => {
    const projects = {
      lockForUpdate: vi.fn().mockResolvedValue({
        id: 'p1',
        stageId: 'st-1',
        archivedAt: null,
        systemState: 'active',
      }),
      findById: vi.fn().mockResolvedValue({
        id: 'p1',
        stageId: 'st-1',
        schemeJson: {
          areas: [],
          cards: [],
          edges: [
            {
              id: 'e-ready',
              source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
              target: { kind: 'project_transition', transitionId: 'tr-ready' },
              mode: 'auto',
              enabled: true,
            },
          ],
          milestones: [
            { transitionId: 'tr-ready', autoApply: false },
            { transitionId: 'tr-auto', autoApply: true },
          ],
        },
      }),
    };
    const holders = {
      replaceHolders: vi.fn().mockResolvedValue({ added: [], removed: [], reset: ['u1'] }),
    };
    const engine = { awaiting: vi.fn().mockResolvedValue(['u1']) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const milestones = {
      evaluateMilestone: vi.fn().mockResolvedValue({ ready: true }),
    };

    const service = new ProjectHoldersService(
      projects as never,
      holders as never,
      engine as never,
      undefined,
      eventBus as never,
      milestones as never,
    );
    await service.recompute({} as never, 'p1');

    expect(holders.replaceHolders).toHaveBeenCalledWith({}, 'p1', ['u1'], 'st-1:tr-ready');
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      PROJECT_EVENTS.HOLDERS_CHANGED,
      { projectId: 'p1', audience: ['u1'] },
      { aggregateType: 'project', aggregateId: 'p1' },
    );
  });

  it('очищает держателей для архивного и отсутствующего проекта без вызова engine.awaiting', async () => {
    const projects = {
      lockForUpdate: vi
        .fn()
        .mockResolvedValueOnce({ id: 'p2', archivedAt: new Date(), systemState: 'active' })
        .mockResolvedValueOnce(null),
    };
    const holders = {
      replaceHolders: vi.fn().mockResolvedValue({ added: [], removed: ['u1'], reset: [] }),
    };
    const engine = { awaiting: vi.fn() };
    const service = new ProjectHoldersService(projects as never, holders as never, engine as never);

    const resArchived = await service.recompute({} as never, 'p2');
    expect(resArchived.awaiting).toEqual([]);
    expect(engine.awaiting).not.toHaveBeenCalled();

    const resMissing = await service.recompute({} as never, 'p-missing');
    expect(resMissing.awaiting).toEqual([]);
    expect(holders.replaceHolders).toHaveBeenCalledWith({}, 'p-missing', [], '');
  });

  it('onApplicationBootstrap прогревает пустую таблицу проекции без эмита событий', async () => {
    const projects = {
      lockForUpdate: vi.fn().mockResolvedValue({
        id: 'p1',
        stageId: 'st-1',
        archivedAt: null,
        systemState: 'active',
      }),
    };
    const holders = {
      hasAny: vi.fn().mockResolvedValue(false),
      liveAllPage: vi.fn().mockResolvedValueOnce([{ id: 'p1' }, { id: 'p2' }]),
      replaceHolders: vi.fn().mockResolvedValue({ added: ['u1'], removed: [], reset: [] }),
    };
    const engine = { awaiting: vi.fn().mockResolvedValue(['u1']) };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) };
    const eventBus = { emit: vi.fn() };

    const service = new ProjectHoldersService(
      projects as never,
      holders as never,
      engine as never,
      txRunner as never,
      eventBus as never,
    );
    await service.onApplicationBootstrap();

    expect(holders.liveAllPage).toHaveBeenCalledWith(null, 20);
    expect(engine.awaiting).toHaveBeenCalledTimes(2);
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('onApplicationBootstrap пропускает прогрев, если проекция уже заполнена, и не падает при ошибке', async () => {
    const holders = {
      hasAny: vi.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('db')),
    };
    const txRunner = { run: vi.fn() };
    const service = new ProjectHoldersService(
      {} as never,
      holders as never,
      {} as never,
      txRunner as never,
    );

    await service.onApplicationBootstrap();
    expect(txRunner.run).not.toHaveBeenCalled();

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});
