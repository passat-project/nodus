import { describe, expect, it, vi } from 'vitest';

import { TaskDeciderFileAccess } from './task-decider-file-access.js';

describe('TaskDeciderFileAccess (#433)', () => {
  it('файл задачи решающему — просмотр без правки', async () => {
    const repository = { taskIdsByFileId: vi.fn(async () => ['task-1']) };
    const tasks = { isDecider: vi.fn(async () => true) };
    const access = new TaskDeciderFileAccess(repository as never, tasks as never);
    await expect(access.check('file-1', 'u1')).resolves.toEqual({
      canView: true,
      canEdit: false,
    });
  });

  it('не решающий и файл вне задачи — решение не наше (null)', async () => {
    const repository = { taskIdsByFileId: vi.fn(async () => ['task-1']) };
    const tasks = { isDecider: vi.fn(async () => false) };
    const access = new TaskDeciderFileAccess(repository as never, tasks as never);
    await expect(access.check('file-1', 'u1')).resolves.toBeNull();

    repository.taskIdsByFileId.mockResolvedValue([]);
    await expect(access.check('file-1', 'u1')).resolves.toBeNull();
  });

  it('тихий зритель неконфиденциальной задачи (canView=true, #1961) — просмотр без правки', async () => {
    const repository = { taskIdsByFileId: vi.fn(async () => ['task-1']) };
    const tasks = {
      isDecider: vi.fn(async () => false),
      confidentialTaskIds: vi.fn(async () => new Set<string>()),
      canView: vi.fn(async () => true),
    };
    const roles = { effectivePermissions: vi.fn(async () => ['task.view_all']) };
    const access = new TaskDeciderFileAccess(
      repository as never,
      tasks as never,
      undefined,
      roles as never,
    );
    await expect(access.check('file-1', 'u-admin')).resolves.toEqual({
      canView: true,
      canEdit: false,
    });
    expect(tasks.canView).toHaveBeenCalledWith('task-1', {
      id: 'u-admin',
      permissions: ['task.view_all'],
    });
  });

  it('конфиденциальная задача не открывает вложения тихому зрителю (#1961)', async () => {
    const repository = { taskIdsByFileId: vi.fn(async () => ['task-secret']) };
    const tasks = {
      isDecider: vi.fn(async () => false),
      confidentialTaskIds: vi.fn(async () => new Set(['task-secret'])),
      canView: vi.fn(async () => true),
    };
    const access = new TaskDeciderFileAccess(repository as never, tasks as never);
    await expect(access.check('file-1', 'u-admin')).resolves.toBeNull();
    expect(tasks.canView).not.toHaveBeenCalled();
  });

  it('использует батчевый canViewMany до isDecider и не делает N+1 (#1961)', async () => {
    const repository = { taskIdsByFileId: vi.fn(async () => ['t1', 't2', 't3']) };
    const tasks = {
      isDecider: vi.fn(async () => false),
      confidentialTaskIds: vi.fn(async () => new Set(['t2'])),
      canViewMany: vi.fn(async () => new Set(['t3'])),
      canView: vi.fn(async () => true),
    };
    const roles = { effectivePermissions: vi.fn(async () => ['task.view_all']) };
    const access = new TaskDeciderFileAccess(
      repository as never,
      tasks as never,
      undefined,
      roles as never,
    );
    await expect(access.check('file-1', 'u-admin')).resolves.toEqual({
      canView: true,
      canEdit: false,
    });
    expect(tasks.canViewMany).toHaveBeenCalledTimes(1);
    expect(tasks.canViewMany).toHaveBeenCalledWith(['t1', 't3'], {
      id: 'u-admin',
      permissions: ['task.view_all'],
    });
    expect(tasks.canView).not.toHaveBeenCalled();
    expect(tasks.isDecider).not.toHaveBeenCalled();
  });
});
