/* eslint-disable nodus-internal/max-lines-warn -- единая точка доступа модуля к своим таблицам (#893): сессии, сообщения, прогоны, события и вызовы инструментов живут вместе — разрез по агрегатам разорвал бы транзакционную картину модуля */
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

/**
 * Единственная точка доступа модуля assistant к своим таблицам (patterns.md:
 * Prisma только в repository). Чужих таблиц не читает (I3/I6): содержимое
 * диалогов — собственные данные модуля, доменные сущности приходят только
 * через API-инструменты.
 */

import {
  type ActionBatchRow,
  type ActionRow,
  type ActionSummaryRow,
  type ContextCheckpointRow,
  type EventRow,
  type HistoryMessageRow,
  type MemoryRow,
  type MessageNoteRow,
  type MessageRow,
  type RunRow,
  type SessionRow,
  type ToolCallRow,
} from './assistant.repository.types.js';
import { AssistantEventsRepository } from './assistant-events.repository.js';
import { mapMessage, mapRun } from './assistant.repository.mappers.js';

export type {
  ActionBatchRow,
  ActionRow,
  ActionSummaryRow,
  ContextCheckpointRow,
  EventRow,
  HistoryMessageRow,
  MemoryRow,
  MessageNoteRow,
  MessageRow,
  RunRow,
  SessionRow,
  ToolCallRow,
};

const MESSAGE_INCLUDE = {
  // Порядок хода работы: шаг прогона, внутри шага — порядок вызова (#1422).
  toolCalls: { orderBy: [{ step: 'asc' }, { seq: 'asc' }] },
  actions: { orderBy: { createdAt: 'asc' } },
  run: { select: { status: true, startedAt: true, finishedAt: true } },
  actionBatch: { select: { state: true } },
} satisfies Prisma.AssistantMessageInclude;

@Injectable()
export class AssistantRepository extends AssistantEventsRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  // ----- Сессии -----

  async listSessions(userId: string, limit: number): Promise<SessionRow[]> {
    const rows = await this.prisma.assistantSession.findMany({
      where: { userId, archivedAt: null },
      orderBy: [{ lastMessageAt: 'desc' }, { createdAt: 'desc' }],
      take: limit,
      include: { _count: { select: { messages: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      title: row.title,
      archivedAt: row.archivedAt,
      lastMessageAt: row.lastMessageAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      messageCount: row._count.messages,
    }));
  }

  async findSession(userId: string, id: string): Promise<SessionRow | null> {
    const row = await this.prisma.assistantSession.findFirst({
      where: { id, userId },
      include: { _count: { select: { messages: true } } },
    });
    if (!row) return null;
    return {
      id: row.id,
      userId: row.userId,
      title: row.title,
      archivedAt: row.archivedAt,
      lastMessageAt: row.lastMessageAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      messageCount: row._count.messages,
    };
  }

  async createSession(userId: string, title: string): Promise<SessionRow> {
    const row = await this.prisma.assistantSession.create({
      data: { userId, title },
      include: { _count: { select: { messages: true } } },
    });
    return {
      id: row.id,
      userId: row.userId,
      title: row.title,
      archivedAt: row.archivedAt,
      lastMessageAt: row.lastMessageAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      messageCount: row._count.messages,
    };
  }

  async updateSession(
    userId: string,
    id: string,
    patch: { title?: string; archived?: boolean },
  ): Promise<SessionRow | null> {
    const existing = await this.findSession(userId, id);
    if (!existing) return null;
    await this.prisma.assistantSession.update({
      where: { id },
      data: {
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.archived !== undefined ? { archivedAt: patch.archived ? new Date() : null } : {}),
      },
    });
    return this.findSession(userId, id);
  }

  async touchSession(id: string, lastMessageAt: Date, title?: string): Promise<void> {
    await this.prisma.assistantSession.update({
      where: { id },
      data: { lastMessageAt, ...(title ? { title } : {}) },
    });
  }

  /** Удалить диалог владельца; сообщения/прогоны/события/вызовы — каскадом. */
  async deleteSession(userId: string, id: string): Promise<boolean> {
    const existing = await this.findSession(userId, id);
    if (!existing) return false;
    await this.prisma.assistantSession.delete({ where: { id } });
    return true;
  }

  // ----- Сообщения -----

  /** Последние `limit` сообщений в хронологическом порядке для ленты. */
  async listMessages(sessionId: string, limit: number): Promise<MessageRow[]> {
    const rows = await this.prisma.assistantMessage.findMany({
      where: { sessionId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      include: MESSAGE_INCLUDE,
    });
    return rows.map(mapMessage).reverse();
  }

  /**
   * Узкий срез истории для промпта/сжатия (#1489): страницы по 200 строк без
   * тяжёлых `toolCalls`/`notes`/`reasoning`, только id/role/text/errorCode/
   * createdAt и summary-поля карточек действий. Диапазон от чекпоинта передаёт
   * сервис сжатия, чтобы не читать всю сессию целиком.
   */
  async listHistoryMessages(
    sessionId: string,
    options: { excludeId?: string; createdAt?: { gte?: Date; gt?: Date } } = {},
  ): Promise<HistoryMessageRow[]> {
    const pageSize = 200;
    const rows: HistoryMessageRow[] = [];
    for (let skip = 0; ; skip += pageSize) {
      const page = await this.prisma.assistantMessage.findMany({
        where: {
          sessionId,
          ...(options.excludeId ? { id: { not: options.excludeId } } : {}),
          ...(options.createdAt ? { createdAt: options.createdAt } : {}),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip,
        take: pageSize,
        select: {
          id: true,
          sessionId: true,
          runId: true,
          role: true,
          text: true,
          errorCode: true,
          createdAt: true,
          actions: {
            orderBy: { createdAt: 'asc' },
            select: {
              summary: true,
              title: true,
              state: true,
              resultPreview: true,
              errorCode: true,
            },
          },
        },
      });
      rows.push(...page);
      if (page.length < pageSize) break;
    }
    return rows;
  }

  async findMessageTime(sessionId: string, id: string): Promise<Date | null> {
    const row = await this.prisma.assistantMessage.findFirst({
      where: { id, sessionId },
      select: { createdAt: true },
    });
    return row?.createdAt ?? null;
  }

  async createMessage(input: {
    sessionId: string;
    runId: string;
    role: 'user' | 'assistant';
    text?: string;
  }): Promise<MessageRow> {
    const row = await this.prisma.assistantMessage.create({
      data: {
        sessionId: input.sessionId,
        runId: input.runId,
        role: input.role,
        text: input.text ?? '',
      },
      include: MESSAGE_INCLUDE,
    });
    return mapMessage(row);
  }

  /**
   * Финал сообщения. `notes` — итоговые реплики хода работы; не переданы
   * (сбой/отмена прогона) — остаются сохранённые по ходу шагов.
   */
  async finishMessage(
    id: string,
    patch: {
      text: string;
      reasoning: string | null;
      errorCode: string | null;
      notes?: readonly MessageNoteRow[];
    },
  ): Promise<void> {
    await this.prisma.assistantMessage.update({
      where: { id },
      data: {
        text: patch.text,
        reasoning: patch.reasoning,
        errorCode: patch.errorCode,
        ...(patch.notes ? { notes: patch.notes as unknown as Prisma.InputJsonValue } : {}),
      },
    });
  }

  /** Реплики хода работы на текущий шаг (#1422): прогон оборвётся — ход уже в БД. */
  async saveMessageNotes(id: string, notes: readonly MessageNoteRow[]): Promise<void> {
    await this.prisma.assistantMessage.update({
      where: { id },
      data: { notes: notes as unknown as Prisma.InputJsonValue },
    });
  }

  // ----- Прогоны -----

  async createRun(input: {
    id: string;
    sessionId: string;
    userId: string;
    providerId: string | null;
    modelId: string | null;
    autoExecute?: boolean;
    continuationOfMessageId?: string | null;
  }): Promise<void> {
    await this.prisma.assistantRun.create({ data: input });
  }

  /** Убрать созданный прогон гонки (пачку уже продолжил другой запрос). */
  async deleteRun(id: string): Promise<void> {
    await this.prisma.assistantRun.deleteMany({ where: { id, status: 'queued' } });
  }

  /**
   * «Стоп» останавливает и зарезервированное продолжение пачки: прогон
   * закрывается, пачка возвращается в `open` — решение остаётся за
   * сотрудником («Продолжить сейчас» после остановки ответа).
   */
  async cancelQueuedRuns(sessionId: string): Promise<number> {
    const ids = await this.queuedRunIds({ sessionId });
    return this.releaseQueuedRuns(ids, 'cancelled', 'cancelled', 'Прогон остановлен сотрудником');
  }

  /** Отмена одного зарезервированного прогона (кнопкой «Стоп» по нему). */
  async cancelQueuedRun(runId: string): Promise<boolean> {
    const ids = await this.queuedRunIds({ id: runId });
    return (
      (await this.releaseQueuedRuns(
        ids,
        'cancelled',
        'cancelled',
        'Прогон остановлен сотрудником',
      )) > 0
    );
  }

  /**
   * Перезапуск API: отложенное продолжение жило в памяти процесса и не
   * переживает рестарт (окно — до конца печати исходного ответа). Прогон
   * закрывается `failed` (`interrupted`), пачка возвращается в `open`,
   * чтобы «Продолжить сейчас» работал, а не вёл в мёртвый прогон.
   */
  async recoverQueuedRuns(): Promise<number> {
    const ids = await this.queuedRunIds({});
    return this.releaseQueuedRuns(
      ids,
      'failed',
      'interrupted',
      'Прогон прерван перезапуском сервера',
    );
  }

  /** Восстановление зависших `running`-прогонов, вызовов и сообщений ассистента после рестарта API. */
  async recoverRunningRuns(): Promise<number> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const stuck = await tx.assistantRun.findMany({
        where: { status: 'running' },
        select: { id: true },
      });
      if (stuck.length === 0) return 0;
      const runIds = stuck.map((row) => row.id);
      const runs = await tx.assistantRun.updateMany({
        where: { id: { in: runIds }, status: 'running' },
        data: {
          status: 'failed',
          finishedAt: now,
          errorCode: 'interrupted',
          errorMessage: 'Прогон прерван перезапуском сервера',
        },
      });
      await tx.assistantToolCall.updateMany({
        where: { runId: { in: runIds }, status: 'running' },
        data: { status: 'error', errorCode: 'interrupted' },
      });
      await tx.assistantMessage.updateMany({
        where: { runId: { in: runIds }, role: 'assistant', errorCode: null },
        data: { errorCode: 'interrupted' },
      });
      return runs.count;
    });
  }

  /** Атомарная отмена нетерминального прогона (`queued`/`running`): не затирает уже завершённый статус. */
  async cancelNonTerminalRun(id: string): Promise<boolean> {
    const result = await this.prisma.assistantRun.updateMany({
      where: { id, status: { in: ['queued', 'running'] } },
      data: {
        status: 'cancelled',
        finishedAt: new Date(),
        errorCode: 'cancelled',
        errorMessage: 'Прогон остановлен сотрудником',
      },
    });
    return result.count === 1;
  }

  /** Атомарная финализация прогона только из активного статуса (`queued`/`running`). */
  async finishRunIfActive(
    id: string,
    patch: {
      status: string;
      finishedAt: Date;
      inputTokens?: number | null;
      outputTokens?: number | null;
      errorCode?: string | null;
      errorMessage?: string | null;
    },
  ): Promise<boolean> {
    const result = await this.prisma.assistantRun.updateMany({
      where: { id, status: { in: ['queued', 'running'] } },
      data: patch,
    });
    return result.count === 1;
  }

  /** Атомарное создание диалога с проверкой лимита активных сессий под advisory-локом пользователя. */
  async createSessionWithinLimit(
    userId: string,
    title: string,
    max: number,
  ): Promise<SessionRow | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`assistant_sessions:${userId}`}))`;
      const count = await tx.assistantSession.count({
        where: { userId, archivedAt: null },
      });
      if (count >= max) return null;
      const row = await tx.assistantSession.create({
        data: { userId, title },
        include: { _count: { select: { messages: true } } },
      });
      return {
        id: row.id,
        userId: row.userId,
        title: row.title,
        archivedAt: row.archivedAt,
        lastMessageAt: row.lastMessageAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        messageCount: row._count.messages,
      };
    });
  }

  /** Атомарный перевод `queued → running`: возвращает `false`, если прогон уже отменён/завершён. */
  async claimQueuedRunToRunning(
    id: string,
    patch: {
      startedAt: Date;
      providerId: string | null;
      modelId: string | null;
      continuationOfMessageId: string | null;
    },
  ): Promise<boolean> {
    const result = await this.prisma.assistantRun.updateMany({
      where: { id, status: 'queued' },
      data: {
        status: 'running',
        startedAt: patch.startedAt,
        providerId: patch.providerId,
        modelId: patch.modelId,
        continuationOfMessageId: patch.continuationOfMessageId,
      },
    });
    return result.count === 1;
  }

  /** Количество неархивных диалогов пользователя (для защиты от неконтролируемого создания сессий). */
  async countActiveSessions(userId: string): Promise<number> {
    return this.prisma.assistantSession.count({
      where: { userId, archivedAt: null },
    });
  }

  /** `queued` — только зарезервированные продолжения (#916): других нет. */
  private async queuedRunIds(where: { id?: string; sessionId?: string }): Promise<string[]> {
    const rows = await this.prisma.assistantRun.findMany({
      where: { ...where, status: 'queued' },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  private async releaseQueuedRuns(
    ids: readonly string[],
    status: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<number> {
    if (ids.length === 0) return 0;
    const [runs] = await this.prisma.$transaction([
      this.prisma.assistantRun.updateMany({
        where: { id: { in: [...ids] }, status: 'queued' },
        data: { status, finishedAt: new Date(), errorCode, errorMessage },
      }),
      this.prisma.assistantActionBatch.updateMany({
        where: { continuationRunId: { in: [...ids] }, state: { in: ['continued', 'closed'] } },
        data: { state: 'open', continuationRunId: null },
      }),
    ]);
    return runs.count;
  }

  async findRun(userId: string, id: string): Promise<RunRow | null> {
    const row = await this.prisma.assistantRun.findFirst({ where: { id, userId } });
    return row ? mapRun(row) : null;
  }

  async findRunById(id: string): Promise<RunRow | null> {
    const row = await this.prisma.assistantRun.findUnique({ where: { id } });
    return row ? mapRun(row) : null;
  }

  async updateRun(
    id: string,
    patch: {
      status?: string;
      startedAt?: Date;
      finishedAt?: Date;
      inputTokens?: number | null;
      outputTokens?: number | null;
      cachedInputTokens?: number | null;
      contextTokens?: number | null;
      errorCode?: string | null;
      errorMessage?: string | null;
      providerId?: string | null;
      modelId?: string | null;
      continuationOfMessageId?: string | null;
    },
  ): Promise<void> {
    await this.prisma.assistantRun.update({ where: { id }, data: patch });
  }
}
