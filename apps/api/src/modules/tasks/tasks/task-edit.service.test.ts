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
  projectId: null as string | null,
  participants: [],
};

function setup(
  overrides: {
    row?: Partial<typeof ROW>;
    projects?: Record<string, unknown>;
  } = {},
) {
  const activeRow = { ...ROW, ...overrides.row };
  const projects = {
    visibilityOf: vi.fn(async () => 'open'),
    projectTaskRights: vi.fn(async () => ({ supervisor: false })),
    assertTaskProjectVisible: vi.fn(async () => void 0),
    assertProjectAttachable: vi.fn(async () => void 0),
    assertMembersAllowed: vi.fn(async () => void 0),
    lockProject: vi.fn(async () => ({ visibility: 'open', status: 'active' })),
    lockNodeStructure: vi.fn(async () => void 0),
    ...overrides.projects,
  };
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
    lockTree: vi.fn(async () => void 0),
    findWithParticipants: vi.fn(async () => activeRow),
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
  const runRetryable = vi.fn(async (fn: (tx: unknown) => unknown) => fn(TX));
  const service = new TaskEditService(
    {
      run: vi.fn(async (fn: (tx: unknown) => unknown) => fn(TX)),
      runRetryable,
    } as never,
    repo as never,
    {
      visibleRow: vi.fn(async () => activeRow),
    } as never,
    {
      listItem: vi.fn(async () => ({ id: 't1' })),
      assertActiveUsers: vi.fn(),
      assertCanEditParent: vi.fn(),
    } as never,
    writerMock as never,
    formulasMock as never,
    { supplement: vi.fn(async (roles: Set<string>) => roles) } as never,
    projects as never,
    engine as never,
    catalog as never,
    press as never,
    { assertChange: vi.fn(async () => void 0) } as never,
  );
  return {
    service,
    repo,
    engine,
    catalog,
    formulasMock,
    press,
    roster: press,
    projects,
    runRetryable,
  };
}

describe('TaskEditService.update: перенос стадии (#402)', () => {
  it('перестановка в той же стадии не вызывает переход и обновляет stageOrder', async () => {
    const { service, repo, engine, runRetryable } = setup();
    await service.update(USER, 't1', { stageId: 's1', index: 0 });
    expect(runRetryable).toHaveBeenCalledTimes(1);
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
    expect(kit.press.syncRemoved).toHaveBeenCalledWith(TX, 'task', 't1', ['alice', 'bob'], USER);
  });
});

describe('TaskEditService.update: смена и отвязка проекта (security TOCTOU и архив)', () => {
  it('лочит исходный и целевой проекты в детерминированном порядке id ASC', async () => {
    const lockedOrder: string[] = [];
    const kit = setup({
      row: { projectId: 'p-b' },
      projects: {
        lockProject: vi.fn(async (_tx: unknown, pid: string) => {
          lockedOrder.push(pid);
          return { visibility: 'open', status: 'active' };
        }),
      },
    });

    await kit.service.update(USER, 't1', { projectId: 'p-a' });
    expect(lockedOrder).toEqual(['p-a', 'p-b']);
  });

  it('TOCTOU: если исходный проект стал секретным к моменту лока в tx — 403 для не-руководителя', async () => {
    const kit = setup({
      row: { projectId: 'p-secret' },
      projects: {
        // До транзакции проект ещё был open, но под локом в tx уже secret.
        visibilityOf: vi.fn(async () => 'open'),
        lockProject: vi.fn(async () => ({ visibility: 'secret', status: 'active' })),
        projectTaskRights: vi.fn(async () => ({ supervisor: false })),
      },
    });

    await expect(kit.service.update(USER, 't1', { projectId: null })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(kit.projects.projectTaskRights).toHaveBeenCalledWith('alice', 'p-secret', TX);
  });

  it('запрещает отвязку/вынос задачи из архивного проекта (422 VALIDATION_FAILED)', async () => {
    const kit = setup({
      row: { projectId: 'p-arch' },
      projects: {
        lockProject: vi.fn(async () => ({ visibility: 'open', status: 'archived' })),
      },
    });

    await expect(kit.service.update(USER, 't1', { projectId: null })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { projectId: 'p-arch' },
    });
  });
});

describe('TaskEditService.update: смена родителя, закрытые задачи и перенос ветки (#1965)', () => {
  it('запрещает менять или откреплять родителя у закрытой задачи (409 TASK_CLOSED_REPARENT)', async () => {
    const kit = setup({
      row: { systemState: 'closed', parentId: 'p-old' } as never,
    });
    await expect(kit.service.update(USER, 't1', { parentId: null })).rejects.toMatchObject({
      code: 'TASK_CLOSED_REPARENT',
    });
  });

  it('запрещает откреплять подзадачу от закрытого старого родителя (409 TASK_PARENT_CLOSED)', async () => {
    const kit = setup({
      row: { systemState: 'active', parentId: 'p-old' } as never,
    });
    // Мокируем возврат закрытого старого родителя из assertCanEditParent.
    const tasksSvc = (
      kit.service as unknown as { tasks: { assertCanEditParent: ReturnType<typeof vi.fn> } }
    ).tasks;
    tasksSvc.assertCanEditParent.mockResolvedValueOnce({
      projectId: null,
      nodeId: null,
      systemState: 'closed',
    });
    await expect(kit.service.update(USER, 't1', { parentId: null })).rejects.toMatchObject({
      code: 'TASK_PARENT_CLOSED',
    });
  });

  it('при привязке к новому родителю наследует его projectId и nodeId (Вариант А)', async () => {
    const kit = setup({
      row: { systemState: 'active', parentId: null, projectId: null, nodeId: null } as never,
    });
    const tasksSvc = (
      kit.service as unknown as { tasks: { assertCanEditParent: ReturnType<typeof vi.fn> } }
    ).tasks;
    tasksSvc.assertCanEditParent.mockResolvedValue({
      projectId: 'p-new',
      nodeId: 'n-new',
      systemState: 'active',
    });
    const writer = (kit.service as unknown as { writer: { apply: ReturnType<typeof vi.fn> } })
      .writer;

    await kit.service.update(USER, 't1', { parentId: 'parent-1' });
    expect(writer.apply).toHaveBeenCalledWith(
      TX,
      USER,
      expect.anything(),
      expect.objectContaining({
        parentId: 'parent-1',
        projectId: 'p-new',
        nodeId: 'n-new',
      }),
      expect.arrayContaining(['parentId', 'projectId', 'nodeId']),
      expect.anything(),
    );
  });

  it('отклоняет попытку передать расходящийся projectId при смене родителя (422 VALIDATION_FAILED)', async () => {
    const kit = setup({
      row: { systemState: 'active', parentId: null, projectId: 'p-old', nodeId: null } as never,
    });
    const tasksSvc = (
      kit.service as unknown as { tasks: { assertCanEditParent: ReturnType<typeof vi.fn> } }
    ).tasks;
    tasksSvc.assertCanEditParent.mockResolvedValue({
      projectId: 'p-new',
      nodeId: 'n-new',
      systemState: 'active',
    });

    await expect(
      kit.service.update(USER, 't1', { parentId: 'parent-1', projectId: 'p-old' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

function service0(kit: ReturnType<typeof setup>) {
  return kit.service;
}
