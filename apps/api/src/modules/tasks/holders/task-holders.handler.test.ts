import {
  DIRECTORY_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
  WORKFLOW_EVENTS,
  type DomainEvent,
  type WorkflowPublishedPayload,
} from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  TaskHoldersDirectoryHandler,
  TaskHoldersHandler,
  TaskHoldersProjectHandler,
  TaskHoldersPublishedHandler,
} from './task-holders.handler.js';
import * as taskDecidersModule from '../access/task-deciders.service.js';

const TASK_1 = '11111111-1111-4111-8111-111111111111';
const TASK_2 = '22222222-2222-4222-8222-222222222222';
const WF_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const DEPT_ID = '55555555-5555-4555-8555-555555555555';
const PROJ_ID = '66666666-6666-4666-8666-666666666666';

/** Заготовка доменного события для тестов обработчиков проекции #438. */
function ev<T>(type: string, payload: T): DomainEvent<T> {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type,
    payload,
    actorId: USER_ID,
    aggregateType: 'task',
    aggregateId: TASK_1,
    createdAt: new Date().toISOString(),
  } as DomainEvent<T>;
}

/** Общие моки транзакции, репозитория и сервиса пересчёта держателей. */
function makeDeps(withRetryable = true) {
  const tx = {};
  const run = vi.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx));
  const runRetryable = vi.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx));
  const txRunner = withRetryable ? { run, runRetryable } : { run };
  const holders = { recompute: vi.fn().mockResolvedValue({ added: [], removed: [] }) };
  const repo = {
    liveByWorkflowPage: vi.fn().mockResolvedValue([]),
    taskIdsByUser: vi.fn().mockResolvedValue([]),
    liveByActorsPage: vi.fn().mockResolvedValue([]),
    liveByWorkflowsPage: vi.fn().mockResolvedValue([]),
    liveByProjectPage: vi.fn().mockResolvedValue([]),
  };
  const rules = {
    deciderTransitions: vi.fn().mockResolvedValue([]),
  };
  return { tx, txRunner, run, runRetryable, holders, repo, rules };
}

describe('TaskHoldersHandler (#438, W3-26)', () => {
  it('подписан на STATUS_CHANGED, использует runRetryable (с фолбэком на run) и игнорирует битый payload', async () => {
    expect(TaskHoldersHandler.eventTypes).toContain(TASK_EVENTS.STATUS_CHANGED);

    const { txRunner, runRetryable, run, holders } = makeDeps(true);
    const handler = new TaskHoldersHandler(txRunner as never, holders as never);

    await handler.handle(ev(TASK_EVENTS.CREATED, { taskId: TASK_1 }));
    await handler.handle(ev(TASK_EVENTS.STATUS_CHANGED, { taskId: TASK_2 }));
    expect(holders.recompute).toHaveBeenCalledWith(expect.anything(), TASK_1);
    expect(holders.recompute).toHaveBeenCalledWith(expect.anything(), TASK_2);
    expect(runRetryable).toHaveBeenCalledTimes(2);
    expect(run).not.toHaveBeenCalled();

    await handler.handle(ev(TASK_EVENTS.UPDATED, { taskId: 'bad' }));
    expect(holders.recompute).toHaveBeenCalledTimes(2);

    // Фолбэк на run для моков без runRetryable.
    const legacy = makeDeps(false);
    const legacyHandler = new TaskHoldersHandler(legacy.txRunner as never, legacy.holders as never);
    await legacyHandler.handle(ev(TASK_EVENTS.STATUS_CHANGED, { taskId: TASK_1 }));
    expect(legacy.run).toHaveBeenCalledTimes(1);
    expect(legacy.holders.recompute).toHaveBeenCalledWith(expect.anything(), TASK_1);
  });
});

describe('TaskHoldersPublishedHandler (#438, W3-26)', () => {
  it('пересчитывает живые задачи опубликованного маршрута пачками по 25 через runRetryable', async () => {
    const { txRunner, runRetryable, holders, repo } = makeDeps(true);
    repo.liveByWorkflowPage.mockResolvedValueOnce([{ id: TASK_1 }, { id: TASK_2 }]);
    const handler = new TaskHoldersPublishedHandler(
      txRunner as never,
      repo as never,
      holders as never,
    );

    await handler.handle(
      ev<WorkflowPublishedPayload>(WORKFLOW_EVENTS.PUBLISHED, {
        workflowId: WF_ID,
        typeIds: [],
        version: 2,
        category: 'task',
        moves: [],
        restates: [],
      }),
    );
    expect(repo.liveByWorkflowPage).toHaveBeenCalledWith(WF_ID, null, 25);
    expect(runRetryable).toHaveBeenCalledTimes(1);
    expect(holders.recompute).toHaveBeenCalledTimes(2);

    // Маршрут писем игнорируется.
    await handler.handle(
      ev<WorkflowPublishedPayload>(WORKFLOW_EVENTS.PUBLISHED, {
        workflowId: WF_ID,
        typeIds: [],
        version: 3,
        category: 'letter',
        moves: [],
        restates: [],
      }),
    );
    expect(holders.recompute).toHaveBeenCalledTimes(2);
  });
});

describe('TaskHoldersDirectoryHandler (#438)', () => {
  it('реагирует на деактивацию, перевод сотрудника, смену руководителя отдела и удаление отдела', async () => {
    const { txRunner, holders, repo, rules } = makeDeps();
    const handler = new TaskHoldersDirectoryHandler(
      txRunner as never,
      repo as never,
      holders as never,
      rules as never,
    );

    repo.taskIdsByUser.mockResolvedValueOnce([TASK_1]);
    await handler.handle(ev(DIRECTORY_EVENTS.USER_DEACTIVATED, { userId: USER_ID }));
    expect(holders.recompute).toHaveBeenCalledWith(expect.anything(), TASK_1);

    repo.liveByActorsPage.mockResolvedValueOnce([{ id: TASK_2 }]);
    await handler.handle(
      ev(DIRECTORY_EVENTS.USER_UPDATED, { userId: USER_ID, changedFields: ['departmentId'] }),
    );
    expect(holders.recompute).toHaveBeenCalledWith(expect.anything(), TASK_2);

    // Правка несвязанного поля (например, телефона) пересчёт не запускает.
    await handler.handle(
      ev(DIRECTORY_EVENTS.USER_UPDATED, { userId: USER_ID, changedFields: ['phone'] }),
    );
    expect(holders.recompute).toHaveBeenCalledTimes(2);

    rules.deciderTransitions.mockResolvedValueOnce([{ workflowId: WF_ID }]);
    repo.liveByWorkflowsPage.mockResolvedValueOnce([{ id: TASK_1 }]);
    await handler.handle(
      ev(DIRECTORY_EVENTS.DEPARTMENT_UPDATED, {
        departmentId: DEPT_ID,
        changedFields: ['headId'],
      }),
    );
    expect(holders.recompute).toHaveBeenCalledTimes(3);

    // Незначимое поле отдела игнорируется.
    await handler.handle(
      ev(DIRECTORY_EVENTS.DEPARTMENT_UPDATED, {
        departmentId: DEPT_ID,
        changedFields: ['name'],
      }),
    );
    expect(holders.recompute).toHaveBeenCalledTimes(3);

    // Удаление отдела с userIds → пересчёт по затронутым сотрудникам.
    repo.liveByActorsPage.mockResolvedValueOnce([{ id: TASK_2 }]);
    await handler.handle(
      ev(DIRECTORY_EVENTS.DEPARTMENT_DELETED, { departmentId: DEPT_ID, userIds: [USER_ID] }),
    );
    expect(holders.recompute).toHaveBeenCalledTimes(4);

    // Удаление отдела без userIds → фолбэк на decider-маршруты.
    rules.deciderTransitions.mockResolvedValueOnce([{ workflowId: WF_ID }]);
    repo.liveByWorkflowsPage.mockResolvedValueOnce([{ id: TASK_1 }]);
    await handler.handle(ev(DIRECTORY_EVENTS.DEPARTMENT_DELETED, { departmentId: DEPT_ID }));
    expect(holders.recompute).toHaveBeenCalledTimes(5);
  });

  it('реагирует на USER_ACTIVATED, DEPARTMENT_DELETED с childDepartmentIds (вместе с userIds) и сбрасывает кэш решающих (W3-26)', async () => {
    expect(TaskHoldersDirectoryHandler.eventTypes).toContain(DIRECTORY_EVENTS.USER_ACTIVATED);
    const cacheSpy = vi.spyOn(taskDecidersModule, 'invalidateAllTaskDecidersCaches');
    const CHILD_DEPT = '77777777-7777-4777-8777-777777777777';
    const { txRunner, holders, repo, rules } = makeDeps(true);
    const handler = new TaskHoldersDirectoryHandler(
      txRunner as never,
      repo as never,
      holders as never,
      rules as never,
    );

    // Активация сотрудника пересчитывает его задачи и маршруты с решающими + сбрасывает кэш.
    repo.liveByActorsPage.mockResolvedValueOnce([{ id: TASK_1 }]);
    rules.deciderTransitions.mockResolvedValueOnce([{ workflowId: WF_ID }]);
    repo.liveByWorkflowsPage.mockResolvedValueOnce([{ id: TASK_2 }]);
    await handler.handle(ev(DIRECTORY_EVENTS.USER_ACTIVATED, { userId: USER_ID }));
    expect(cacheSpy).toHaveBeenCalledTimes(1);
    expect(holders.recompute).toHaveBeenCalledWith(expect.anything(), TASK_1);
    expect(holders.recompute).toHaveBeenCalledWith(expect.anything(), TASK_2);

    // Удаление отдела с непустыми userIds И childDepartmentIds вызывает ОБА пересчёта.
    repo.liveByActorsPage.mockResolvedValueOnce([{ id: TASK_1 }]);
    rules.deciderTransitions.mockResolvedValueOnce([{ workflowId: WF_ID }]);
    repo.liveByWorkflowsPage.mockResolvedValueOnce([{ id: TASK_2 }]);
    await handler.handle(
      ev(DIRECTORY_EVENTS.DEPARTMENT_DELETED, {
        departmentId: DEPT_ID,
        userIds: [USER_ID],
        childDepartmentIds: [CHILD_DEPT],
      }),
    );
    expect(cacheSpy).toHaveBeenCalledTimes(2);
    expect(rules.deciderTransitions).toHaveBeenCalledTimes(2);
    expect(holders.recompute).toHaveBeenCalledTimes(4);
    cacheSpy.mockRestore();
  });
});

describe('TaskHoldersProjectHandler (#438)', () => {
  it('пересчитывает задачи проекта при смене состава/ролей проекта и пропускает шумовые поля project.updated', async () => {
    const cacheSpy = vi.spyOn(taskDecidersModule, 'invalidateAllTaskDecidersCaches');
    const { txRunner, holders, repo } = makeDeps();
    repo.liveByProjectPage.mockResolvedValueOnce([{ id: TASK_1 }]);
    const handler = new TaskHoldersProjectHandler(
      txRunner as never,
      repo as never,
      holders as never,
    );

    await handler.handle(ev(PROJECT_EVENTS.PARTICIPANTS_CHANGED, { projectId: PROJ_ID }));
    expect(holders.recompute).toHaveBeenCalledWith(expect.anything(), TASK_1);

    await handler.handle(ev(PROJECT_EVENTS.UPDATED, { projectId: 'invalid' }));
    expect(holders.recompute).toHaveBeenCalledTimes(1);

    // Шумовые поля (name, description, color) не пересчитывают задачи и не сбрасывают кэш решающих.
    cacheSpy.mockClear();
    await handler.handle(
      ev(PROJECT_EVENTS.UPDATED, { projectId: PROJ_ID, fields: ['name', 'description', 'color'] }),
    );
    expect(repo.liveByProjectPage).toHaveBeenCalledTimes(1);
    expect(cacheSpy).not.toHaveBeenCalled();

    // Значимое поле (visibility) запускает пересчёт и сбрасывает кэш.
    repo.liveByProjectPage.mockResolvedValueOnce([{ id: TASK_2 }]);
    await handler.handle(
      ev(PROJECT_EVENTS.UPDATED, { projectId: PROJ_ID, fields: ['name', 'visibility'] }),
    );
    expect(cacheSpy).toHaveBeenCalledTimes(1);
    expect(holders.recompute).toHaveBeenCalledWith(expect.anything(), TASK_2);

    // Отсутствие fields — безопасный фолбэк с пересчётом.
    repo.liveByProjectPage.mockResolvedValueOnce([{ id: TASK_1 }]);
    await handler.handle(ev(PROJECT_EVENTS.UPDATED, { projectId: PROJ_ID }));
    expect(cacheSpy).toHaveBeenCalledTimes(2);
    expect(holders.recompute).toHaveBeenCalledTimes(3);
    cacheSpy.mockRestore();
  });
});
