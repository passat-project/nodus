import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectsRepository } from '../projects.repository.js';
import { resolveProjectPeopleOfRoles } from './project-workflow-roles.js';

const TX = {} as TransactionClient;

describe('resolveProjectPeopleOfRoles (#856)', () => {
  it('собирает и дедуплицирует активных носителей ролей manager, assistant, participant и observer', async () => {
    const projects = {
      findById: vi.fn(async () => ({
        id: 'p1',
        managerId: 'u-mgr',
        assistantIds: ['u-asst-1'],
      })),
    };
    const participants = {
      rowsOfProject: vi.fn(async () => [
        { userId: 'u-mgr', source: 'manager' },
        { userId: 'u-asst-2', source: 'assistant' },
        { userId: 'u-mem', source: 'member' },
        { userId: 'u-task', source: 'task' },
        { userId: 'u-obs', source: 'observer' },
        { userId: 'u-inactive', source: 'observer' },
      ]),
    };
    const profiles = {
      filterActiveUserIds: vi.fn(async (ids: readonly string[]) =>
        ids.filter((id) => id !== 'u-inactive'),
      ),
    };
    const deps = {
      projects: projects as unknown as ProjectsRepository,
      participants: participants as unknown as ProjectParticipantsRepository,
      profiles: profiles as unknown as UserProfileReader,
    };

    const all = await resolveProjectPeopleOfRoles(deps, TX, 'p1', [
      'manager',
      'assistant',
      'participant',
      'observer',
    ]);
    expect(all).toEqual(['u-mgr', 'u-asst-1', 'u-asst-2', 'u-mem', 'u-task', 'u-obs']);

    expect(await resolveProjectPeopleOfRoles(deps, TX, 'p1', [])).toEqual([]);
    projects.findById.mockResolvedValueOnce(null as never);
    expect(await resolveProjectPeopleOfRoles(deps, TX, 'missing', ['manager'])).toEqual([]);
  });
});
