import { PrismaService } from '../../core/database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { ActionBatchRow, ActionRow } from './assistant.repository.types.js';

/**
 * Карточки действий и пачки решений (#916, ADR-0048) — часть единой точки
 * доступа модуля к своим таблицам. Вынесено из `assistant.repository.ts`
 * по I5 (файл > 500 строк): `AssistantRepository` наследует этот класс,
 * DI и вызовы `repo.createAction(...)` не меняются.
 */
export abstract class AssistantActionsRepository {
  constructor(protected readonly prisma: PrismaService) {}

  // ----- Карточки действий (Ф2, ADR-0048) -----

  async createAction(input: {
    runId: string;
    messageId: string | null;
    userId: string;
    toolId: string;
    title: string;
    summary: string;
    fields: unknown;
    consequences: string;
    undoable: boolean;
    automatic: boolean;
    args: unknown;
  }): Promise<ActionRow> {
    const row = await this.prisma.assistantAction.create({ data: actionData(input) });
    return mapAction(row);
  }

  /**
   * Создание карточки с АТОМАРНЫМ лимитом прогона (#916, security-ревью
   * 18.11.2026): count и insert идут под advisory-локом прогона. Параллельные
   * write-вызовы шага (`maxParallelToolCalls`) больше не проскакивают лимит
   * «карточек на прогон» гонкой; `null` — лимит исчерпан.
   */
  async createActionWithinLimit(
    input: {
      runId: string;
      messageId: string | null;
      userId: string;
      toolId: string;
      title: string;
      summary: string;
      fields: unknown;
      consequences: string;
      undoable: boolean;
      automatic: boolean;
      args: unknown;
    },
    max: number,
  ): Promise<ActionRow | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.runId}))`;
      const count = await tx.assistantAction.count({ where: { runId: input.runId } });
      if (count >= max) return null;
      const row = await tx.assistantAction.create({ data: actionData(input) });
      return mapAction(row);
    });
  }

  async findAction(userId: string, id: string): Promise<ActionRow | null> {
    const row = await this.prisma.assistantAction.findFirst({ where: { id, userId } });
    return row ? mapAction(row) : null;
  }

  async countRunActions(runId: string): Promise<number> {
    return this.prisma.assistantAction.count({ where: { runId } });
  }

  /**
   * Атомарный захват карточки под исполнение или отмену (CAS по `state` и опционально `updatedAt`):
   * возвращает новую метку `updatedAt` (токен владения) или `null`, если гонка проиграна.
   */
  async claimAction(
    id: string,
    from: readonly string[],
    to: string,
    options?: { expectedUpdatedAt?: Date; staleBefore?: Date },
  ): Promise<Date | null> {
    const baseMs = options?.expectedUpdatedAt ? options.expectedUpdatedAt.getTime() + 1 : 0;
    const claimStamp = new Date(Math.max(Date.now(), baseMs));
    const where: Prisma.AssistantActionWhereInput = {
      id,
      state: { in: [...from] },
      ...(options?.expectedUpdatedAt ? { updatedAt: options.expectedUpdatedAt } : {}),
      ...(options?.staleBefore && !options?.expectedUpdatedAt
        ? { updatedAt: { lt: options.staleBefore } }
        : {}),
    };
    const result = await this.prisma.assistantAction.updateMany({
      where,
      data: { state: to, updatedAt: claimStamp },
    });
    return result.count === 1 ? claimStamp : null;
  }

  /**
   * Финализация карточки: при передаче `cas` обновляет строку только если она
   * всё ещё удерживается этим захватом (`state` + `updatedAt`), исключая затирание чужого результата.
   */
  async finishAction(
    id: string,
    patch: {
      state: string;
      resultData?: unknown;
      resultPreview?: string | null;
      href?: string | null;
      hrefLabel?: string | null;
      errorCode?: string | null;
      executedAt?: Date | null;
      undoneAt?: Date | null;
    },
    cas?: { expectedState: string; expectedUpdatedAt: Date },
  ): Promise<ActionRow | null> {
    const { resultData, ...rest } = patch;
    const data = {
      ...rest,
      ...(resultData !== undefined ? { resultData: resultData as Prisma.InputJsonValue } : {}),
    };
    if (cas) {
      const updated = await this.prisma.assistantAction.updateMany({
        where: { id, state: cas.expectedState, updatedAt: cas.expectedUpdatedAt },
        data,
      });
      if (updated.count === 0) return null;
    } else {
      await this.prisma.assistantAction.update({ where: { id }, data });
    }
    const row = await this.prisma.assistantAction.findUnique({ where: { id } });
    return row ? mapAction(row) : null;
  }

  /** Отменяет все незавершённые (`proposed`, `failed`) карточки пользователя (при отзыве доступа). */
  async cancelProposedActionsByUser(userId: string): Promise<number> {
    const result = await this.prisma.assistantAction.updateMany({
      where: { userId, state: { in: ['proposed', 'failed'] } },
      data: { state: 'cancelled' },
    });
    return result.count;
  }

  /** Батчевая отмена всех `proposed`/`failed` карточек для группы пользователей (при смене прав роли). */
  async cancelProposedActionsByUsers(userIds: readonly string[]): Promise<number> {
    if (userIds.length === 0) return 0;
    const result = await this.prisma.assistantAction.updateMany({
      where: { userId: { in: [...userIds] }, state: { in: ['proposed', 'failed'] } },
      data: { state: 'cancelled' },
    });
    return result.count;
  }

  /** Карточки сообщения (пачка #916): для «Выполнить все» / «Отменить все». */
  async findActionsByMessage(userId: string, messageId: string): Promise<ActionRow[]> {
    const rows = await this.prisma.assistantAction.findMany({
      where: { messageId, userId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(mapAction);
  }

  // ----- Пачки карточек (#916) -----

  /**
   * Пачка создаётся первым предложением карточки хода; повтор не переоткрывает.
   * `createMany … skipDuplicates` = `INSERT … ON CONFLICT DO NOTHING`: модель
   * может вызвать несколько записей ОДНИМ пакетом (Promise.all), и `upsert`
   * в этой гонке падал на unique(message_id) — прогон с пачкой умирал (#916).
   */
  async ensureActionBatch(input: {
    messageId: string;
    sessionId: string;
    runId: string;
    userId: string;
  }): Promise<void> {
    await this.prisma.assistantActionBatch.createMany({
      data: [input],
      skipDuplicates: true,
    });
  }

  async findActionBatch(userId: string, messageId: string): Promise<ActionBatchRow | null> {
    const row = await this.prisma.assistantActionBatch.findFirst({
      where: { messageId, userId },
    });
    return row ? mapBatch(row) : null;
  }

  /**
   * Атомарный захват автопродолжения: только одна гонка (два последних
   * решения одновременно) получает `true` и запускает прогон.
   */
  async claimBatchContinuation(
    messageId: string,
    userId: string,
    continuationRunId: string,
  ): Promise<boolean> {
    const result = await this.prisma.assistantActionBatch.updateMany({
      where: { messageId, userId, state: 'open' },
      data: { state: 'continued', continuationRunId },
    });
    return result.count === 1;
  }

  /**
   * «Продолжить сейчас»: закрывает пачку одной атомарной операцией и сразу
   * записывает прогон. `false` — пачку уже закрыл другой запрос (повторный
   * клик/новое сообщение): вызывающий перечитывает состояние и решает,
   * вернуть существующий прогон или 409. Два параллельных клика не создают
   * два прогона (I7, #916).
   */
  async claimBatchContinueNow(
    messageId: string,
    userId: string,
    continuationRunId: string,
  ): Promise<boolean> {
    const result = await this.prisma.assistantActionBatch.updateMany({
      where: { messageId, userId, state: 'open' },
      data: { state: 'closed', continuationRunId },
    });
    return result.count === 1;
  }

  /** Новое сообщение сотрудника закрывает открытые пачки ЕГО сессии (#916, п. 4). */
  async closeOpenBatches(sessionId: string, userId: string): Promise<void> {
    await this.prisma.assistantActionBatch.updateMany({
      where: { sessionId, userId, state: 'open' },
      data: { state: 'closed' },
    });
  }

  /** Счётчики карточек пачки владельца: `pending` — ждут решения. */
  async countActionsByMessage(
    messageId: string,
    userId: string,
  ): Promise<{ total: number; pending: number }> {
    const rows = await this.prisma.assistantAction.groupBy({
      by: ['state'],
      where: { messageId, userId },
      _count: { _all: true },
    });
    let total = 0;
    let pending = 0;
    for (const row of rows) {
      const count = row._count._all;
      total += count;
      if (row.state === 'proposed' || row.state === 'executing' || row.state === 'undoing') {
        pending += count;
      }
    }
    return { total, pending };
  }
}

/** Данные вставки карточки: JSONB-поля не допускают `undefined`. */
function actionData(input: {
  runId: string;
  messageId: string | null;
  userId: string;
  toolId: string;
  title: string;
  summary: string;
  fields: unknown;
  consequences: string;
  undoable: boolean;
  automatic: boolean;
  args: unknown;
}): Prisma.AssistantActionUncheckedCreateInput {
  return {
    ...input,
    fields: (input.fields ?? []) as Prisma.InputJsonValue,
    args: (input.args ?? {}) as Prisma.InputJsonValue,
  };
}

/** Строка пачки из Prisma (`ActionBatchRow`). */
export function mapBatch(row: {
  id: string;
  messageId: string;
  sessionId: string;
  runId: string;
  userId: string;
  state: string;
  continuationRunId: string | null;
  createdAt: Date;
  updatedAt: Date;
}): ActionBatchRow {
  return {
    id: row.id,
    messageId: row.messageId,
    sessionId: row.sessionId,
    runId: row.runId,
    userId: row.userId,
    state: row.state,
    continuationRunId: row.continuationRunId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Строка карточки действия из Prisma (форма общая с `ActionRow`). */
export interface ActionDbRow {
  id: string;
  runId: string;
  messageId: string | null;
  userId: string;
  toolId: string;
  title: string;
  summary: string;
  fields: unknown;
  consequences: string;
  undoable: boolean;
  automatic: boolean;
  state: string;
  args: unknown;
  resultData: unknown;
  resultPreview: string | null;
  href: string | null;
  hrefLabel: string | null;
  errorCode: string | null;
  executedAt: Date | null;
  undoneAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function mapAction(row: ActionDbRow): ActionRow {
  return {
    id: row.id,
    runId: row.runId,
    messageId: row.messageId,
    userId: row.userId,
    toolId: row.toolId,
    title: row.title,
    summary: row.summary,
    fields: row.fields,
    consequences: row.consequences,
    undoable: row.undoable,
    automatic: row.automatic,
    state: row.state,
    args: row.args,
    resultData: row.resultData,
    resultPreview: row.resultPreview,
    href: row.href,
    hrefLabel: row.hrefLabel,
    errorCode: row.errorCode,
    executedAt: row.executedAt,
    undoneAt: row.undoneAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
