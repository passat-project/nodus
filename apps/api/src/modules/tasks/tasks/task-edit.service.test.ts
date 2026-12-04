import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { TaskEditService } from './task-edit.service.js';

/** Перенос стадии (#402): та же стадия — перестановка без движка;
 *  другая стадия — переход с проверкой; отказ движка пробрасывается. */
const TX = { tx: true };
const USER = { id: 'alice', permissions: [] } as unknown as AuthUser;
const ROW = {
  id: 't1',
  creatorId: 'alice',
  assigneeId: 'alice',
  projectId: null,
  participants: [],
};

function setup() {
  const engine = {
    execute: vi.fn(async () => ({
      stage: { id: 's2', systemState: 'active', outcome: null },
      recordId: 'r',
    })),
  };
  const repo = {
    stageIdOf: vi.fn(async () => 's1'),
    stageKeyAt: vi.fn(async () => 'k1'),
    setStageOrder: vi.fn(async () => void 0),
    lock: vi.fn(async () => void 0),
    findWithParticipants: vi.fn(async () => ROW),
  };
  const catalog = {
    findLiveStage: vi.fn(async () => ({
      id: 's1',
      systemState: 'backlog',
      outcome: null,
    })),
  };
  const formulasMock = { recalcOwnAfterValuesChange: vi.fn(async () => void 0) };
  const writerMock = {
    apply: vi.fn(
      async (
        _tx: unknown,
        _u: unknown,
        _row: unknown,
        patch: { customFields?: Record<string, unknown> },
      ) => ({
        customFieldChanges: Object.keys(patch.customFields ?? {}).map((fieldId) => ({
          fieldId,
          from: null,
          to: 'v',
        })),
      }),
    ),
  };
  const press = {
    ensureForStage: vi.fn(async () => ({
      transitionId: null,
      roundStarted: false,
      emptySources: false,
    })),
    syncRemoved: vi.fn(),
    syncAdded: vi.fn(),
  };
  const service = new TaskEditService(
    { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn(TX)) } as never,
    repo as never,
    {
      visibleRow: vi.fn(async () => ROW),
    } as never,
    {
      listItem: vi.fn(async () => ({ id: 't1' })),
      assertActiveUsers: vi.fn(),
      assertCanEditParent: vi.fn(),
    } as never,
    writerMock as never,
    formulasMock as never,
    { supplement: vi.fn(async (roles: Set<string>) => roles) } as never,
    {} as never,
    engine as never,
    catalog as never,
    press as never,
    { assertChange: vi.fn(async () => void 0) } as never,
  );
  return { service, repo, engine, catalog, formulasMock, press, roster: press };
}

describe('TaskEditService.update: перенос стадии (#402)', () => {
  it('перестановка в той же стадии не вызывает переход и обновляет stageOrder', async () => {
    const { service, repo, engine } = setup();
    await service.update(USER, 't1', { stageId: 's1', index: 0 });
    expect(engine.execute).not.toHaveBeenCalled();
    expect(repo.setStageOrder).toHaveBeenCalledWith(TX, 't1', 'k1');
  });

  it('отказ движка (409) пробрасывается, stageOrder не обновляется', async () => {
    const { service, repo, engine } = setup();
    engine.execute.mockRejectedValueOnce(new Error('blocked'));
    await expect(service.update(USER, 't1', { stageId: 's2', index: 0 })).rejects.toThrow(
      'blocked',
    );
    expect(repo.setStageOrder).not.toHaveBeenCalled();
  });

  it('stageId DnD: переход ушёл не в целевую стадию — NOT_ALLOWED', async () => {
    const { service, engine } = setup();
    engine.execute.mockResolvedValueOnce({
      stage: { id: 's3', systemState: 'closed', outcome: 'success' },
      recordId: 'r',
    } as never);
    await expect(service.update(USER, 't1', { stageId: 's2', index: 0 })).rejects.toMatchObject({
      code: 'WORKFLOW_TRANSITION_NOT_ALLOWED',
    });
  });

  it('пустые источники сбора: закрывающий PATCH идёт обычным переходом (#434, решение 16.11)', async () => {
    const { service, engine, catalog, press } = setup();
    press.ensureForStage.mockResolvedValueOnce({
      transitionId: 'tr-press',
      roundStarted: false,
      emptySources: true,
    } as never);
    catalog.findLiveStage.mockResolvedValueOnce({
      id: 's2',
      systemState: 'closed',
      outcome: 'success',
    } as never);
    engine.execute.mockResolvedValueOnce({
      stage: { id: 's2', systemState: 'closed', outcome: 'success' },
      recordId: 'r',
    } as never);

    await expect(service.update(USER, 't1', { stageId: 's2' })).resolves.toBeDefined();
    expect(engine.execute).toHaveBeenCalled();
  });
});

describe('TaskEditService.update: синхронный пересчёт формул в tx (#632)', () => {
  it('правка атрибута зовёт recalcOwnAfterValuesChange с изменёнными ключами', async () => {
    const kit = setup();
    const fieldId = '33333333-3333-4333-8333-3333333333ff';
    await service0(kit).update(USER, 't1', { customFields: { [fieldId]: 'v' } });
    expect(kit.formulasMock.recalcOwnAfterValuesChange).toHaveBeenCalled();
  });

  it('при смене ответственного syncAdded вызывается строго до syncRemoved (DATA-08)', async () => {
    const kit = setup();
    const order: string[] = [];
    kit.press.syncAdded.mockImplementation(async () => {
      order.push('added');
    });
    kit.press.syncRemoved.mockImplementation(async () => {
      order.push('removed');
    });

    await service0(kit).update(USER, 't1', { assigneeId: 'bob' });

    expect(order).toEqual(['added', 'removed']);
    expect(kit.press.syncAdded).toHaveBeenCalledWith(TX, 'task', 't1', 'bob');
    expect(kit.press.syncRemoved).toHaveBeenCalledWith(TX, 'task', 't1', ['alice'], USER);
  });
});

function service0(kit: ReturnType<typeof setup>) {
  return kit.service;
}
