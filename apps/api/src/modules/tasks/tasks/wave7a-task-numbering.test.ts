import { describe, expect, it, vi } from 'vitest';

import { createTaskInTx } from './task-create.tx.js';
import { taskNumberTarget } from './task-number-target.js';

const S1 = '00000000-0000-4000-8000-000000000011';
const S2 = '00000000-0000-4000-8000-000000000012';
const U1 = '00000000-0000-4000-8000-000000000031';
const U2 = '00000000-0000-4000-8000-000000000032';
const P1 = '00000000-0000-4000-8000-000000000051';

/** Регрессионный тест Волны 7A для задач (W6-22): маскирование секретных источников нумерации. */
describe('Волна 7A: taskNumberTarget (W6-22)', () => {
  it('скрывает конфиденциального родителя и секретный проект для актора без доступа', async () => {
    const target = await taskNumberTarget(
      {
        projects: {
          numberContext: vi.fn(async () => ({
            projects: [{ id: P1, portfolioId: null, typeId: S1, values: { code: 'SECRET' } }],
            nodes: [],
          })),
          viewScopeFor: vi.fn(async () => ({ visibleProjectIds: [], hiddenProjectIds: [P1] })),
        } as never,
        repo: {
          findWithParticipants: vi.fn(async () => ({
            id: S2,
            confidential: true,
            creatorId: U2,
            assigneeId: U2,
            participants: [],
            customFields: { secret: 'CONF' },
          })),
        } as never,
      },
      {} as never,
      {
        typeId: S1,
        nodeId: null,
        projectId: P1,
        parentId: S2,
        customFields: {},
        actor: { id: U1, permissions: [] },
      },
    );
    expect(target.sources.project).toBeNull();
    expect(target.sources.parentTask).toBeNull();
  });

  it('скрывает не-конфиденциального родителя в скрытом секретном проекте для внешнего участника подзадачи', async () => {
    const target = await taskNumberTarget(
      {
        projects: {
          numberContext: vi.fn(async () => ({
            projects: [{ id: P1, portfolioId: null, typeId: S1, values: { code: 'SECRET' } }],
            nodes: [],
          })),
          viewScopeFor: vi.fn(async () => ({ visibleProjectIds: [], hiddenProjectIds: [P1] })),
        } as never,
        repo: {
          findWithParticipants: vi.fn(async () => ({
            id: S2,
            projectId: P1,
            confidential: false,
            systemState: 'active',
            creatorId: U2,
            assigneeId: U2,
            participants: [],
            customFields: { secret: 'SECRET-PARENT' },
          })),
        } as never,
      },
      {} as never,
      {
        typeId: S1,
        nodeId: null,
        projectId: P1,
        parentId: S2,
        customFields: {},
        actor: { id: U1, permissions: [] },
      },
    );
    expect(target.sources.project).toBeNull();
    expect(target.sources.parentTask).toBeNull();
  });

  it('createTaskInTx пересчитывает completedAt/resultIssuedAt и решающих при fallback lockWorkflowAndStage', async () => {
    const archivedClosedStage = {
      id: S1,
      workflowId: P1,
      name: 'Закрыта',
      code: null,
      color: 'success',
      systemState: 'closed',
      outcome: 'success',
      isInitial: true,
      sortOrder: 1,
      resultIssued: true,
      readOnlyFields: [],
      archivedAt: null,
    };
    const fallbackOpenStage = {
      id: S2,
      workflowId: P1,
      name: 'Новая',
      code: null,
      color: 'neutral',
      systemState: 'backlog',
      outcome: null,
      isInitial: true,
      sortOrder: 0,
      resultIssued: false,
      readOnlyFields: [],
      archivedAt: null,
    };
    const create = vi.fn(async (data: Record<string, unknown>) => ({
      id: 'task-1',
      number: 1,
      title: 'Задача',
      typeId: S1,
      workflowId: P1,
      stageId: data['stageId'],
      systemState: data['systemState'],
      outcome: data['outcome'],
      projectId: null,
      parentId: null,
      nodeId: null,
      deadline: null,
      createdAt: new Date(),
      customFields: {},
      confidential: false,
      completedAt: data['completedAt'],
      resultIssuedAt: data['resultIssuedAt'],
    }));
    const idsForStage = vi.fn(async () => [U2]);
    await createTaskInTx(
      {
        repo: { stageKeyAt: vi.fn(async () => 'a0'), create, updateFields: vi.fn() } as never,
        checklist: { createInitial: vi.fn(async () => undefined) } as never,
        registry: { prepareCreate: vi.fn(async () => ({})) } as never,
        numbers: {
          planOnCreate: vi.fn(async () => ({ ok: true, issue: vi.fn(async () => ({})) })),
        } as never,
        press: { ensureForStage: vi.fn(async () => undefined) } as never,
        projects: {
          numberContext: vi.fn(async () => ({ projects: [], nodes: [] })),
          viewScopeFor: vi.fn(async () => ({ visibleProjectIds: [], hiddenProjectIds: [] })),
        } as never,
        policy: { assertComplete: vi.fn(), assertDatesNotInPast: vi.fn() } as never,
        catalog: { lockWorkflowAndStage: vi.fn(async () => fallbackOpenStage) },
        deciders: { idsForStage },
        events: { emit: vi.fn(async () => undefined) } as never,
      },
      {} as never,
      {
        authorId: U1,
        actor: { id: U1, permissions: [] },
        type: {
          id: S1,
          name: 'Тип',
          category: 'task',
          workflowId: P1,
          creationForm: null,
          startBranches: [],
        } as never,
        body: { title: 'Задача', assigneeId: U1 } as never,
        workflowStages: [archivedClosedStage, fallbackOpenStage],
        assigneeId: U1,
        participants: [],
        fieldLocks: {},
        initial: archivedClosedStage,
        requested: null,
        targetIsInitial: true,
        assertProjectVisible: false,
      },
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        stageId: S2,
        systemState: 'backlog',
        completedAt: null,
        resultIssuedAt: null,
      }),
      expect.anything(),
    );
    expect(idsForStage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ stageId: S2 }),
      { id: S2, systemState: 'backlog' },
    );

    // Fallback на НОВУЮ начальную стадию (отсутствует в до-локовом снимке `workflowStages`)
    // с `resultIssued: true` и `closed/success`: `completedAt` и `resultIssuedAt` заполняются.
    const brandNewStage = {
      ...fallbackOpenStage,
      id: '00000000-0000-4000-8000-000000000099',
      systemState: 'closed',
      outcome: 'success',
      resultIssued: true,
    };
    create.mockClear();
    await createTaskInTx(
      {
        repo: { stageKeyAt: vi.fn(async () => 'a0'), create, updateFields: vi.fn() } as never,
        checklist: { createInitial: vi.fn(async () => undefined) } as never,
        registry: { prepareCreate: vi.fn(async () => ({})) } as never,
        numbers: {
          planOnCreate: vi.fn(async () => ({ ok: true, issue: vi.fn(async () => ({})) })),
        } as never,
        press: { ensureForStage: vi.fn(async () => undefined) } as never,
        projects: {
          numberContext: vi.fn(async () => ({ projects: [], nodes: [] })),
          viewScopeFor: vi.fn(async () => ({ visibleProjectIds: [], hiddenProjectIds: [] })),
        } as never,
        policy: { assertComplete: vi.fn(), assertDatesNotInPast: vi.fn() } as never,
        catalog: { lockWorkflowAndStage: vi.fn(async () => brandNewStage) },
        events: { emit: vi.fn(async () => undefined) } as never,
      },
      {} as never,
      {
        authorId: U1,
        actor: { id: U1, permissions: [] },
        type: {
          id: S1,
          name: 'Тип',
          category: 'task',
          workflowId: P1,
          creationForm: null,
          startBranches: [],
        } as never,
        body: { title: 'Задача 2', assigneeId: U1 } as never,
        workflowStages: [archivedClosedStage, fallbackOpenStage],
        assigneeId: U1,
        participants: [],
        fieldLocks: {},
        initial: fallbackOpenStage,
        requested: null,
        targetIsInitial: true,
        assertProjectVisible: false,
      },
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        stageId: brandNewStage.id,
        systemState: 'closed',
        completedAt: expect.any(Date),
        resultIssuedAt: expect.any(Date),
      }),
      expect.anything(),
    );
  });
});
