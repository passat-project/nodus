import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { ProjectMembersService } from './project-members.service.js';

const ID = '00000000-0000-4000-8000-000000000001';
const MANAGER = '00000000-0000-4000-8000-0000000000a1';
const WORKER = '00000000-0000-4000-8000-0000000000a3';
const OUTSIDER = '00000000-0000-4000-8000-0000000000a4';

/** Вспомогательный конструктор актёра для unit-теста. */
function makeUser(id: string): AuthUser {
  return { id, email: 'u@nodus.by', displayName: 'u', permissions: [] };
}

/** Тесты выборки секции «Только в задачах» (`GET /projects/:id/external-task-members`, #1794). */
describe('ProjectMembersService.externalTaskMembers (#1794)', () => {
  const projects = { findById: vi.fn(), touch: vi.fn(), lockForUpdate: vi.fn() };
  const participants = {
    rowsOfProject: vi.fn(),
    membersPage: vi.fn(),
    hasRow: vi.fn(),
    add: vi.fn(),
    remove: vi.fn(),
    replaceTaskSource: vi.fn(),
    syncManagement: vi.fn(),
    convertSource: vi.fn(),
  };
  const tasks = {
    membersOf: vi.fn(),
    roleHolderIds: vi.fn(),
    projectIdOf: vi.fn(),
    staffingOf: vi.fn(),
    detachObservers: vi.fn(),
    externalActiveTaskHolders: vi.fn(),
  };
  const profiles = { filterActiveUserIds: vi.fn(), findRefs: vi.fn() };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const eventBus = { emit: vi.fn() };
  let service: ProjectMembersService;

  beforeEach(() => {
    vi.clearAllMocks();
    participants.hasRow.mockResolvedValue(true);
    participants.rowsOfProject.mockResolvedValue([]);
    service = new ProjectMembersService(
      txRunner as never,
      eventBus as never,
      projects as never,
      participants as never,
      tasks as never,
      profiles as never,
    );
  });

  it('для открытого проекта возвращает пустой список без запроса к задачам', async () => {
    projects.findById.mockResolvedValueOnce({
      id: ID,
      visibility: 'open',
      status: 'active',
      managerId: MANAGER,
      assistantIds: [],
    });

    const result = await service.externalTaskMembers(makeUser(MANAGER), ID);
    expect(result).toEqual({ items: [] });
    expect(tasks.externalActiveTaskHolders).not.toHaveBeenCalled();
  });

  it('для закрытого проекта возвращает внешних сотрудников с их активными задачами по алфавиту', async () => {
    projects.findById.mockResolvedValueOnce({
      id: ID,
      visibility: 'secret',
      status: 'active',
      managerId: MANAGER,
      assistantIds: [],
    });
    participants.rowsOfProject.mockResolvedValueOnce([
      {
        projectId: ID,
        userId: MANAGER,
        source: 'manager',
        observerKind: null,
        createdAt: new Date(),
      },
    ]);
    tasks.externalActiveTaskHolders.mockResolvedValueOnce([
      { userId: OUTSIDER, tasks: [{ id: 't-1', number: 12, title: 'Собеседование' }] },
      { userId: WORKER, tasks: [{ id: 't-2', number: 15, title: 'Аудит' }] },
    ]);
    profiles.findRefs.mockResolvedValueOnce([
      { id: OUTSIDER, displayName: 'Яковлев Иван', avatarUrl: null },
      { id: WORKER, displayName: 'Борисова Анна', avatarUrl: null },
    ]);

    const actor = makeUser(MANAGER);
    const result = await service.externalTaskMembers(actor, ID);

    expect(tasks.externalActiveTaskHolders).toHaveBeenCalledWith(ID, [MANAGER], actor);
    expect(result.items.map((item) => item.user.displayName)).toEqual([
      'Борисова Анна',
      'Яковлев Иван',
    ]);
    expect(result.items[0]?.tasks).toEqual([{ id: 't-2', number: 15, title: 'Аудит' }]);
  });
});
