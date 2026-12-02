import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { TaskStepTarget } from './task-step-target.js';

const TX = { tx: true } as never;
const ACTOR = { actorId: 'actor-1' };

function setup(overrides: Record<string, unknown> = {}) {
  const task = {
    id: 't1',
    number: 7,
    typeId: 'type-1',
    parentId: null,
    nodeId: null,
    projectId: null as string | null,
    title: 'Задача',
    creatorId: 'alice',
    assigneeId: 'bob',
    customFields: {} as Record<string, unknown>,
    participants: [{ userId: 'carol', role: 'coexecutor' }],
    ...overrides,
  };
  const tasks = {
    findWithParticipants: vi.fn(async () => task),
    findLiveRoster: vi.fn(async (id: string) => ({
      id,
      number: id === 't1' ? 7 : 8,
      creatorId: 'alice',
      assigneeId: 'bob',
      participants: [{ userId: 'carol', role: 'coexecutor' }],
    })),
    touch: vi.fn(async () => void 0),
  };
  const writer = { apply: vi.fn(async () => ({ customFieldChanges: [] })) };
  const participantsRepo = { assignRole: vi.fn(async () => void 0) };
  const participants = { assertParticipantLocked: vi.fn(async () => void 0) };
  const relations = { ensure: vi.fn(async () => true) };
  const placements = { sync: vi.fn(async () => void 0) };
  const press = {
    syncAdded: vi.fn(async () => void 0),
    syncRemoved: vi.fn(async () => void 0),
  };
  const eventBus = { emit: vi.fn(async () => void 0) };
  const projects = {
    assertMembersAllowed: vi.fn(async () => void 0),
    usersWithRoles: vi.fn(async () => [] as string[]),
  };
  const profiles = {
    filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
  };
  const org = { managersOf: vi.fn(async () => new Map<string, string>()) };
  const target = new TaskStepTarget(
    tasks as never,
    writer as never,
    participantsRepo as never,
    participants as never,
    relations as never,
    placements as never,
    press as never,
    eventBus as never,
    projects as never,
    profiles as never,
    org as never,
  );
  return {
    target,
    task,
    tasks,
    writer,
    participantsRepo,
    participants,
    relations,
    placements,
    press,
    eventBus,
    projects,
    profiles,
    org,
  };
}

describe('TaskStepTarget: поля шага (#634)', () => {
  it('срок, приоритет и атрибуты — в писатель полей, актор без прав', async () => {
    const kit = setup();
    const fieldId = '33333333-3333-4333-8333-3333333333f1';

    await kit.target.writeFields(
      TX,
      't1',
      {
        deadline: '2026-11-20T10:00:00.000Z',
        priority: 'high' as never,
        customFields: { [fieldId]: 'значение' },
      },
      ACTOR,
    );

    expect(kit.writer.apply).toHaveBeenCalledWith(
      TX,
      { id: 'actor-1', permissions: [] },
      expect.objectContaining({ id: 't1' }),
      {
        deadline: '2026-11-20T10:00:00.000Z',
        priority: 'high',
        customFields: { [fieldId]: 'значение' },
      },
      ['deadline', 'priority'],
      // Замки записи и формульные ячейки действуют: послаблений окна нет.
      {},
    );
  });

  it('пустые значения — писатель не зовётся, задача не читается', async () => {
    const kit = setup();

    await kit.target.writeFields(TX, 't1', { customFields: {} }, ACTOR);

    expect(kit.writer.apply).not.toHaveBeenCalled();
    expect(kit.tasks.findWithParticipants).not.toHaveBeenCalled();
  });
});

describe('TaskStepTarget: участники шага (#634)', () => {
  it('новый ответственный — писателем полей, раунд сбора и состав не трогаются', async () => {
    const kit = setup();

    await kit.target.changeParticipants(
      TX,
      't1',
      { assigneeId: 'dave', coexecutorIds: [], observerIds: [] },
      ACTOR,
    );

    expect(kit.writer.apply).toHaveBeenCalledWith(
      TX,
      { id: 'actor-1', permissions: [] },
      expect.objectContaining({ id: 't1' }),
      { assigneeId: 'dave' },
      ['assigneeId'],
      {},
    );
    expect(kit.press.syncAdded).toHaveBeenCalledWith(TX, 'task', 't1', 'dave');
    expect(kit.participantsRepo.assignRole).not.toHaveBeenCalled();
    expect(kit.eventBus.emit).not.toHaveBeenCalled();
  });

  it('уже участвующие и ответственный пропущены, остальные — в роли', async () => {
    const kit = setup();

    await kit.target.changeParticipants(
      TX,
      't1',
      { coexecutorIds: ['bob', 'carol', 'erin'], observerIds: ['frank'] },
      ACTOR,
    );

    // bob — ответственный (пропуск), carol уже соисполнитель.
    expect(kit.participantsRepo.assignRole).toHaveBeenCalledTimes(2);
    expect(kit.participantsRepo.assignRole).toHaveBeenCalledWith(TX, 't1', 'erin', 'coexecutor');
    expect(kit.participantsRepo.assignRole).toHaveBeenCalledWith(TX, 't1', 'frank', 'observer');
    expect(kit.press.syncAdded).toHaveBeenCalledWith(TX, 'task', 't1', 'erin');
    expect(kit.press.syncAdded).toHaveBeenCalledWith(TX, 'task', 't1', 'frank');
    expect(kit.placements.sync).toHaveBeenCalledTimes(1);
    expect(kit.tasks.touch).toHaveBeenCalledWith(TX, 't1');
    expect(kit.eventBus.emit).toHaveBeenCalledWith(
      TX,
      'task.participants_changed',
      expect.objectContaining({
        taskId: 't1',
        added: [
          { userId: 'erin', role: 'coexecutor' },
          { userId: 'frank', role: 'observer' },
        ],
        removed: [],
      }),
      { actorId: 'actor-1', aggregateType: 'task', aggregateId: 't1' },
    );
  });

  it('все уже участвуют — ни записи, ни события', async () => {
    const kit = setup();

    await kit.target.changeParticipants(
      TX,
      't1',
      { coexecutorIds: ['carol'], observerIds: ['bob'] },
      ACTOR,
    );

    expect(kit.participantsRepo.assignRole).not.toHaveBeenCalled();
    expect(kit.eventBus.emit).not.toHaveBeenCalled();
    expect(kit.tasks.touch).not.toHaveBeenCalled();
  });

  it('секретный проект: чужой участник отвергается до записи', async () => {
    const kit = setup({ projectId: 'p1' });
    kit.projects.assertMembersAllowed.mockRejectedValueOnce(new Error('not a member'));

    await expect(
      kit.target.changeParticipants(TX, 't1', { coexecutorIds: ['erin'], observerIds: [] }, ACTOR),
    ).rejects.toThrow('not a member');
    expect(kit.participantsRepo.assignRole).not.toHaveBeenCalled();
  });

  it('уволенный сотрудник — отказ шага до записи (правило обычной правки)', async () => {
    const kit = setup();
    kit.profiles.filterActiveUserIds.mockResolvedValueOnce([]);

    await expect(
      kit.target.changeParticipants(TX, 't1', { coexecutorIds: ['erin'], observerIds: [] }, ACTOR),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(kit.participantsRepo.assignRole).not.toHaveBeenCalled();
  });

  it('смена ответственного и роли при открытом раунде синхронизирует снятие (#434, #965)', async () => {
    const kit = setup();
    await kit.target.changeParticipants(
      TX,
      't1',
      { assigneeId: 'dave', coexecutorIds: [], observerIds: [] },
      ACTOR,
    );
    expect(kit.press.syncRemoved).toHaveBeenCalledWith(TX, 'task', 't1', ['bob'], {
      id: ACTOR.actorId,
      permissions: [],
    });

    const roleKit = setup({ participants: [{ userId: 'carol', role: 'observer' }] });
    await roleKit.target.changeParticipants(
      TX,
      't1',
      { coexecutorIds: ['carol'], observerIds: [] },
      ACTOR,
    );
    expect(roleKit.press.syncRemoved).toHaveBeenCalledWith(TX, 'task', 't1', ['carol'], {
      id: ACTOR.actorId,
      permissions: [],
    });
  });

  it('замок состава: шаг не обходит закреплённых соисполнителей (#496)', async () => {
    const kit = setup();
    kit.participants.assertParticipantLocked.mockRejectedValueOnce(new Error('locked'));

    await expect(
      kit.target.changeParticipants(TX, 't1', { coexecutorIds: ['erin'], observerIds: [] }, ACTOR),
    ).rejects.toThrow('locked');
    expect(kit.participants.assertParticipantLocked).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({ id: 't1' }),
      'coexecutor',
      { id: 'actor-1', permissions: [] },
    );
    expect(kit.participantsRepo.assignRole).not.toHaveBeenCalled();
  });
});

describe('TaskStepTarget: связи шага (#634)', () => {
  it('новая связь — событие обеим сторонам', async () => {
    const kit = setup();

    await kit.target.link(TX, 't1', 't2', 'relates', ACTOR);

    expect(kit.relations.ensure).toHaveBeenCalledWith(TX, {
      fromTaskId: 't1',
      toTaskId: 't2',
      kind: 'relates',
      createdBy: 'actor-1',
    });
    expect(kit.eventBus.emit).toHaveBeenCalledTimes(2);
    expect(kit.eventBus.emit).toHaveBeenCalledWith(
      TX,
      'task.relation_changed',
      expect.objectContaining({ taskId: 't2' }),
      { actorId: 'actor-1', aggregateType: 'task', aggregateId: 't2' },
    );
  });

  it('связь уже была — событий не пишем', async () => {
    const kit = setup();
    kit.relations.ensure.mockResolvedValueOnce(false);

    await kit.target.link(TX, 't1', 't2', 'blocks', ACTOR);

    expect(kit.eventBus.emit).not.toHaveBeenCalled();
  });
});

describe('TaskStepTarget: люди источника (#634)', () => {
  const fieldId = '33333333-3333-4333-8333-3333333333f1';

  it('users — активные, без дублей, порядок источника', async () => {
    const kit = setup();
    kit.profiles.filterActiveUserIds.mockResolvedValueOnce(['dave', 'frank']);

    const ids = await kit.target.resolvePeople(TX, 't1', {
      kind: 'users',
      userIds: ['dave', 'erin', 'frank'],
    });

    expect(ids).toEqual(['dave', 'frank']);
    expect(kit.profiles.filterActiveUserIds).toHaveBeenCalledWith(['dave', 'erin', 'frank'], TX);
  });

  it('record — постановщик, ответственный и участники роли', async () => {
    const kit = setup();

    expect(await kit.target.resolvePeople(TX, 't1', { kind: 'record', role: 'creator' })).toEqual([
      'alice',
    ]);
    expect(await kit.target.resolvePeople(TX, 't1', { kind: 'record', role: 'assignee' })).toEqual([
      'bob',
    ]);
    expect(
      await kit.target.resolvePeople(TX, 't1', { kind: 'record', role: 'coexecutors' }),
    ).toEqual(['carol']);
    expect(await kit.target.resolvePeople(TX, 't1', { kind: 'record', role: 'observers' })).toEqual(
      [],
    );
  });

  it('field — значения поля «Сотрудник(и)», уволенные отброшены', async () => {
    const kit = setup({ customFields: { [fieldId]: ['dave', 'erin'] } });
    kit.profiles.filterActiveUserIds.mockResolvedValueOnce(['dave']);

    const ids = await kit.target.resolvePeople(TX, 't1', {
      kind: 'field',
      field: `cf.${fieldId}` as never,
    });

    expect(ids).toEqual(['dave']);
    expect(kit.profiles.filterActiveUserIds).toHaveBeenCalledWith(['dave', 'erin'], TX);
  });

  it('manager_of — ближайший руководитель постановщика', async () => {
    const kit = setup();
    kit.org.managersOf.mockResolvedValueOnce(new Map([['alice', 'boss']]));

    const ids = await kit.target.resolvePeople(TX, 't1', { kind: 'manager_of', of: 'creator' });

    expect(ids).toEqual(['boss']);
    expect(kit.org.managersOf).toHaveBeenCalledWith(['alice'], TX);
  });
});
