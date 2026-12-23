import { describe, expect, it, vi } from 'vitest';
import { TASK_EVENTS } from '@nodus/contracts';

import { TaskAccessLostWriter } from './task-access-lost.handler.js';
import { TaskNotificationWriter } from './task-events.handler.js';

/** Unit-тесты отзыва уведомлений внешнего участника при закрытии задачи закрытого проекта (#1794). */
describe('TaskAccessLostWriter on task close (#1794)', () => {
  it('при TASK_EVENTS.STAGE_CHANGED с toState=closed в закрытом проекте чистит уведомления внешних участников', async () => {
    const service = { purgeBySourceForUsers: vi.fn(async () => undefined) };
    const featureFlags = { isEnabled: vi.fn(async () => true) };
    const tasks = {
      projectIdAndClosed: vi.fn(async () => ({ projectId: 'p-sec', closed: true })),
      roster: vi.fn(async () => ({
        creatorId: 'u-member',
        members: [{ userId: 'u-member', role: 'creator', muted: false }],
      })),
    };
    const accessRepo = {
      findUserIdsBySource: vi.fn(async () => ['u-member', 'u-external', 'u-secret-viewer']),
    };
    const projects = { visibilityOf: vi.fn(async () => 'secret') };
    const roleMembership = {
      holdersOf: vi.fn(async () => [{ id: 'u-secret-viewer' }]),
    };

    const writer = new TaskAccessLostWriter(
      service as never,
      featureFlags as never,
      tasks as never,
      accessRepo as never,
      projects as never,
      roleMembership as never,
    );

    await writer.handle({
      id: 'ev-1',
      type: TASK_EVENTS.STAGE_CHANGED,
      payload: { taskId: 't-1', toState: 'closed' },
      createdAt: new Date().toISOString(),
      actorId: 'u-member',
      aggregateType: 'task',
      aggregateId: 't-1',
    });

    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('task', 't-1', ['u-external']);
  });

  it('при toState=active или открытом проекте уведомления не очищает', async () => {
    const service = { purgeBySourceForUsers: vi.fn(async () => undefined) };
    const featureFlags = { isEnabled: vi.fn(async () => true) };
    const tasks = {
      projectIdAndClosed: vi.fn(async () => ({ projectId: 'p-open', closed: true })),
      roster: vi.fn(),
    };
    const projects = { visibilityOf: vi.fn(async () => 'open') };

    const writer = new TaskAccessLostWriter(
      service as never,
      featureFlags as never,
      tasks as never,
      { findUserIdsBySource: vi.fn() } as never,
      projects as never,
    );

    await writer.handle({
      id: 'ev-2',
      type: TASK_EVENTS.STAGE_CHANGED,
      payload: { taskId: 't-1', toState: 'active' },
      createdAt: new Date().toISOString(),
      actorId: 'u-member',
      aggregateType: 'task',
      aggregateId: 't-1',
    });
    await writer.handle({
      id: 'ev-3',
      type: TASK_EVENTS.STATUS_CHANGED,
      payload: { taskId: 't-1', toState: 'closed' },
      createdAt: new Date().toISOString(),
      actorId: 'u-member',
      aggregateType: 'task',
      aggregateId: 't-1',
    });

    expect(service.purgeBySourceForUsers).not.toHaveBeenCalled();
  });

  it('TaskNotificationWriter фильтрует notices по payload.audience для UPDATED/ASSIGNED/PARTICIPANTS_CHANGED (#1794)', async () => {
    const repo = { createFromEvent: vi.fn(async () => []) };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const featureFlags = { isEnabled: vi.fn(async () => true) };
    const notifications = {
      isMaskedForAny: vi.fn(async () => false),
      maskedUserIds: vi.fn(async () => new Set<string>()),
    };
    const writer = new TaskNotificationWriter(
      repo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
      notifications as never,
    );

    await writer.write({
      id: 'ev-upd',
      type: TASK_EVENTS.UPDATED,
      payload: {
        taskId: 't-closed',
        title: 'Закрытая задача',
        deadlineChanged: true,
        deadline: '2026-12-30T10:00:00.000Z',
        creatorId: 'u-member',
        assigneeId: 'u-external',
        coexecutorIds: [],
        audience: ['u-member'],
      },
      createdAt: new Date().toISOString(),
      actorId: 'u-member',
      aggregateType: 'task',
      aggregateId: 't-closed',
    });
    await writer.write({
      id: 'ev-asg',
      type: TASK_EVENTS.ASSIGNED,
      payload: {
        taskId: 't-closed',
        title: 'Закрытая задача',
        assigneeId: 'u-external',
        audience: ['u-member'],
      },
      createdAt: new Date().toISOString(),
      actorId: 'u-member',
      aggregateType: 'task',
      aggregateId: 't-closed',
    });
    await writer.write({
      id: 'ev-part',
      type: TASK_EVENTS.PARTICIPANTS_CHANGED,
      payload: {
        taskId: 't-closed',
        title: 'Закрытая задача',
        added: [{ userId: 'u-external', role: 'coexecutor' }],
        audience: ['u-member'],
      },
      createdAt: new Date().toISOString(),
      actorId: 'u-member',
      aggregateType: 'task',
      aggregateId: 't-closed',
    });
    await writer.write({
      id: 'ev-created-closed',
      type: TASK_EVENTS.CREATED,
      payload: {
        taskId: 't-closed',
        title: 'Созданная закрытая задача',
        assigneeId: 'u-external',
        coexecutorIds: ['u-external-2'],
        audience: ['u-member'],
      },
      createdAt: new Date().toISOString(),
      actorId: 'u-member',
      aggregateType: 'task',
      aggregateId: 't-closed',
    });
    await writer.write({
      id: 'ev-press-ret',
      type: TASK_EVENTS.PRESS_RETURNED,
      payload: {
        taskId: 't-closed',
        title: 'Задача сбора',
        userIds: ['u-external'],
        reason: 'Причина',
        audience: ['u-member'],
      },
      createdAt: new Date().toISOString(),
      actorId: 'u-member',
      aggregateType: 'task',
      aggregateId: 't-closed',
    });

    expect(repo.createFromEvent).not.toHaveBeenCalled();
  });
});
