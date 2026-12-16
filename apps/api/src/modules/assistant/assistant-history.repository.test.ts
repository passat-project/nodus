import { describe, expect, it, vi } from 'vitest';

import { AssistantRepository } from './assistant.repository.js';
import type { PrismaService } from '../../core/database/prisma.service.js';

/** Узкий срез истории ассистента (#1489): select, пагинация и диапазон. */

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const MESSAGE_ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-11-17T10:00:00.000Z');

function makeRepo() {
  const prisma = {
    assistantMessage: {
      findMany: vi.fn(async () => [] as unknown[]),
      findFirst: vi.fn(async (): Promise<{ createdAt: Date } | null> => ({ createdAt: NOW })),
    },
  };
  return {
    repo: new AssistantRepository(prisma as unknown as PrismaService),
    prisma,
  };
}

describe('AssistantRepository: listHistoryMessages / findMessageTime (#1489)', () => {
  it('listHistoryMessages: узкий select, пагинация take=200 и диапазон от чекпоинта', async () => {
    const { repo, prisma } = makeRepo();
    prisma.assistantMessage.findMany.mockResolvedValueOnce([
      {
        id: 'older',
        sessionId: SESSION_ID,
        runId: null,
        role: 'user',
        text: 'первый',
        errorCode: null,
        createdAt: NOW,
        actions: [],
      },
      {
        id: 'newer',
        sessionId: SESSION_ID,
        runId: null,
        role: 'assistant',
        text: 'второй',
        errorCode: null,
        createdAt: NOW,
        actions: [],
      },
    ]);
    const from = new Date('2026-11-17T09:00:00.000Z');
    const messages = await repo.listHistoryMessages(SESSION_ID, {
      excludeId: MESSAGE_ID,
      createdAt: { gte: from },
    });
    expect(prisma.assistantMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sessionId: SESSION_ID, id: { not: MESSAGE_ID }, createdAt: { gte: from } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: 0,
        take: 200,
        select: expect.objectContaining({
          id: true,
          runId: true,
          role: true,
          text: true,
          actions: expect.objectContaining({
            select: expect.objectContaining({ summary: true }),
          }),
        }),
      }),
    );
    expect(messages.map((message) => message.id)).toEqual(['older', 'newer']);
  });

  it('listHistoryMessages: вторая страница запрашивается с skip=200 до неполной', async () => {
    const { repo, prisma } = makeRepo();
    prisma.assistantMessage.findMany
      .mockResolvedValueOnce(Array.from({ length: 200 }, (_, i) => ({ id: `m-${i}` })))
      .mockResolvedValueOnce([]);
    const rows = await repo.listHistoryMessages(SESSION_ID);
    expect(rows).toHaveLength(200);
    expect(prisma.assistantMessage.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ skip: 200, take: 200 }),
    );
  });

  it('findMessageTime ищет время сообщения только внутри своей сессии', async () => {
    const { repo, prisma } = makeRepo();
    const at = await repo.findMessageTime(SESSION_ID, 'm-1');
    expect(prisma.assistantMessage.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'm-1', sessionId: SESSION_ID },
        select: { createdAt: true },
      }),
    );
    expect(at).toEqual(NOW);
  });
});
