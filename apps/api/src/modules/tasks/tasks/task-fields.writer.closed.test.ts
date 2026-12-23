import { describe, expect, it, vi } from 'vitest';
import { TASK_EVENTS, type ProcessType } from '@nodus/contracts';

import { TaskFieldsWriter, type TaskFieldsRow } from './task-fields.writer.js';

/** Создаёт окружение `TaskFieldsWriter` для проверки закрытого проекта и переноса `nodeId` (#1794). */
function setupClosedProjectWriter() {
  const row: TaskFieldsRow = {
    id: 't-sec',
    number: 42,
    typeId: 'type-1',
    parentId: null,
    assigneeId: 'u-external',
    projectId: 'p-secret',
    nodeId: 'n-old',
  };
  const taskSnapshot = (nodeId: string | null, title = 'Задача') => ({
    ...row,
    title,
    priority: 'normal',
    deadline: null,
    systemState: 'active',
    creatorId: 'u-member',
    assigneeId: 'u-external',
    nodeId,
    participants: [],
  });
  const repo = {
    lockTree: vi.fn(async () => void 0),
    lock: vi.fn(async () => void 0),
    parentIdOf: vi.fn(async () => null),
    isDescendant: vi.fn(async () => false),
    updateFields: vi.fn(async () => void 0),
    findWithParticipants: vi.fn(),
  };
  const eventBus = { emit: vi.fn<(...args: unknown[]) => Promise<void>>(async () => void 0) };
  const projects = {
    assertNodeAllowed: vi.fn(async () => void 0),
    lockNodeStructure: vi.fn(async () => void 0),
    visibilityOf: vi.fn(async () => 'secret' as const),
    usersWithRoles: vi.fn(async () => ['u-member']),
  };
  const writer = new TaskFieldsWriter(
    repo as never,
    { customFieldsOf: vi.fn(async () => ({})) } as never,
    eventBus as never,
    { remove: vi.fn(async () => void 0) } as never,
    { prepareUpdate: vi.fn(async () => ({ next: {}, changes: [] })) } as never,
    { lockedFieldIds: vi.fn(async () => new Set<string>()) } as never,
    {
      typeById: vi.fn(
        async () =>
          ({
            id: 'type-1',
            category: 'task',
            creationForm: { fields: [], chips: [] },
          }) as unknown as ProcessType,
      ),
    } as never,
    projects as never,
  );
  return { row, taskSnapshot, repo, eventBus, writer };
}

/** Unit-тесты `TaskFieldsWriter` для переноса папок задач закрытого проекта (#1794). */
describe('TaskFieldsWriter: закрытый проект и перенос nodeId (#1794)', () => {
  it('при чистом переносе папки исключает внешнего участника из audience события task.updated', async () => {
    const { row, taskSnapshot, repo, eventBus, writer } = setupClosedProjectWriter();
    repo.findWithParticipants
      .mockResolvedValueOnce(taskSnapshot('n-old'))
      .mockResolvedValueOnce(taskSnapshot('n-new'));

    await writer.apply({} as never, { id: 'u-member', permissions: [] }, row, { nodeId: 'n-new' }, [
      'nodeId',
    ]);

    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      TASK_EVENTS.UPDATED,
      expect.objectContaining({
        audience: ['u-member'],
        fields: ['nodeId'],
        nodeId: 'n-new',
        previousNodeId: 'n-old',
      }),
      expect.anything(),
    );
  });

  it('при совмещённой правке сохраняет nodeId/previousNodeId в доменном событии для бэкенд-подписчиков', async () => {
    const { row, taskSnapshot, repo, eventBus, writer } = setupClosedProjectWriter();
    repo.findWithParticipants
      .mockResolvedValueOnce(taskSnapshot('n-old', 'Старое'))
      .mockResolvedValueOnce(taskSnapshot('n-new', 'Новое'));

    await writer.apply(
      {} as never,
      { id: 'u-member', permissions: [] },
      row,
      { title: 'Новое', nodeId: 'n-new' },
      ['title', 'nodeId'],
    );

    const payload = eventBus.emit.mock.calls.find(
      (call: unknown[]) => call[1] === TASK_EVENTS.UPDATED,
    )?.[2] as Record<string, unknown>;
    expect(payload.audience).toEqual(expect.arrayContaining(['u-member', 'u-external']));
    expect(payload.nodeId).toBe('n-new');
    expect(payload.previousNodeId).toBe('n-old');
  });
});
