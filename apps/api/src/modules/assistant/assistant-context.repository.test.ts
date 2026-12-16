import { describe, expect, it, vi } from 'vitest';

import { AssistantContextRepository } from './assistant-context.repository.js';
import type { PrismaService } from '../../core/database/prisma.service.js';

/** Чекпоинты сжатия контекста (#1489): стабильная форма строк и запросы. */

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const AFTER_ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-11-18T10:00:00.000Z');

function checkpointRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'checkpoint-1',
    sessionId: SESSION_ID,
    seq: 1,
    afterMessageId: AFTER_ID,
    tailFromMessageId: null,
    digest: '### Вопросы и темы сотрудника\n- Задачи?',
    tokensBefore: 1_000,
    tokensAfter: 40,
    modelId: 'router-model',
    createdAt: NOW,
    ...overrides,
  };
}

function makeRepo() {
  const prisma = {
    assistantContextCheckpoint: {
      findMany: vi.fn(async () => [checkpointRow()]),
      findFirst: vi.fn(async () => checkpointRow()),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => checkpointRow(data)),
    },
  };
  return {
    repo: new AssistantContextRepository(prisma as unknown as PrismaService),
    prisma,
  };
}

describe('AssistantContextRepository (#1489)', () => {
  it('listContextCheckpoints: по сессии и seq', async () => {
    const { repo, prisma } = makeRepo();
    const checkpoints = await repo.listContextCheckpoints(SESSION_ID);
    expect(prisma.assistantContextCheckpoint.findMany).toHaveBeenCalledWith({
      where: { sessionId: SESSION_ID },
      orderBy: { seq: 'asc' },
    });
    expect(checkpoints[0]).toMatchObject({
      id: 'checkpoint-1',
      seq: 1,
      afterMessageId: AFTER_ID,
      tailFromMessageId: null,
      tokensBefore: 1_000,
    });
  });

  it('latestContextCheckpoint: последняя эпоха по seq desc', async () => {
    const { repo, prisma } = makeRepo();
    const latest = await repo.latestContextCheckpoint(SESSION_ID);
    expect(prisma.assistantContextCheckpoint.findFirst).toHaveBeenCalledWith({
      where: { sessionId: SESSION_ID },
      orderBy: { seq: 'desc' },
    });
    expect(latest?.seq).toBe(1);
  });

  it('createContextCheckpoint передаёт данные как есть и возвращает строку', async () => {
    const { repo, prisma } = makeRepo();
    const created = await repo.createContextCheckpoint({
      sessionId: SESSION_ID,
      seq: 1,
      afterMessageId: AFTER_ID,
      tailFromMessageId: AFTER_ID,
      digest: 'сводка',
      tokensBefore: 1_000,
      tokensAfter: 40,
      modelId: null,
    });
    expect(prisma.assistantContextCheckpoint.create).toHaveBeenCalledWith({
      data: {
        sessionId: SESSION_ID,
        seq: 1,
        afterMessageId: AFTER_ID,
        tailFromMessageId: AFTER_ID,
        digest: 'сводка',
        tokensBefore: 1_000,
        tokensAfter: 40,
        modelId: null,
      },
    });
    expect(created).toMatchObject({ seq: 1, digest: 'сводка' });
  });
});
