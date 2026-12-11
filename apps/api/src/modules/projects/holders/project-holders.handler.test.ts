import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS, PROJECT_EVENTS, WORKFLOW_EVENTS } from '@nodus/contracts';

import {
  ProjectHoldersDirectoryHandler,
  ProjectHoldersHandler,
  ProjectHoldersPublishedHandler,
} from './project-holders.handler.js';

const PID = '11111111-1111-4111-8111-111111111111';
const WID = '22222222-2222-4222-8222-222222222222';
const UID = '33333333-3333-4333-8333-333333333333';

function makeEvent<T>(type: string, payload: T) {
  return { id: 'evt-1', type, payload, actorId: null, occurredAt: new Date() } as never;
}

describe('ProjectHolders*Handler (#1416)', () => {
  it('ProjectHoldersHandler пересчитывает держателей при валидном projectId и игнорирует мусор', async () => {
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn('tx')) };
    const holders = {
      recompute: vi.fn().mockResolvedValue({ awaiting: [], added: [], removed: [] }),
    };
    const handler = new ProjectHoldersHandler(txRunner as never, holders as never);

    await handler.handle(makeEvent(PROJECT_EVENTS.UPDATED, { projectId: 'not-a-uuid' }));
    expect(txRunner.run).not.toHaveBeenCalled();

    await handler.handle(makeEvent(PROJECT_EVENTS.STAGE_CHANGED, { projectId: PID }));
    expect(holders.recompute).toHaveBeenCalledWith('tx', PID);
  });

  it('ProjectHoldersPublishedHandler пересчитывает только маршруты категории project', async () => {
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn('tx')) };
    const repo = {
      liveByWorkflowPage: vi.fn().mockResolvedValueOnce([{ id: PID }]),
    };
    const holders = {
      recompute: vi.fn().mockResolvedValue({ awaiting: [], added: [], removed: [] }),
    };
    const handler = new ProjectHoldersPublishedHandler(
      txRunner as never,
      repo as never,
      holders as never,
    );

    await handler.handle(
      makeEvent(WORKFLOW_EVENTS.PUBLISHED, {
        workflowId: WID,
        typeIds: [],
        version: 2,
        category: 'task',
        moves: [],
        restates: [],
      }),
    );
    expect(repo.liveByWorkflowPage).not.toHaveBeenCalled();

    await handler.handle(
      makeEvent(WORKFLOW_EVENTS.PUBLISHED, {
        workflowId: WID,
        typeIds: [],
        version: 2,
        category: 'project',
        moves: [],
        restates: [],
      }),
    );
    expect(repo.liveByWorkflowPage).toHaveBeenCalledWith(WID, null, 100);
    expect(holders.recompute).toHaveBeenCalledWith('tx', PID);
  });

  it('ProjectHoldersDirectoryHandler пересчитывает проекты деактивированного пользователя', async () => {
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn('tx')) };
    const repo = {
      projectIdsByUser: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([PID]),
    };
    const holders = {
      recompute: vi.fn().mockResolvedValue({ awaiting: [], added: [], removed: [] }),
    };
    const handler = new ProjectHoldersDirectoryHandler(
      txRunner as never,
      repo as never,
      holders as never,
    );

    await handler.handle(makeEvent(DIRECTORY_EVENTS.USER_DEACTIVATED, { userId: 'bad' }));
    expect(repo.projectIdsByUser).not.toHaveBeenCalled();

    await handler.handle(makeEvent(DIRECTORY_EVENTS.USER_DEACTIVATED, { userId: UID }));
    expect(txRunner.run).not.toHaveBeenCalled();

    await handler.handle(makeEvent(DIRECTORY_EVENTS.USER_DEACTIVATED, { userId: UID }));
    expect(holders.recompute).toHaveBeenCalledWith('tx', PID);
  });
});
