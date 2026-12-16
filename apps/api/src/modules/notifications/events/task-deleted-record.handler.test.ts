import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { TASK_EVENTS } from '@nodus/contracts';

import { TaskDeletedRecordNotifyHandler, TaskNotificationWriter } from './task-events.handler.js';
import { TaskDeletedNotifyHandler } from './task-deleted.handler.js';
import { NotificationsRepository } from '../notifications.repository.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { NotificationsService } from '../notifications.service.js';

/**
 * Конвейер «task.deleted → строка в журнале» (#1545): writer-хендлер,
 * зарегистрированный в модуле ПОСЛЕ purge-хендлера, пишет уведомления
 * ответственному и соисполнителям удалённой задачи. До #1545 подписчика
 * на DELETED не было — ветка taskNotices была мёртвым кодом.
 */
describe('TaskDeletedRecordNotifyHandler: конвейер task.deleted → журнал (#1545)', () => {
  function makeDeps(enabled = true) {
    const createdRows: unknown[] = [];
    const repo = {
      createFromEvent: vi.fn(async (rows: unknown[]) => {
        createdRows.push(...rows);
        return rows.map((r, idx) => ({ ...(r as Record<string, unknown>), seq: BigInt(idx + 1) }));
      }),
      markDispatched: vi.fn(),
    };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const featureFlags = { isEnabled: vi.fn(async () => enabled) };
    const notifications = {
      shouldDeliver: vi.fn(async () => false),
      buildSnapshot: vi.fn(),
    };
    return { repo, txRunner, eventBus, featureFlags, notifications, createdRows };
  }

  const EVENT = {
    id: randomUUID(),
    type: TASK_EVENTS.DELETED,
    aggregateType: 'task',
    aggregateId: '00000000-0000-4000-8000-00000000a001',
    actorId: '00000000-0000-4000-8000-00000000c001',
    payload: {
      taskId: '00000000-0000-4000-8000-00000000a001',
      number: 21,
      title: 'Подготовить смету',
      audience: [
        '00000000-0000-4000-8000-00000000c001',
        '00000000-0000-4000-8000-00000000a002',
        '00000000-0000-4000-8000-00000000a003',
        '00000000-0000-4000-8000-00000000a004',
      ],
      projectId: null,
      assigneeId: '00000000-0000-4000-8000-00000000a002',
      coexecutorIds: ['00000000-0000-4000-8000-00000000a003'],
    },
  } as never;

  it('пишет «Задача удалена» ответственному и соисполнителю, актёра не уведомляет', async () => {
    const deps = makeDeps(true);
    const writer = new TaskNotificationWriter(
      deps.repo as never as NotificationsRepository,
      deps.txRunner as never as TransactionRunner,
      deps.eventBus as never as EventBus,
      deps.featureFlags as never as FeatureFlagService,
      deps.notifications as never as NotificationsService,
    );
    const handler = new TaskDeletedRecordNotifyHandler(writer as never);

    await handler.handle(EVENT);

    expect(deps.createdRows).toHaveLength(2);
    expect(deps.createdRows).toMatchObject([
      {
        user_id: '00000000-0000-4000-8000-00000000a002',
        kind: 'task.deleted',
        priority: 'medium',
        source_type: 'task',
        source_id: '00000000-0000-4000-8000-00000000a001',
        actor_id: '00000000-0000-4000-8000-00000000c001',
        subject_title: 'Подготовить смету',
        preview: 'Задача удалена',
      },
      {
        user_id: '00000000-0000-4000-8000-00000000a003',
        kind: 'task.deleted',
        priority: 'medium',
      },
    ]);
    // Наблюдатель из audience — не адресат: его канал — чат задачи.
    expect(
      deps.createdRows.some(
        (r) => (r as { user_id: string }).user_id === '00000000-0000-4000-8000-00000000a004',
      ),
    ).toBe(false);
    // Актёр (постановщик) — не адресат.
    expect(
      deps.createdRows.some(
        (r) => (r as { user_id: string }).user_id === '00000000-0000-4000-8000-00000000c001',
      ),
    ).toBe(false);
  });

  it('флаг notifications выключен — конвейер молчит', async () => {
    const deps = makeDeps(false);
    const writer = new TaskNotificationWriter(
      deps.repo as never as NotificationsRepository,
      deps.txRunner as never as TransactionRunner,
      deps.eventBus as never as EventBus,
      deps.featureFlags as never as FeatureFlagService,
      deps.notifications as never as NotificationsService,
    );
    const handler = new TaskDeletedRecordNotifyHandler(writer as never);

    await handler.handle(EVENT);

    expect(deps.repo.createFromEvent).not.toHaveBeenCalled();
  });
});

describe('цепочка purge → writer при удалении задачи (#1545)', () => {
  it('старые строки источника чистятся ДО записи свежих уведомлений', async () => {
    const createdRows: unknown[] = [];
    const repo = {
      createFromEvent: vi.fn(async (rows: unknown[]) => {
        createdRows.push(...rows);
        return rows.map((r, idx) => ({ ...(r as Record<string, unknown>), seq: BigInt(idx + 1) }));
      }),
      markDispatched: vi.fn(),
    };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const featureFlags = { isEnabled: vi.fn(async () => true) };
    const notifications = {
      shouldDeliver: vi.fn(async () => false),
      buildSnapshot: vi.fn(),
    };
    const purgeService = { purgeBySource: vi.fn(async () => undefined) };

    const event = {
      id: 'ev-chain',
      type: TASK_EVENTS.DELETED,
      aggregateType: 'task',
      aggregateId: 'task-1',
      actorId: 'actor-1',
      payload: {
        taskId: 'task-1',
        number: 5,
        title: 'Смета',
        assigneeId: 'assignee-1',
        coexecutorIds: [],
        audience: ['assignee-1'],
        projectId: null,
      },
    } as never;

    // 1) purge-хендлер (как в providers модуля — до writer-хендлера)
    const purge = new TaskDeletedNotifyHandler(purgeService as never, featureFlags as never);
    await purge.handle(event);
    expect(purgeService.purgeBySource).toHaveBeenCalledWith('task', 'task-1');

    // 2) writer-хендлер: создаёт свежие уведомления с заполненным title
    const writer = new TaskNotificationWriter(
      repo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
      notifications as never,
    );
    const record = new TaskDeletedRecordNotifyHandler(writer);
    await record.handle(event);

    expect(createdRows.length).toBeGreaterThan(0);
    for (const row of createdRows as Array<Record<string, unknown>>) {
      expect(row.kind).toBe('task.deleted');
      // title из payload попал в subject_title — без кода ПП-, в preview — причина.
      expect(row.subject_title).toBe('Смета');
      expect(row.preview).toBe('Задача удалена');
    }
    // Порядок конвейера: purge до writer — иначе purge снёс бы свежие строки.
    expect(purgeService.purgeBySource.mock.invocationCallOrder[0]).toBeLessThan(
      repo.createFromEvent.mock.invocationCallOrder[0]!,
    );
  });
});
