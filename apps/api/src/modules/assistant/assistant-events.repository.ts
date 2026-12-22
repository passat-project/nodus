import type { Prisma } from '../../generated/prisma/client.js';
import { AssistantActionsRepository } from './assistant-actions.repository.js';
import { mapMemory } from './assistant.repository.mappers.js';
import type { EventRow, MemoryRow } from './assistant.repository.types.js';

/**
 * События прогона, вызовы инструментов и личная память (#893/#900) — часть единой
 * точки доступа модуля к своим таблицам. Вынесено из `assistant.repository.ts` по I5:
 * `AssistantRepository` наследует этот класс, DI и сигнатуры `repo.*` не меняются.
 */
export abstract class AssistantEventsRepository extends AssistantActionsRepository {
  // ----- События прогона -----

  async appendEvent(
    runId: string,
    seq: number,
    type: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.prisma.assistantRunEvent.create({
      data: { runId, seq, type, payload: payload as Prisma.InputJsonValue },
    });
  }

  /**
   * Атомарное выделение следующего `seq` и запись события вне активного канала `RunBusService`
   * (например, для карточек действий после завершения прогона): сериализация через `pg_advisory_xact_lock`
   * исключает коллизии `P2002` на `@@unique([runId, seq])`.
   */
  async appendEventAutoSeq(
    runId: string,
    type: string,
    payload: Record<string, unknown>,
  ): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`assistant_run_seq:${runId}`}))`;
      const last = await tx.assistantRunEvent.findFirst({
        where: { runId },
        orderBy: { seq: 'desc' },
        select: { seq: true },
      });
      const seq = (last?.seq ?? 0) + 1;
      await tx.assistantRunEvent.create({
        data: { runId, seq, type, payload: payload as Prisma.InputJsonValue },
      });
      return seq;
    });
  }

  async eventsAfter(runId: string, lastSeq: number): Promise<EventRow[]> {
    const rows = await this.prisma.assistantRunEvent.findMany({
      where: { runId, seq: { gt: lastSeq } },
      orderBy: { seq: 'asc' },
    });
    return rows.map((row) => ({
      seq: row.seq,
      type: row.type,
      payload: row.payload,
      createdAt: row.createdAt,
    }));
  }

  /** Максимальный seq прогона: продолжение нумерации после перезапуска. */
  async maxEventSeq(runId: string): Promise<number> {
    const row = await this.prisma.assistantRunEvent.findFirst({
      where: { runId },
      orderBy: { seq: 'desc' },
      select: { seq: true },
    });
    return row?.seq ?? 0;
  }

  // ----- Вызовы инструментов -----

  async createToolCall(input: {
    runId: string;
    messageId: string | null;
    step: number;
    seq: number;
    toolId: string;
    title: string;
    args: unknown;
  }): Promise<string> {
    const row = await this.prisma.assistantToolCall.create({
      data: {
        runId: input.runId,
        messageId: input.messageId,
        step: input.step,
        seq: input.seq,
        toolId: input.toolId,
        title: input.title,
        args: (input.args ?? {}) as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    return row.id;
  }

  async finishToolCall(
    id: string,
    patch: {
      status: string;
      resultPreview: string | null;
      durationMs: number | null;
      errorCode: string | null;
      href: string | null;
      hrefLabel: string | null;
    },
  ): Promise<void> {
    await this.prisma.assistantToolCall.update({ where: { id }, data: patch });
  }

  /** Уникальные `toolId` инструментов и подтверждённых карточек, уже вызывавшихся в сессии (cross-turn изоляция). */
  async listSessionToolIds(sessionId: string): Promise<string[]> {
    const [calls, actions] = await Promise.all([
      this.prisma.assistantToolCall.findMany({
        where: { run: { sessionId } },
        select: { toolId: true },
        distinct: ['toolId'],
      }),
      this.prisma.assistantAction.findMany({
        where: {
          run: { sessionId },
          state: { in: ['executed', 'failed', 'undone'] },
        },
        select: { toolId: true },
        distinct: ['toolId'],
      }),
    ]);
    return [...new Set([...calls.map((row) => row.toolId), ...actions.map((row) => row.toolId)])];
  }

  /** Возвращает тексты сообщений пользователя и превью результатов `ext.exa.web_search_exa` в сессии. */
  async listSessionUrlSources(sessionId: string): Promise<string[]> {
    const [userMessages, searchCalls] = await Promise.all([
      this.prisma.assistantMessage.findMany({
        where: { sessionId, role: 'user' },
        select: { text: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      this.prisma.assistantToolCall.findMany({
        where: { run: { sessionId }, toolId: 'ext.exa.web_search_exa', status: 'done' },
        select: { resultPreview: true },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);
    return [
      ...userMessages.map((m) => m.text).filter(Boolean),
      ...searchCalls.map((c) => c.resultPreview ?? '').filter(Boolean),
    ];
  }

  // ----- Личная память (#900) -----

  async listMemories(userId: string, limit: number): Promise<MemoryRow[]> {
    const rows = await this.prisma.assistantMemory.findMany({
      where: { userId, archivedAt: null },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map(mapMemory);
  }

  async countMemories(userId: string): Promise<number> {
    return this.prisma.assistantMemory.count({ where: { userId, archivedAt: null } });
  }

  async createMemory(input: {
    userId: string;
    text: string;
    sourceRunId: string | null;
  }): Promise<MemoryRow> {
    const row = await this.prisma.assistantMemory.create({ data: input });
    return mapMemory(row);
  }

  /** Архивация записи владельца; чужая/несуществующая — false (404 наружу). */
  async archiveMemory(userId: string, id: string): Promise<boolean> {
    const result = await this.prisma.assistantMemory.updateMany({
      where: { id, userId, archivedAt: null },
      data: { archivedAt: new Date() },
    });
    return result.count === 1;
  }
}
