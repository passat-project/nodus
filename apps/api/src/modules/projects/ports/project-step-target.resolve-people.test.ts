import { describe, expect, it, vi } from 'vitest';
import { customFieldKey } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectValuesWriter } from '../project-values.writer.js';
import type { ProjectsRepository } from '../projects.repository.js';
import { ProjectStepTarget } from './project-step-target.provider.js';

const FIELD_USER = '11111111-1111-4111-8111-111111111101';
const FIELD_USERS = '11111111-1111-4111-8111-111111111102';
const TX = {} as TransactionClient;

describe('ProjectStepTarget.resolvePeople и writeFields (#856)', () => {
  const project = {
    id: 'p1',
    managerId: 'u-mgr',
    customFields: {
      [FIELD_USER]: 'u-cf1',
      [FIELD_USERS]: ['u-cf2', 'u-dead'],
    },
  };
  const rows = [
    { userId: 'u-asst', source: 'assistant' },
    { userId: 'u-obs', source: 'observer' },
    { userId: 'u-mem', source: 'member' },
    { userId: 'u-task', source: 'task' },
  ];

  function setup(activeIds = ['u-mgr', 'u-asst', 'u-obs', 'u-mem', 'u-task', 'u-cf1', 'u-cf2']) {
    const writer = { lockProject: vi.fn(), writeProject: vi.fn() };
    const formulaCells = { lockedFieldIds: vi.fn(async () => new Set<string>()) };
    const projects = {
      findById: vi.fn(async () => project),
      update: vi.fn(async () => ({})),
    };
    const participants = { rowsOfProject: vi.fn(async () => rows) };
    const profiles = {
      filterActiveUserIds: vi.fn(async (ids: readonly string[]) =>
        ids.filter((id) => activeIds.includes(id)),
      ),
    };
    const target = new ProjectStepTarget(
      writer as unknown as ProjectValuesWriter,
      formulaCells as unknown as Pick<FormulaCells, 'lockedFieldIds'>,
      projects as unknown as ProjectsRepository,
      participants as unknown as ProjectParticipantsRepository,
      profiles as unknown as UserProfileReader,
    );
    return { target, writer, projects, participants, profiles };
  }

  it('возвращает активных сотрудников по users, ролям проекта и атрибутам-сотрудникам', async () => {
    const { target } = setup();

    expect(
      await target.resolvePeople(TX, 'p1', {
        kind: 'users',
        userIds: ['u-mgr', 'u-dead', 'u-mgr'],
      }),
    ).toEqual(['u-mgr']);

    expect(await target.resolvePeople(TX, 'p1', { kind: 'project_role', role: 'manager' })).toEqual(
      ['u-mgr'],
    );

    expect(
      await target.resolvePeople(TX, 'p1', {
        kind: 'role',
        roles: ['assistant', 'observer', 'participant'] as never,
      }),
    ).toEqual(['u-asst', 'u-obs', 'u-mem', 'u-task']);

    expect(
      await target.resolvePeople(TX, 'p1', { kind: 'field', field: customFieldKey(FIELD_USER) }),
    ).toEqual(['u-cf1']);

    expect(
      await target.resolvePeople(TX, 'p1', { kind: 'field', field: customFieldKey(FIELD_USERS) }),
    ).toEqual(['u-cf2']);

    expect(
      await target.resolvePeople(TX, 'p1', { kind: 'field', field: 'unknown' as never }),
    ).toEqual([]);
  });

  it('writeFields обновляет системное поле endDate под блокировкой проекта', async () => {
    const { target, writer, projects } = setup();
    await target.writeFields(
      TX,
      'p1',
      { system: { endDate: '2026-12-31T00:00:00.000Z' } },
      { actorId: 'u-mgr' },
    );
    expect(writer.lockProject).toHaveBeenCalledWith(TX, 'p1');
    expect(projects.update).toHaveBeenCalledWith(
      TX,
      'p1',
      expect.objectContaining({ endsAt: expect.any(Date) }),
    );
  });
});
