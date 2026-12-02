import { describe, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

import { TaskWorkflowAdapter } from './task-workflow.adapter.js';
import {
  FROM,
  makeAdapter,
  sampleFacts as facts,
  sampleTask as task,
  TASK,
  TO,
} from './task-workflow-adapter.fixtures.js';

/** Адаптер задач для движка «Процессов» (ADR-0024): роли и флаги прав,
 *  смена стадии через StageMover, перенос/пересчёт публикации пачками. БД мокается. */

describe('TaskWorkflowAdapter (#428, ADR-0024)', () => {
  it('категория — task (ключ реестра адаптеров)', () => {
    expect(TaskWorkflowAdapter.workflowCategory).toBe('task');
    expect(makeAdapter().adapter.category).toBe('task');
  });

  it('субъект: роли актора и флаги прав задачи', async () => {
    const { adapter } = makeAdapter();
    const subject = await adapter.subject({} as never, TASK, {
      id: 'u2',
      permissions: [Permission.TASK_MANAGE_ANY],
    });
    expect(subject.workflowId).toBe(task.workflowId);
    expect(subject.roles.has('assignee')).toBe(true);
    expect(subject.bypassConditions).toBe(true);
    expect(subject.canOverrideGates).toBe(false);
    expect(subject.actsWithoutConditions).toBe(true);
    const gateFacts = Object.fromEntries(
      Object.entries(facts).filter(
        ([key]) => key !== 'resultMessageIds' && key !== 'resultAttachmentIds',
      ),
    );
    expect(subject.facts).toMatchObject(gateFacts);
    expect(subject.facts.resultFileCount).toBe(0);
  });

  it('result_files: считает живые выбранные вложения, а не сохранённый список (#965)', async () => {
    const { adapter, messages } = makeAdapter();
    facts.resultMessageIds = ['m1'];
    facts.resultAttachmentIds = ['a1', 'a2'];
    messages.countResultAttachments.mockResolvedValue(2);
    try {
      const subject = await adapter.subject({} as never, TASK, {
        id: 'u2',
        permissions: [],
      });
      expect(messages.countResultAttachments).toHaveBeenCalledWith(
        TASK,
        ['m1'],
        ['a1', 'a2'],
        expect.anything(),
      );
      expect(subject.facts.resultFileCount).toBe(2);
    } finally {
      facts.resultMessageIds = [];
      facts.resultAttachmentIds = [];
    }
  });

  it('смена стадии — общий StageMover в транзакции вызывающего', async () => {
    const { adapter, mover } = makeAdapter();
    const target = { id: TO, name: 'В работе', systemState: 'active', outcome: null };
    await adapter.applyStage({} as never, TASK, target, 'u2', {
      transitionId: 'tr',
      cause: 'transition',
    });
    expect(mover.apply).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: TASK }),
      target,
      'u2',
      { transitionId: 'tr', cause: 'transition' },
    );
  });

  it('решающий после нажатия — наблюдатель без звука и событие состава (#433)', async () => {
    const { adapter, mover, deciders, events } = makeAdapter();
    deciders.insertObserverIfAbsent.mockResolvedValue(true);
    const target = { id: TO, name: 'Готово', systemState: 'closed', outcome: 'success' };
    await adapter.applyStage({} as never, TASK, target, 'u9', {
      transitionId: 'tr',
      cause: 'transition',
      wasDeciderOfTransition: true,
    } as never);
    expect(mover.apply).toHaveBeenCalled();
    expect(deciders.insertObserverIfAbsent).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ id: TASK }),
      'u9',
    );
    expect(events.emit).toHaveBeenCalledWith(
      {},
      'task.participants_changed',
      expect.objectContaining({ added: [{ userId: 'u9', role: 'observer' }] }),
      expect.objectContaining({ actorId: 'u9' }),
    );
  });

  it('не решающий — наблюдателем не становится', async () => {
    const { adapter, deciders } = makeAdapter();
    await adapter.applyStage(
      {} as never,
      TASK,
      { id: TO, name: 'Готово', systemState: 'closed', outcome: 'success' },
      'u9',
      {
        transitionId: 'tr',
        cause: 'transition',
      } as never,
    );
    expect(deciders.insertObserverIfAbsent).not.toHaveBeenCalled();
  });

  it('счётчики по стадиям', async () => {
    const { adapter } = makeAdapter();
    await expect(adapter.countByStages([FROM, TO])).resolves.toEqual({ [FROM]: 2, [TO]: 0 });
    await expect(adapter.countByStages([])).resolves.toEqual({});
  });

  it('перенос: пачка задач → StageMover cause=workflow_migration; повтор — пусто', async () => {
    const made = makeAdapter();
    made.tasks.idsByStage.mockResolvedValueOnce([{ id: TASK }]).mockResolvedValue([]);
    const target = { id: TO, name: 'В работе', systemState: 'active', outcome: null };
    await expect(made.adapter.migrateStage(FROM, target)).resolves.toBe(1);
    expect(made.mover.apply).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: TASK }),
      target,
      null,
      { transitionId: null, cause: 'workflow_migration' },
    );
    await expect(made.adapter.migrateStage(FROM, target)).resolves.toBe(0);
  });

  it('смена группы статуса: StageMover.restate каждой задаче', async () => {
    const made = makeAdapter();
    made.tasks.idsToRestate.mockResolvedValueOnce([{ id: TASK }]).mockResolvedValue([]);
    await expect(made.adapter.restateStage(FROM, 'active')).resolves.toBe(1);
    expect(made.mover.restate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: TASK }),
      'active',
    );
  });
});

it('numberTarget: конфиденциальный родитель не раскрывается; applyNumbers пишет номер', async () => {
  const { adapter, tasks, events } = makeAdapter();
  const parent = {
    ...task,
    id: 'parent',
    confidential: true,
    participants: [{ userId: 'u3' }],
  };
  const child = {
    ...task,
    typeId: 'type',
    nodeId: 'node',
    projectId: 'project',
    parentId: 'parent',
    customFields: { f: 'Изм. 1' },
  };
  tasks.findWithParticipants = vi.fn(async (id: string) =>
    id === 'parent' ? parent : child,
  ) as never;
  const target = await adapter.numberTarget({} as never, TASK, { id: 'u4', permissions: [] });
  expect(target).toMatchObject({ host: 'task', projectId: 'project' });
  expect(target.sources.parentTask).toBeNull();
  const participant = await adapter.numberTarget({} as never, TASK, {
    id: 'u3',
    permissions: [],
  });
  expect(participant.sources.parentTask).toMatchObject({ f: 'P' });
  await adapter.applyNumbers({} as never, TASK, 'u2', { f: 'Изм. 2' });
  expect(tasks.updateFields).toHaveBeenCalled();
  expect(events.emit).toHaveBeenCalled();
});
