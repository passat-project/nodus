import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Permission, TASK_EVENTS, taskListItemSchema, type DomainEvent } from '@nodus/contracts';

import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import { TokenService } from '../../src/modules/auth/token.service.js';
import { TaskSystemMessagesHandler } from '../../src/modules/chat/system/task-system-messages.handler.js';
import {
  claimDeadlineSoonTaskNotified,
  claimOverdueTaskNotified,
  updateOverdueNotified,
} from '../../src/modules/tasks/tasks/task-deadline-scan.queries.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';
import { dispatchOwnEvent } from './outbox-test-utils.js';

/**
 * Фоновый сканер сроков (#1902): технические метки `overdue_notified_at` /
 * `deadline_soon_notified_at` не меняют `updated_at` задачи — ни сырым
 * захватом, ни последующей системной строкой напоминания в чате задачи
 * (`task.overdue` → `chat.message_sent` → пересчёт `commentsCount`).
 */
describe.skipIf(!process.env.DATABASE_URL)('task deadline scan (#1902)', () => {
  let fx: ChatTestFixture<'alice' | 'bob'>;
  let alice: ChatUser;
  let bob: ChatUser;
  const taskIds: string[] = [];

  beforeAll(async () => {
    fx = await setupChatFixture(['alice', 'bob']);
    await fx.prisma.featureFlag.upsert({
      where: { key: 'tasks' },
      update: { enabled: true },
      create: { key: 'tasks', enabled: true },
    });
    const tokens = fx.app.get(TokenService);
    const withCreate = async (u: ChatUser): Promise<ChatUser> => ({
      ...u,
      token: await tokens.signAccessToken(
        {
          id: u.id,
          email: u.email,
          displayName: u.displayName,
          permissions: [Permission.TASK_CREATE],
        },
        'integration-test-session',
      ),
    });
    alice = await withCreate(fx.users.alice);
    bob = await withCreate(fx.users.bob);
  }, 120_000);

  afterAll(async () => {
    if (fx && taskIds.length > 0) {
      await fx.prisma.task.deleteMany({ where: { id: { in: taskIds } } });
    }
    await fx?.cleanup();
  });

  async function createTask(title: string) {
    const res = await fx.api(alice, 'POST', '/tasks', {
      body: { title, assigneeId: bob.id },
      key: `it-1902-${fx.runId}-${taskIds.length}`,
    });
    expect(res.status).toBe(201);
    const task = taskListItemSchema.parse(await res.json());
    taskIds.push(task.id);
    return task;
  }

  it('claim* и fallback-метка ставят overdue/deadline_soon без изменения updated_at', async () => {
    const task = await createTask(`Сканер сроков ${fx.runId}`);

    const oldUpdatedAt = new Date('2026-01-15T10:00:00.000Z');
    const overdueDeadline = new Date('2026-01-01T10:00:00.000Z');
    const at = new Date('2026-01-02T10:00:00.000Z');
    await fx.prisma.$executeRaw`
      UPDATE tasks
         SET deadline = ${overdueDeadline}, updated_at = ${oldUpdatedAt},
             overdue_notified_at = NULL, deadline_soon_notified_at = NULL
       WHERE id = ${task.id}::uuid`;

    await expect(
      fx.prisma.$transaction((tx) =>
        claimOverdueTaskNotified(
          tx,
          { id: task.id, deadline: overdueDeadline, assigneeId: bob.id },
          at,
        ),
      ),
    ).resolves.toBe(true);
    const afterOverdue = await fx.prisma.task.findUniqueOrThrow({
      where: { id: task.id },
      select: { updatedAt: true, overdueNotifiedAt: true },
    });
    expect(afterOverdue.updatedAt.getTime()).toBe(oldUpdatedAt.getTime());
    expect(afterOverdue.overdueNotifiedAt?.getTime()).toBe(at.getTime());

    // Повторный захват тем же условием не проходит (метка уже стоит).
    await expect(
      fx.prisma.$transaction((tx) =>
        claimOverdueTaskNotified(
          tx,
          { id: task.id, deadline: overdueDeadline, assigneeId: bob.id },
          at,
        ),
      ),
    ).resolves.toBe(false);

    const oldUpdatedSoon = new Date('2026-01-20T10:00:00.000Z');
    const soonDeadline = new Date('2026-02-01T10:00:00.000Z');
    const soonAt = new Date('2026-01-25T10:00:00.000Z');
    await fx.prisma.$executeRaw`
      UPDATE tasks
         SET deadline = ${soonDeadline}, updated_at = ${oldUpdatedSoon},
             overdue_notified_at = NULL, deadline_soon_notified_at = NULL
       WHERE id = ${task.id}::uuid`;
    await expect(
      fx.prisma.$transaction((tx) =>
        claimDeadlineSoonTaskNotified(
          tx,
          { id: task.id, deadline: soonDeadline, assigneeId: bob.id },
          soonAt,
        ),
      ),
    ).resolves.toBe(true);
    const afterSoon = await fx.prisma.task.findUniqueOrThrow({
      where: { id: task.id },
      select: { updatedAt: true, deadlineSoonNotifiedAt: true },
    });
    expect(afterSoon.updatedAt.getTime()).toBe(oldUpdatedSoon.getTime());
    expect(afterSoon.deadlineSoonNotifiedAt?.getTime()).toBe(soonAt.getTime());

    // Fallback-метка (когда claim-метода нет) тоже не двигает updated_at.
    const oldUpdatedMark = new Date('2026-01-27T10:00:00.000Z');
    await fx.prisma.$executeRaw`
      UPDATE tasks SET updated_at = ${oldUpdatedMark}, overdue_notified_at = NULL
       WHERE id = ${task.id}::uuid`;
    await fx.prisma.$transaction((tx) => updateOverdueNotified(tx, task.id, soonAt));
    const afterMark = await fx.prisma.task.findUniqueOrThrow({
      where: { id: task.id },
      select: { updatedAt: true, overdueNotifiedAt: true },
    });
    expect(afterMark.updatedAt.getTime()).toBe(oldUpdatedMark.getTime());
    expect(afterMark.overdueNotifiedAt?.getTime()).toBe(soonAt.getTime());
  });

  it('системное напоминание сканера в чате задачи не перезаписывает updated_at', async () => {
    const task = await createTask(`Сканер сроков: напоминание ${fx.runId}`);
    const dispatcher = fx.app.get(EventDispatcher);
    // Довезти task.created (создаёт беседу задачи) до конца до замера updated_at.
    const createdEvent = await fx.prisma.event.findFirstOrThrow({
      where: { type: 'task.created', aggregateId: task.id },
      orderBy: { seq: 'desc' },
      select: { id: true },
    });
    await dispatchOwnEvent(dispatcher, fx.prisma, createdEvent.id);

    const oldUpdatedAt = new Date('2026-01-15T10:00:00.000Z');
    const deadline = new Date('2026-01-01T10:00:00.000Z');
    await fx.prisma.$executeRaw`
      UPDATE tasks
         SET deadline = ${deadline}, updated_at = ${oldUpdatedAt},
             overdue_notified_at = NULL, deadline_soon_notified_at = NULL
       WHERE id = ${task.id}::uuid`;

    await expect(
      fx.prisma.$transaction((tx) =>
        claimOverdueTaskNotified(
          tx,
          { id: task.id, deadline, assigneeId: bob.id },
          new Date('2026-01-02T10:00:00.000Z'),
        ),
      ),
    ).resolves.toBe(true);

    // Обработчик сканера пишет системную строку в чат задачи и эмитит chat.message_sent.
    const handler = fx.app.get(TaskSystemMessagesHandler);
    await handler.handle({
      id: randomUUID(),
      type: TASK_EVENTS.OVERDUE,
      actorId: null,
      payload: {
        taskId: task.id,
        number: task.number,
        title: task.title,
        deadline: deadline.toISOString(),
        creatorId: alice.id,
        assigneeId: bob.id,
        audience: [alice.id, bob.id],
      },
    } as unknown as DomainEvent<Record<string, unknown>>);

    const conversation = await fx.prisma.conversation.findFirstOrThrow({
      where: { taskId: task.id },
      select: { id: true },
    });
    const systemMessage = await fx.prisma.message.findFirst({
      where: { conversationId: conversation.id, kind: 'system' },
      select: { id: true },
    });
    expect(systemMessage).not.toBeNull();

    // Довезти chat.message_sent → пересчёт счётчика комментариев задачи.
    const sentEvent = await fx.prisma.event.findFirstOrThrow({
      where: { type: 'chat.message_sent', aggregateId: conversation.id },
      orderBy: { seq: 'desc' },
      select: { id: true },
    });
    await dispatchOwnEvent(dispatcher, fx.prisma, sentEvent.id);

    const after = await fx.prisma.task.findUniqueOrThrow({
      where: { id: task.id },
      select: { updatedAt: true, commentsCount: true },
    });
    expect(after.updatedAt.getTime()).toBe(oldUpdatedAt.getTime());
    expect(after.commentsCount).toBe(0);
  });
});
