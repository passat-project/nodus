import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS } from '@nodus/contracts';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { MessageRow } from '../messages/message-row.js';
import { BacklinksWriteRepository } from './backlinks-write.repository.js';

const CONV_ID = '00000000-0000-4000-8000-0000000000c1';
const ACTOR_ID = '00000000-0000-4000-8000-0000000000a1';
const TASK_A = '11111111-1111-4111-8111-111111111111';
const TASK_B = '22222222-2222-4222-8222-222222222222';
const MSG_ID = '33333333-3333-4333-8333-333333333333';

function makeMsg(overrides: Partial<MessageRow> = {}): MessageRow {
  return {
    id: MSG_ID,
    conversationId: CONV_ID,
    threadRootId: null,
    authorId: ACTOR_ID,
    createdAt: new Date('2026-12-11T10:00:00.000Z'),
    ...overrides,
  } as MessageRow;
}

describe('BacklinksWriteRepository (#1395)', () => {
  it('applySent, applyEdited, applyDeleted и applyForwardCopies пишут рёбра и эмитят chat.backlinks_changed', async () => {
    const emit = vi.fn(async () => undefined);
    const eventBus = { emit } as unknown as EventBus;
    const createMany = vi.fn(async () => ({ count: 1 }));
    const deleteMany = vi.fn(async () => ({ count: 1 }));
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([{ entityKind: 'task', entityId: TASK_A }])
      .mockResolvedValueOnce([{ entityKind: 'task', entityId: TASK_B }]);
    const tx = {
      messageEntityMention: { createMany, deleteMany, findMany },
    } as unknown as TransactionClient;

    const repo = new BacklinksWriteRepository(eventBus);

    // 1. Отправка без ссылок — no-op.
    await repo.applySent(tx, makeMsg(), 'Обычный текст без ссылок', ACTOR_ID);
    expect(createMany).not.toHaveBeenCalled();

    // 2. Отправка со ссылкой — createMany + emit.
    await repo.applySent(tx, makeMsg(), `Задача portal://task/${TASK_A}`, ACTOR_ID);
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenLastCalledWith(
      tx,
      CHAT_EVENTS.BACKLINKS_CHANGED,
      { conversationId: CONV_ID, targets: [{ entityKind: 'task', entityId: TASK_A }] },
      expect.objectContaining({ aggregateId: CONV_ID }),
    );

    // 3. Правка: старая TASK_A → новая TASK_B (union обоих в событии).
    await repo.applyEdited(tx, makeMsg(), `Теперь portal://task/${TASK_B}`, ACTOR_ID);
    expect(deleteMany).toHaveBeenCalledWith({ where: { messageId: MSG_ID, source: 'manual' } });
    expect(emit).toHaveBeenLastCalledWith(
      tx,
      CHAT_EVENTS.BACKLINKS_CHANGED,
      {
        conversationId: CONV_ID,
        targets: [
          { entityKind: 'task', entityId: TASK_A },
          { entityKind: 'task', entityId: TASK_B },
        ],
      },
      expect.any(Object),
    );

    // 4. Удаление: зачищает рёбра и уведомляет затронутые цели.
    await repo.applyDeleted(tx, CONV_ID, MSG_ID, ACTOR_ID);
    expect(emit).toHaveBeenLastCalledWith(
      tx,
      CHAT_EVENTS.BACKLINKS_CHANGED,
      { conversationId: CONV_ID, targets: [{ entityKind: 'task', entityId: TASK_B }] },
      expect.any(Object),
    );

    // 5. Пересылка копий: дедуплицирует цели и эмитит один раз.
    await repo.applyForwardCopies(
      tx,
      CONV_ID,
      [
        { message: makeMsg({ id: 'm-1' }), text: `Копия 1 portal://task/${TASK_A}` },
        { message: makeMsg({ id: 'm-2' }), text: `Копия 2 portal://task/${TASK_A}` },
        { message: makeMsg({ id: 'm-3' }), text: 'Без ссылок' },
      ],
      ACTOR_ID,
    );
    expect(emit).toHaveBeenLastCalledWith(
      tx,
      CHAT_EVENTS.BACKLINKS_CHANGED,
      { conversationId: CONV_ID, targets: [{ entityKind: 'task', entityId: TASK_A }] },
      expect.any(Object),
    );
  });

  it('backfillAll сканирует живые сообщения батчами и бросает без PrismaService', async () => {
    const eventBus = { emit: vi.fn() } as unknown as EventBus;
    const withoutPrisma = new BacklinksWriteRepository(eventBus);
    await expect(withoutPrisma.backfillAll()).rejects.toThrow(/PrismaService/);

    const msgFindMany = vi
      .fn()
      .mockResolvedValueOnce([
        {
          id: MSG_ID,
          conversationId: CONV_ID,
          threadRootId: null,
          authorId: ACTOR_ID,
          text: `Историческое portal://task/${TASK_A}`,
          createdAt: new Date('2026-10-01T00:00:00.000Z'),
        },
      ])
      .mockResolvedValueOnce([]);
    const mentionCreateMany = vi.fn(async () => ({ count: 1 }));
    const prisma = {
      message: { findMany: msgFindMany },
      messageEntityMention: { createMany: mentionCreateMany },
    } as unknown as PrismaService;

    const repo = new BacklinksWriteRepository(eventBus, prisma);
    const res = await repo.backfillAll(10);
    expect(res).toEqual({ scanned: 1, inserted: 1 });
    expect(mentionCreateMany).toHaveBeenCalledTimes(1);
  });
});
