import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { assertSecretAssistantsRemovable } from './project-members.access.js';

/** Unit-тесты защиты от снятия помощников секретного проекта при наличии ролей в задачах (SEC-04). */
describe('assertSecretAssistantsRemovable (SEC-04)', () => {
  it('блокирует снятие помощника секретного проекта, если у него есть роли в задачах', async () => {
    const tasks = {
      roleTasksOf: vi.fn(async () => [{ id: 't1', number: 10, title: 'Секретная' }]),
    };
    const rows = [
      { userId: 'mgr', source: 'manager', observerKind: null },
      { userId: 'ast-1', source: 'assistant', observerKind: null },
    ];

    await expect(
      assertSecretAssistantsRemovable(
        tasks as never,
        'proj-1',
        rows as never,
        { managerId: 'mgr', assistantIds: [] },
        { id: 'mgr', permissions: [] } as never,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_MEMBER_HAS_TASKS, httpStatus: 422 });
  });

  it('разрешает снятие помощника, если он остаётся участником (member) или руководителем', async () => {
    const tasks = { roleTasksOf: vi.fn(async () => [{ id: 't1', number: 10, title: 'X' }]) };
    const rows = [
      { userId: 'mgr', source: 'manager', observerKind: null },
      { userId: 'ast-1', source: 'assistant', observerKind: null },
      { userId: 'ast-1', source: 'member', observerKind: null },
    ];

    await expect(
      assertSecretAssistantsRemovable(
        tasks as never,
        'proj-1',
        rows as never,
        { managerId: 'mgr', assistantIds: [] },
        { id: 'mgr', permissions: [] } as never,
      ),
    ).resolves.toBeUndefined();
    expect(tasks.roleTasksOf).not.toHaveBeenCalled();
  });
});
