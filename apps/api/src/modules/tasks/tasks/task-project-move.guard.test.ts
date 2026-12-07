import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  assertCanLeaveProject,
  filterSecretProjectAudience,
  lockAffectedProjects,
} from './task-project-move.guard.js';

const TX = { tx: true } as unknown as TransactionClient;
const USER = { id: 'alice', permissions: [] } as unknown as AuthUser;
const ADMIN = { id: 'admin', permissions: [Permission.PROJECT_MANAGE] } as unknown as AuthUser;

/** Создаёт мок `ProjectReader` для тестов защиты переноса и аудитории секретных проектов. */
function makeProjects(overrides: Partial<ProjectReader> = {}): ProjectReader {
  return {
    visibilityOf: vi.fn(async () => 'open'),
    projectTaskRights: vi.fn(async () => ({ supervisor: false })),
    assertProjectAttachable: vi.fn(async () => void 0),
    lockProject: vi.fn(async () => ({ visibility: 'open' as const, status: 'active' })),
    usersWithRoles: vi.fn(async () => []),
    ...overrides,
  } as unknown as ProjectReader;
}

describe('task-project-move.guard: вынос из проекта, порядок локов и WS-аудитория секретных проектов', () => {
  it('lockAffectedProjects блокирует уникальные проекты строго в порядке id ASC', async () => {
    const order: string[] = [];
    const projects = makeProjects({
      lockProject: vi.fn(async (_tx, pid: string) => {
        order.push(pid);
        return { visibility: 'open' as const, status: 'active' };
      }),
    });

    const map = await lockAffectedProjects(projects, TX, ['p-z', null, 'p-a', 'p-z', undefined]);
    expect(order).toEqual(['p-a', 'p-z']);
    expect([...map.keys()]).toEqual(['p-a', 'p-z']);
  });

  it('assertCanLeaveProject запрещает вынос из архивного проекта (422) и секретного без прав (403)', async () => {
    const projects = makeProjects();
    await expect(
      assertCanLeaveProject(
        projects,
        USER,
        'p-arch',
        { visibility: 'open', status: 'archived' },
        TX,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    await expect(
      assertCanLeaveProject(
        projects,
        USER,
        'p-sec',
        { visibility: 'secret', status: 'active' },
        TX,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // Администратор с PROJECT_MANAGE может вынести задачу из секретного проекта.
    await expect(
      assertCanLeaveProject(
        projects,
        ADMIN,
        'p-sec',
        { visibility: 'secret', status: 'active' },
        TX,
      ),
    ).resolves.toBeUndefined();
  });

  it('filterSecretProjectAudience исключает внешнего наблюдателя из аудитории секретного проекта', async () => {
    const projects = makeProjects({
      visibilityOf: vi.fn(async () => 'secret' as const),
      usersWithRoles: vi.fn(async () => ['creator', 'assignee', 'member-observer']),
    });

    const audience = await filterSecretProjectAudience(
      projects,
      'p-secret',
      ['creator', 'assignee', 'member-observer', 'outsider-observer', 'actor-admin'],
      TX,
      ['actor-admin'],
    );

    expect(audience).toEqual(['creator', 'assignee', 'member-observer', 'actor-admin']);
    expect(audience).not.toContain('outsider-observer');
    expect(projects.visibilityOf).toHaveBeenCalledWith('p-secret', TX);
    expect(projects.usersWithRoles).toHaveBeenCalledWith(
      'p-secret',
      ['manager', 'assistant', 'participant', 'observer'],
      TX,
    );
  });

  it('filterSecretProjectAudience не фильтрует открытые проекты и задачи без проекта', async () => {
    const projects = makeProjects({ visibilityOf: vi.fn(async () => 'open' as const) });
    expect(await filterSecretProjectAudience(projects, 'p-open', ['a', 'b'], TX)).toEqual([
      'a',
      'b',
    ]);
    expect(await filterSecretProjectAudience(projects, null, ['a', 'b'], TX)).toEqual(['a', 'b']);
    expect(projects.usersWithRoles).not.toHaveBeenCalled();
  });
});
