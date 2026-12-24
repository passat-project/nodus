import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, TASK_EVENTS, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { StageMover } from '../workflow/stage-mover.js';
import { TaskWorkflowAdapter } from '../workflow/task-workflow.adapter.js';
import { TaskFieldsWriter } from './task-fields.writer.js';
import { lockEditTargets } from './task-lock.helper.js';
import { stopTaskRunningTimers } from './task-tree-audience.helper.js';

const TX = { tx: true } as unknown as TransactionClient;
const ACTOR = { id: 'u1', displayName: 'Тест', permissions: [] } as unknown as AuthUser;

describe('Волна 9B — ревью-фиксы блокировок, W3-08, прав и таймеров (Поток 3)', () => {
  it('lockEditTargets берёт lockProjects(id ASC) строго ДО lockNodeStructure', async () => {
    const order: string[] = [];
    const projects = {
      lockNodeStructure: vi.fn(async () => {
        order.push('lockNodeStructure');
      }),
    } as never;
    const repo = {
      lock: vi.fn(async () => {
        order.push('lockTask');
      }),
      lockTree: vi.fn(async () => {
        order.push('lockTree');
      }),
    } as never;
    const lockProjects = vi.fn(async () => {
      order.push('lockProjects');
      return new Map();
    });

    await lockEditTargets(
      TX,
      { projects, repo },
      't1',
      { projectId: 'p-b', parentId: null },
      { projectId: 'p-a', nodeId: 'n1' },
      lockProjects,
      () => new Error('closed'),
      () => new Error('missing'),
    );

    expect(order).toEqual(['lockProjects', 'lockNodeStructure', 'lockTree', 'lockTask']);
  });

  it('TaskFieldsWriter.apply запрещает PATCH parentId к конфиденциальному родителю и вынос подзадачи секретного проекта (W3-08)', async () => {
    const makeWriter = (
      parentRow: Record<string, unknown>,
      parentVisibility: 'open' | 'secret' | null,
    ) => {
      const repo = {
        lockTree: vi.fn(async () => undefined),
        lock: vi.fn(async () => undefined),
        findWithParticipants: vi.fn(async () => ({
          id: 't-child',
          number: 10,
          typeId: 'type1',
          stageId: 's1',
          creatorId: 'u1',
          assigneeId: 'u1',
          projectId: 'p-secret',
          nodeId: null,
          parentId: 't-parent',
          confidential: false,
          deletedAt: null,
          fieldLocks: {},
          deadline: null,
          participants: [],
        })),
        parentIdOf: vi.fn(async () => null),
        findPressRecord: vi.fn(async () => parentRow),
        isDescendant: vi.fn(async () => false),
      };
      const projects = {
        visibilityOf: vi.fn(async () => parentVisibility),
        lockNodeStructure: vi.fn(async () => undefined),
        assertNodeAllowed: vi.fn(async () => undefined),
      };
      return new TaskFieldsWriter(
        repo as never,
        {} as never,
        { emit: vi.fn() } as never,
        { remove: vi.fn() } as never,
        {} as never,
        {} as never,
        { stagesByIds: vi.fn(async () => []), typeById: vi.fn(async () => null) } as never,
        projects as never,
      );
    };

    // Случай 1: привязка неконфиденциальной задачи к конфиденциальному родителю.
    const w1 = makeWriter(
      { id: 't-parent', deletedAt: null, confidential: true, projectId: null },
      'open',
    );
    await expect(
      w1.apply(
        TX,
        ACTOR,
        {
          id: 't-child',
          number: 10,
          typeId: 'type1',
          parentId: null,
          assigneeId: 'u1',
          projectId: null,
          nodeId: null,
        },
        { parentId: 't-parent' },
        ['parentId'],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    // Случай 2: перенос подзадачи секретного проекта в открытый проект (fail-closed и при null).
    const w2 = makeWriter(
      { id: 't-parent', deletedAt: null, confidential: false, projectId: 'p-secret' },
      'secret',
    );
    await expect(
      w2.apply(
        TX,
        ACTOR,
        {
          id: 't-child',
          number: 10,
          typeId: 'type1',
          parentId: 't-parent',
          assigneeId: 'u1',
          projectId: 'p-secret',
          nodeId: null,
        },
        { projectId: 'p-open' },
        ['projectId'],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });

  it('TaskWorkflowAdapter: peopleOfRoles учитывает target.systemState=closed, а pressWaiting отсекает внешних для confidential', async () => {
    const task = {
      id: 't1',
      workflowId: 'wf1',
      stageId: 's1',
      systemState: 'active',
      creatorId: 'member-1',
      assigneeId: 'external-1',
      projectId: 'p-secret',
      confidential: true,
      customFields: {},
      participants: [],
    };
    const adapter = new TaskWorkflowAdapter(
      {} as never,
      { findWithParticipants: vi.fn(async () => task) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        visibilityOf: vi.fn(async () => 'secret'),
        usersWithRoles: vi.fn(async () => ['member-1']),
      } as never,
      {
        viewForRecord: vi.fn(async () => ({
          completed: false,
          order: 'parallel',
          entries: [
            { userId: 'member-1', state: 'waiting', order: 0 },
            { userId: 'outsider-press', state: 'waiting', order: 1 },
          ],
        })),
      } as never,
      { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) } as never,
    );

    // При переходе в closed внешний исполнитель секретного проекта отсекается.
    await expect(
      adapter.peopleOfRoles(TX, 't1', ['creator', 'assignee'], 'closed'),
    ).resolves.toEqual(['member-1']);

    // Для конфиденциальной задачи внешний участник сбора не попадает в pressWaiting.
    await expect(adapter.pressWaiting(TX, 't1')).resolves.toEqual(['member-1']);
  });

  it('StageMover.restate при переводе в closed останавливает открытые таймеры внешних участников секретного проекта', async () => {
    const eventBus = { emit: vi.fn(async () => undefined) };
    const mover = new StageMover(
      { setState: vi.fn(async () => undefined) } as never,
      eventBus as never,
      {
        visibilityOf: vi.fn(async () => 'secret'),
        usersWithRoles: vi.fn(async () => ['member-1']),
      } as never,
    );
    const tx = {
      $executeRaw: vi.fn(async () => 1),
      timeEntry: {
        findMany: vi.fn(async () => [
          {
            id: 'e-ext',
            userId: 'external-1',
            startedAt: new Date('2026-11-30T10:00:00Z'),
            pausedAt: null,
            accumulatedSeconds: 0,
            date: new Date('2026-11-30T00:00:00Z'),
            comment: null,
          },
        ]),
        updateMany: vi.fn(async () => ({ count: 1 })),
        aggregate: vi.fn(async () => ({ _sum: { minutes: 5 } })),
      },
      task: {
        update: vi.fn(async () => ({
          id: 't1',
          number: 7,
          projectId: 'p-secret',
          systemState: 'closed',
          creatorId: 'member-1',
          assigneeId: 'external-1',
          spentMinutes: 5,
          parentId: null,
          participants: [],
        })),
      },
    } as unknown as TransactionClient;

    await mover.restate(
      tx,
      {
        id: 't1',
        number: 7,
        projectId: 'p-secret',
        stageId: 's1',
        systemState: 'active',
        creatorId: 'member-1',
        assigneeId: 'external-1',
        completedAt: null,
        participants: [],
      },
      'closed',
    );

    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      TASK_EVENTS.TIMER_STOPPED,
      { audience: ['external-1'], entryId: 'e-ext', userId: 'external-1', hidden: true },
      expect.anything(),
    );
  });

  it('stopTaskRunningTimers блокирует userTimer в порядке userId ASC и закрывает через updateMany', async () => {
    const lockedOrder: string[] = [];
    const tx = {
      $executeRaw: vi.fn(async (_s: TemplateStringsArray, userId: string) => {
        lockedOrder.push(userId);
        return 1;
      }),
      timeEntry: {
        findMany: vi.fn(async () => [
          {
            id: 'e2',
            userId: 'u-b',
            startedAt: new Date('2026-11-30T10:00:00Z'),
            pausedAt: null,
            accumulatedSeconds: 0,
          },
          {
            id: 'e1',
            userId: 'u-a',
            startedAt: new Date('2026-11-30T10:00:00Z'),
            pausedAt: null,
            accumulatedSeconds: 0,
          },
        ]),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
    } as unknown as TransactionClient;

    const stopped = await stopTaskRunningTimers(tx, 't1', new Date('2026-11-30T10:10:00Z'));
    expect(lockedOrder).toEqual(['u-a', 'u-b']);
    expect(stopped).toHaveLength(2);
  });
});
