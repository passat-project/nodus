import { describe, expect, it, vi } from 'vitest';
import { defaultCreationForm, ErrorCode, type AuthUser, type ProcessType } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { TaskDeciderRecipients } from '../access/task-decider-recipients.service.js';
import { joinTaskAsObserverTx } from '../ports/task-chat-join.helper.js';
import {
  assertOpenNonIssuedTargetStage,
  resolveTargetTypePolicyPatch,
} from '../types/task-type-change.helper.js';
import {
  filterActiveTaskAudience,
  filterSecretProjectAudience,
} from './task-project-move.guard.js';
import { inheritParentAndValidateCreateTarget } from './tasks-create.helper.js';

const TX = { tx: true } as unknown as TransactionClient;
const ACTOR = { id: 'u1', displayName: 'Тест', permissions: [] } as unknown as AuthUser;

describe('Волна 9B — ядро прав, формул, подзадач и сбора (W3-02..W3-17)', () => {
  it('W3-02: assertOpenNonIssuedTargetStage отклоняет closed и resultIssued стадии', () => {
    const stages = [
      {
        id: 's-open',
        name: 'Открыта',
        systemState: 'active',
        outcome: null,
        sortOrder: 0,
        resultIssued: false,
      },
      {
        id: 's-issued',
        name: 'Выдан',
        systemState: 'review',
        outcome: null,
        sortOrder: 1,
        resultIssued: true,
      },
      {
        id: 's-closed',
        name: 'Закрыта',
        systemState: 'closed',
        outcome: 'success',
        sortOrder: 2,
        resultIssued: false,
      },
    ] as never;

    expect(() =>
      assertOpenNonIssuedTargetStage(
        { id: 's-open', systemState: 'active', resultIssued: false },
        'wf1',
        stages,
      ),
    ).not.toThrow();
    expect(() =>
      assertOpenNonIssuedTargetStage(
        { id: 's-issued', systemState: 'review', resultIssued: true },
        'wf1',
        stages,
      ),
    ).toThrow();
    expect(() =>
      assertOpenNonIssuedTargetStage(
        { id: 's-closed', systemState: 'closed', resultIssued: false },
        'wf1',
        stages,
      ),
    ).toThrow();
  });

  it('W3-02: resolveTargetTypePolicyPatch применяет пресеты, обязательность и замки целевого типа', async () => {
    const nextType = {
      id: 'type-2',
      category: 'task',
      creationForm: {
        ...defaultCreationForm('task'),
        locks: [{ key: 'deadline', editors: 'owners' }],
      },
    } as unknown as ProcessType;
    const task = {
      id: 't1',
      title: 'Задача',
      description: '',
      priority: 'normal',
      deadline: null,
      plannedMinutes: null,
      projectId: null,
      nodeId: null,
      parentId: null,
      assigneeId: 'u1',
      participants: [],
      customFields: {},
    } as never;
    const policy = {
      withPresets: vi.fn(async (_t, body) => ({ ...body, priority: 'high' })),
      assertComplete: vi.fn(),
    } as never;

    const { updateData } = await resolveTargetTypePolicyPatch(nextType, task, 'u1', policy);
    expect(updateData.priority).toBe('high');
    expect(updateData.fieldLocks).toBeDefined();
  });

  it('W3-04: filterSecretProjectAudience и filterActiveTaskAudience работают fail-closed', async () => {
    // Без порта проектов при заданном projectId — пусто (кроме явно разрешённых).
    await expect(filterSecretProjectAudience(undefined, 'p1', ['u1', 'u2'], TX)).resolves.toEqual(
      [],
    );
    // При visibilityOf === null (недоступный/выключенный порт) — fail-closed.
    const nullProjects = {
      visibilityOf: vi.fn(async () => null),
      usersWithRoles: vi.fn(async () => []),
    } as never;
    await expect(
      filterSecretProjectAudience(nullProjects, 'p1', ['u1', 'u2'], TX, ['u1']),
    ).resolves.toEqual(['u1']);
    // Закрытая задача секретного проекта при отсутствии порта проектов — пусто.
    await expect(
      filterActiveTaskAudience(
        undefined,
        {
          projectId: 'p1',
          systemState: 'closed',
          creatorId: 'u1',
          assigneeId: 'u2',
          participants: [],
        },
        ['u1', 'u2'],
        TX,
      ),
    ).resolves.toEqual([]);
  });

  it('W3-06: joinTaskAsObserverTx отклоняет наблюдателя секретного проекта и замок observers', async () => {
    const makeTx = (fieldLocks: unknown = {}) =>
      ({
        $queryRaw: vi.fn(async () => [
          {
            number: 1,
            title: 'T',
            project_id: 'p1',
            type_id: 'type1',
            stage_id: 's1',
            creator_id: 'creator',
            assignee_id: 'assignee',
            confidential: false,
            system_state: 'active',
            deleted_at: null,
            field_locks: fieldLocks,
          },
        ]),
        taskParticipant: {
          findMany: vi.fn(async () => []),
          upsert: vi.fn(async () => undefined),
        },
      }) as unknown as TransactionClient;

    // Только роль observer в секретном проекте — запрещено.
    const secretObserverProjects = {
      lockProject: vi.fn(async () => ({ visibility: 'secret', status: 'active' })),
      visibilityOf: vi.fn(async () => 'secret'),
      rolesIn: vi.fn(async () => ({ p1: ['observer'] })),
    } as never;
    await expect(
      joinTaskAsObserverTx(
        makeTx(),
        undefined,
        't1',
        ACTOR,
        new Set(),
        'p1',
        secretObserverProjects,
      ),
    ).resolves.toBe('forbidden');

    // Стадия с readOnlyFields: ['observers'] — запрещено.
    const openProjects = {
      lockProject: vi.fn(async () => ({ visibility: 'open', status: 'active' })),
      visibilityOf: vi.fn(async () => 'open'),
      rolesIn: vi.fn(async () => ({ p1: ['participant'] })),
    } as never;
    const lockedCatalog = {
      stagesByIds: vi.fn(async () => [{ id: 's1', readOnlyFields: ['observers'] }]),
    } as never;
    await expect(
      joinTaskAsObserverTx(
        makeTx(),
        undefined,
        't1',
        ACTOR,
        new Set(),
        'p1',
        openProjects,
        lockedCatalog,
      ),
    ).resolves.toBe('forbidden');
  });

  it('W3-07: TaskDeciderRecipients проверяет confidential и секретный projectId конъюнктивно (AND)', async () => {
    const recipients = new TaskDeciderRecipients(
      {} as never,
      {
        visibilityOf: vi.fn(async () => 'secret'),
        rolesIn: vi.fn(async () => ({})),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      { participantIds: vi.fn(async () => ['u1']) } as never,
    );
    const task = {
      id: 't1',
      workflowId: 'wf1',
      stageId: 's1',
      systemState: 'active',
      creatorId: 'creator',
      assigneeId: 'u1',
      projectId: 'p-secret',
      confidential: true,
      customFields: {},
    };
    await expect(recipients.visibleReader(TX, task, 'u1')).resolves.toBe(false);
  });

  it('W3-08: inheritParentAndValidateCreateTarget запрещает вынос подзадачи секретного проекта в другой проект', async () => {
    const projects = {
      visibilityOf: vi.fn(async () => 'secret'),
      assertTaskProjectVisible: vi.fn(),
      assertMembersAllowed: vi.fn(),
      assertNodeAllowed: vi.fn(),
    } as never;
    await expect(
      inheritParentAndValidateCreateTarget({
        user: ACTOR,
        type: { id: 't', category: 'task' } as never,
        input: { title: 'Sub', parentId: 'p-task', projectId: 'p-open' } as never,
        initialBody: { title: 'Sub', parentId: 'p-task', projectId: 'p-open' } as never,
        parent: { projectId: 'p-secret', nodeId: null, systemState: 'active', confidential: false },
        preProjectId: 'p-open',
        projects,
        scope: { assertCreate: vi.fn() } as never,
        assertCanEditParent: vi.fn(),
        assertActiveUsers: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });
});
