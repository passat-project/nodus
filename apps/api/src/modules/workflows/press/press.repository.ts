import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

type Round = Awaited<ReturnType<PressRepository['findOpenRound']>>;

/**
 * Хранилище раунда сбора (#434, #463). Раунд принадлежит движку «Процессы»:
 * карточку и видимость записи категории отдаёт хост, настройка кнопки — порт
 * чтения маршрута. Все мутации — в транзакции вызывающего, которая держит
 * блокировку записи (сериализация последних нажатий).
 */
@Injectable()
export class PressRepository {
  constructor(private readonly prisma: PrismaService) {}

  findOpenRound(tx: TransactionClient | undefined, entityKind: string, entityId: string) {
    return (tx ?? this.prisma).pressRound.findFirst({
      where: { entityKind, entityId, completedAt: null, cancelledAt: null },
      include: { entries: { orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
    });
  }

  /** Батч-чтение открытых раундов для страницы записей (убирает N+1 в PERF-01). */
  findOpenRoundsBatch(
    tx: TransactionClient | undefined,
    entityKind: string,
    entityIds: readonly string[],
  ) {
    if (entityIds.length === 0) return Promise.resolve([]);
    return (tx ?? this.prisma).pressRound.findMany({
      where: {
        entityKind,
        entityId: { in: [...entityIds] },
        completedAt: null,
        cancelledAt: null,
      },
      include: { entries: { orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
    });
  }

  /** Последние завершённые раунды с участниками для пачки записей — определяет `pressReturn`
   *  и участие актора `press_participant` на канбане (#1441, #1440). */
  async findLatestCompletedStagesBatch(
    tx: TransactionClient | undefined,
    entityKind: string,
    entityIds: readonly string[],
    actorId?: string,
  ): Promise<Map<string, { stageId: string; actorParticipant: boolean }>> {
    const out = new Map<string, { stageId: string; actorParticipant: boolean }>();
    if (entityIds.length === 0) return out;
    const rows = await (tx ?? this.prisma).pressRound.findMany({
      where: {
        entityKind,
        entityId: { in: [...entityIds] },
        completedAt: { not: null },
        cancelledAt: null,
        entries: { some: {} },
      },
      orderBy: [{ completedAt: 'desc' }, { id: 'desc' }],
      select: {
        entityId: true,
        stageId: true,
        ...(actorId
          ? {
              entries: {
                where: { userId: actorId, state: { in: ['waiting', 'pressed', 'returned'] } },
                select: { id: true },
              },
            }
          : {}),
      },
    });
    for (const row of rows) {
      if (!out.has(row.entityId)) {
        const entries = (row as { entries?: { id: string }[] }).entries;
        out.set(row.entityId, {
          stageId: row.stageId,
          actorParticipant: Array.isArray(entries) && entries.length > 0,
        });
      }
    }
    return out;
  }

  async findOpenRoundId(tx: TransactionClient | undefined, entityKind: string, entityId: string) {
    return (tx ?? this.prisma).pressRound.findFirst({
      where: { entityKind, entityId, completedAt: null, cancelledAt: null },
      select: { id: true, stageId: true },
    });
  }

  /** Открытые раунды с отметкой сотрудника — реакция на деактивацию (#434).
   *  Выбирает только идентификаторы раунда и хоста без тяжёлых `entries`:
   *  актуальные отметки перечитываются под блокировкой хоста в `excludeInTx`. */
  findOpenRoundsForUser(userId: string, tx?: TransactionClient) {
    return (tx ?? this.prisma).pressRound.findMany({
      where: {
        completedAt: null,
        cancelledAt: null,
        entries: { some: { userId, state: { in: ['waiting', 'returned', 'pressed'] } } },
      },
      select: { id: true, entityKind: true, entityId: true },
    });
  }

  findRoundById(tx: TransactionClient, roundId: string) {
    return tx.pressRound.findUnique({
      where: { id: roundId },
      include: { entries: { orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
    });
  }

  /** Последний завершённый раунд (аналитика/CSV после кворума — read-only,
   *  решение владельца 11.11.2026). */
  findLatestCompletedRound(
    tx: TransactionClient | undefined,
    entityKind: string,
    entityId: string,
  ) {
    return (tx ?? this.prisma).pressRound.findFirst({
      where: { entityKind, entityId, completedAt: { not: null } },
      orderBy: [{ completedAt: 'desc' }, { startedAt: 'desc' }],
      include: { entries: { orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
    });
  }

  /** Последний раунд, где у пользователя есть отметка: ответ нажавшему не
   *  должен отдавать чужой раунд следующей стадии (#434, security). */
  findLatestRoundForUser(
    tx: TransactionClient | undefined,
    entityKind: string,
    entityId: string,
    userId: string,
  ) {
    return (tx ?? this.prisma).pressRound.findFirst({
      where: { entityKind, entityId, entries: { some: { userId } } },
      orderBy: [{ startedAt: 'desc' }],
      include: { entries: { orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
    });
  }

  createRound(
    tx: TransactionClient,
    data: {
      entityKind: string;
      entityId: string;
      stageId: string;
      transitionId: string;
      transitionName: string;
      cycle: number;
      config: object;
      form: object;
      entries: {
        userId: string;
        order: number;
        state?: string;
        pressedAt?: Date | null;
        input?: unknown;
        result?: unknown;
        timeEntryId?: string | null;
        returnReason?: string | null;
      }[];
    },
  ) {
    return tx.pressRound.create({
      data: {
        entityKind: data.entityKind,
        entityId: data.entityId,
        stageId: data.stageId,
        transitionId: data.transitionId,
        transitionName: data.transitionName,
        cycle: data.cycle,
        config: data.config,
        form: data.form,
        entries: {
          create: data.entries.map((entry) => ({
            userId: entry.userId,
            order: entry.order,
            ...(entry.state ? { state: entry.state } : {}),
            ...(entry.pressedAt ? { pressedAt: entry.pressedAt } : {}),
            ...(entry.input === undefined
              ? {}
              : {
                  input:
                    entry.input === null ? Prisma.DbNull : (entry.input as Prisma.InputJsonValue),
                }),
            ...(entry.result === undefined
              ? {}
              : {
                  result:
                    entry.result === null ? Prisma.DbNull : (entry.result as Prisma.InputJsonValue),
                }),
            ...(entry.timeEntryId !== undefined ? { timeEntryId: entry.timeEntryId } : {}),
            ...(entry.returnReason !== undefined ? { returnReason: entry.returnReason } : {}),
          })),
        },
      },
      include: { entries: { orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
    });
  }

  findEntry(tx: TransactionClient, roundId: string, userId: string) {
    return tx.pressEntry.findUnique({ where: { roundId_userId: { roundId, userId } } });
  }

  addEntry(tx: TransactionClient, roundId: string, userId: string, order: number) {
    return tx.pressEntry.create({ data: { roundId, userId, order } });
  }

  updateEntry(
    tx: TransactionClient,
    entryId: string,
    data: {
      state?: string;
      pressedAt?: Date | null;
      input?: Prisma.InputJsonValue | null;
      result?: Prisma.InputJsonValue | null;
      timeEntryId?: string | null;
      returnReason?: string | null;
    },
  ) {
    const { input, result, ...rest } = data;
    return tx.pressEntry.update({
      where: { id: entryId },
      data: {
        ...rest,
        ...(input === undefined ? {} : { input: input === null ? Prisma.DbNull : input }),
        ...(result === undefined ? {} : { result: result === null ? Prisma.DbNull : result }),
      },
    });
  }

  completeRound(tx: TransactionClient, roundId: string, at: Date) {
    return tx.pressRound.update({
      where: { id: roundId },
      data: { completedAt: at },
    });
  }

  /** Отмена конкретного раунда сбора по id (DATA-07: когда в раунде не осталось активных участников). */
  cancelRound(tx: TransactionClient, roundId: string, at: Date) {
    return tx.pressRound.update({
      where: { id: roundId },
      data: { cancelledAt: at },
    });
  }

  cancelOpenRound(tx: TransactionClient, entityKind: string, entityId: string, at: Date) {
    return tx.pressRound.updateMany({
      where: { entityKind, entityId, completedAt: null, cancelledAt: null },
      data: { cancelledAt: at },
    });
  }

  /** Записи категории, где у сотрудника есть отметка ОТКРЫТОГО раунда —
   *  ветка видимости карточки и списка «Мои задачи» (аналог решающих, #433):
   *  внешний участник видит запрос, пока идёт сбор. После кворума доступ
   *  определяется обычными ролями (запрос ушёл в следующий статус). */
  async waitingRecordIds(entityKind: string, userId: string, tx?: TransactionClient) {
    const rows = await (tx ?? this.prisma).pressEntry.findMany({
      where: {
        userId,
        state: { in: ['waiting', 'returned', 'pressed', 'withdrawn'] },
        round: { completedAt: null, cancelledAt: null, entityKind },
      },
      select: { round: { select: { entityId: true } } },
    });
    return [...new Set(rows.map((row) => row.round.entityId))];
  }

  async nextCycle(tx: TransactionClient, entityKind: string, entityId: string): Promise<number> {
    const last = await tx.pressRound.findFirst({
      where: { entityKind, entityId },
      orderBy: { cycle: 'desc' },
      select: { cycle: true },
    });
    return (last?.cycle ?? 0) + 1;
  }
}

export type PressRoundRow = NonNullable<Round>;
