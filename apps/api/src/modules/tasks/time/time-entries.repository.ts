import { Injectable } from '@nestjs/common';
import { TASK_EVENTS } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Трудозатраты (`time_entries`, I14): ручные записи и таймер. Идущий таймер —
 * method=timer, ended_at NULL; один на сотрудника — частичный unique в
 * миграции. spentMinutes задачи = сумма закрытых записей (идущий не в счёт).
 */
@Injectable()
export class TimeEntriesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Записи задачи, свежие по дате работы первыми; keyset (date, createdAt, id) DESC (#1374). */
  pageByTask(taskId: string, after: { d?: Date; t: Date; id: string } | undefined, limit: number) {
    return this.prisma.timeEntry.findMany({
      where: {
        taskId,
        ...(after
          ? after.d
            ? {
                OR: [
                  { date: { lt: after.d } },
                  { date: after.d, createdAt: { lt: after.t } },
                  { date: after.d, createdAt: after.t, id: { lt: after.id } },
                ],
              }
            : {
                OR: [{ createdAt: { lt: after.t } }, { createdAt: after.t, id: { lt: after.id } }],
              }
          : {}),
      },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
  }

  findById(id: string) {
    return this.prisma.timeEntry.findUnique({ where: { id } });
  }

  createManual(
    tx: TransactionClient,
    data: {
      taskId: string;
      projectId: string | null;
      userId: string;
      minutes: number;
      date: Date;
      comment: string | null;
    },
  ) {
    return tx.timeEntry.create({ data: { ...data, method: 'manual' } });
  }

  createTimer(
    tx: TransactionClient,
    data: { taskId: string; projectId: string | null; userId: string; date: Date; startedAt: Date },
  ) {
    return tx.timeEntry.create({ data: { ...data, method: 'timer' } });
  }

  async delete(tx: TransactionClient, id: string) {
    return tx.timeEntry.delete({ where: { id } });
  }

  /** Обновляет дату, длительность и комментарий существующей записи времени (#1374). */
  update(
    tx: TransactionClient,
    id: string,
    data: { minutes: number; date: Date; comment: string | null },
  ) {
    return tx.timeEntry.update({ where: { id }, data });
  }

  /**
   * Читает события создания, правки и удаления записей времени задачи из event log (#1374).
   * При передаче `entryId` фильтрует JSONB на уровне БД до `take`, чтобы сторонние события
   * задачи не вытесняли журнал правок конкретной записи.
   */
  findTimeEventsByTask(taskId: string, entryId?: string, limit = 200) {
    return this.prisma.event.findMany({
      where: {
        aggregateType: 'task',
        aggregateId: taskId,
        type: { in: [TASK_EVENTS.TIME_LOGGED, TASK_EVENTS.TIME_UPDATED] },
        ...(entryId ? { payload: { path: ['entryId'], equals: entryId } } : {}),
      },
      select: { id: true, type: true, actorId: true, payload: true, createdAt: true },
      orderBy: { seq: 'desc' },
      take: limit,
    });
  }

  /**
   * Читает события редактирования для указанных записей задачи (для признака `edited`, #1374).
   * Фильтр по `entryIds` на уровне БД исключает пропуск старых записей при большом числе событий.
   */
  findUpdatedTimeEventsByTask(taskId: string, entryIds?: readonly string[]) {
    if (entryIds && entryIds.length === 0) return Promise.resolve([]);
    return this.prisma.event.findMany({
      where: {
        aggregateType: 'task',
        aggregateId: taskId,
        type: TASK_EVENTS.TIME_UPDATED,
        ...(entryIds
          ? { OR: entryIds.map((id) => ({ payload: { path: ['entryId'], equals: id } })) }
          : {}),
      },
      select: { payload: true },
      orderBy: { seq: 'desc' },
      ...(entryIds ? {} : { take: 500 }),
    });
  }

  findByIdInTx(tx: TransactionClient, id: string) {
    return tx.timeEntry.findUnique({ where: { id } });
  }

  /** Идущий таймер сотрудника (внутри tx старта/остановки). Открытый =
   *  незакрытый, состояние paused (#1049) на открытость не влияет. */
  findRunningTimer(userId: string, tx: TransactionClient) {
    return tx.timeEntry.findFirst({ where: { userId, method: 'timer', endedAt: null } });
  }

  /** Идущий таймер с задачей внутри tx (пауза/продолжение, #1049): ссылка
   *  на задачу нужна и событию (number), и ответу RunningTimer. */
  findRunningTimerWithTaskInTx(tx: TransactionClient, userId: string) {
    return tx.timeEntry.findFirst({
      where: { userId, method: 'timer', endedAt: null },
      include: { task: { select: { id: true, number: true, title: true } } },
    });
  }

  /** Идущий таймер с задачей — виджет «таймер идёт» (вне tx). */
  findRunningTimerWithTask(userId: string) {
    return this.prisma.timeEntry.findFirst({
      where: { userId, method: 'timer', endedAt: null },
      include: { task: { select: { id: true, number: true, title: true } } },
    });
  }

  /** Открытые таймеры по конкретной задаче (для проверки доступа после правки задачи). */
  findOpenTimersByTask(taskId: string) {
    return this.prisma.timeEntry.findMany({
      where: { taskId, method: 'timer', endedAt: null },
      select: { taskId: true, userId: true },
    });
  }

  /** Открытые таймеры конкретного сотрудника (для автоостановки при деактивации, #1918). */
  findOpenTimersByUser(userId: string) {
    return this.prisma.timeEntry.findMany({
      where: { userId, method: 'timer', endedAt: null },
      select: { id: true, taskId: true, userId: true },
    });
  }

  /** Открытые таймеры по задачам проекта (опционально ограниченные списком пользователей). */
  findOpenTimersByProject(projectId: string, userIds?: readonly string[]) {
    if (userIds && userIds.length === 0) return Promise.resolve([]);
    return this.prisma.timeEntry.findMany({
      where: {
        method: 'timer',
        endedAt: null,
        task: { projectId },
        ...(userIds ? { userId: { in: [...userIds] } } : {}),
      },
      select: { taskId: true, userId: true },
    });
  }

  /** Пауза (#1049): сегмент досчитан в accumulatedSeconds вызывающим,
   *  paused_at фиксирует момент остановки отсчёта. Опциональная ABA-сверка
   *  `expected` исключает перезапись после промежуточного pause→resume. */
  async pauseTimer(
    tx: TransactionClient,
    id: string,
    pausedAt: Date,
    accumulatedSeconds: number,
    expected?: { startedAt: Date; accumulatedSeconds: number },
  ): Promise<boolean> {
    // Гонка со stop/start другой задачи: закрытую запись паузить нельзя,
    // иначе журнал получит pausedAt уже после endedAt.
    const updated = await tx.timeEntry.updateMany({
      where: {
        id,
        endedAt: null,
        pausedAt: null,
        ...(expected
          ? { startedAt: expected.startedAt, accumulatedSeconds: expected.accumulatedSeconds }
          : {}),
      },
      data: { pausedAt, accumulatedSeconds },
    });
    return updated.count === 1;
  }

  /** Продолжение (#1049): новый рабочий сегмент начинается с startedAt=now,
   *  признак паузы снимается; накопленное прошлых сегментов не трогаем.
   *  Опциональная ABA-сверка `expected` защищает от промежуточного resume→pause. */
  async resumeTimer(
    tx: TransactionClient,
    id: string,
    startedAt: Date,
    expected?: { pausedAt: Date },
  ): Promise<boolean> {
    // Обновляем только живую paused-запись: проигрыш гонки stop не должен
    // перезаписывать startedAt закрытой записи.
    const updated = await tx.timeEntry.updateMany({
      where: {
        id,
        endedAt: null,
        pausedAt: expected ? expected.pausedAt : { not: null },
      },
      data: { pausedAt: null, startedAt },
    });
    return updated.count === 1;
  }

  /** Сериализует операции start/stop/pause/resume таймера одного сотрудника (DATA-04). */
  async lockUserTimer(tx: TransactionClient, userId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nodus:timer:' || ${userId}))`;
  }

  /** Атомарно закрывает открытый таймер (`endedAt IS NULL`); false — уже закрыт гонкой (DATA-04). */
  async closeTimer(
    tx: TransactionClient,
    id: string,
    endedAt: Date,
    minutes: number,
  ): Promise<boolean> {
    // paused_at сбрасывается: закрытая запись не «на паузе» — признак
    // состояния относится только к открытому таймеру (#1049).
    const updated = await tx.timeEntry.updateMany({
      where: { id, endedAt: null },
      data: { endedAt, minutes, pausedAt: null },
    });
    return updated.count === 1;
  }

  /** Берёт `FOR UPDATE` блокировку строки задачи для сериализации мутаций трудозатрат (#1374). */
  async lockTask(tx: TransactionClient, taskId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${taskId}::uuid FOR UPDATE`;
  }

  /** Пересчёт spentMinutes задачи под `FOR UPDATE` строки задачи — исключает потерю минут (DATA-04). */
  async recalcSpentMinutes(tx: TransactionClient, taskId: string) {
    await this.lockTask(tx, taskId);
    const agg = await tx.timeEntry.aggregate({
      where: { taskId, NOT: { method: 'timer', endedAt: null } },
      _sum: { minutes: true },
    });
    return tx.task.update({
      where: { id: taskId },
      data: { spentMinutes: agg._sum.minutes ?? 0 },
      include: { participants: true },
    });
  }

  /** Сумма минут закрытых и ручных записей сотрудника за календарный день (индекс `[userId, date]`, #1974). */
  async sumClosedMinutesForUserOnDate(
    userId: string,
    date: Date,
    tx?: TransactionClient,
  ): Promise<number> {
    const client = tx ?? this.prisma;
    const agg = await client.timeEntry.aggregate({
      where: {
        userId,
        date,
        NOT: { method: 'timer', endedAt: null },
      },
      _sum: { minutes: true },
    });
    return agg._sum.minutes ?? 0;
  }

  /**
   * Агрегация закрытых и ручных трудозатрат сотрудника за период по видимым задачам (#1855).
   * Учитывает `taskWhere` (`visibleTasksWhere(viewer, 'all')`) на уровне БД.
   */
  async summarizeVisibleByUser(params: {
    userId: string;
    from: Date;
    to: Date;
    projectId?: string;
    hiddenProjectIds: readonly string[];
    taskWhere: Record<string, unknown>;
    limit: number;
  }) {
    if (params.projectId && params.hiddenProjectIds.includes(params.projectId)) {
      return { totalMinutes: 0, totalEntries: 0, tasksCount: 0, byTask: [] };
    }
    const grouped = await this.prisma.timeEntry.groupBy({
      by: ['taskId'],
      where: {
        userId: params.userId,
        date: { gte: params.from, lte: params.to },
        taskId: { not: null },
        NOT: { method: 'timer', endedAt: null },
        task: {
          AND: [params.taskWhere, ...(params.projectId ? [{ projectId: params.projectId }] : [])],
        },
      },
      _sum: { minutes: true },
      _count: { _all: true },
      orderBy: [{ _sum: { minutes: 'desc' } }, { taskId: 'asc' }],
    });
    if (grouped.length === 0)
      return { totalMinutes: 0, totalEntries: 0, tasksCount: 0, byTask: [] };
    let totalMinutes = 0;
    let totalEntries = 0;
    for (const row of grouped) {
      totalMinutes += row._sum.minutes ?? 0;
      totalEntries += row._count._all;
    }
    const top = grouped
      .slice(0, params.limit)
      .filter((row): row is typeof row & { taskId: string } => row.taskId !== null);
    const taskRows = await this.prisma.task.findMany({
      where: { id: { in: top.map((row) => row.taskId) } },
      select: { id: true, number: true, title: true, projectId: true },
    });
    const byId = new Map(taskRows.map((row) => [row.id, row]));
    const hiddenSet = new Set(params.hiddenProjectIds);
    const byTask = top.flatMap((row) => {
      const task = byId.get(row.taskId);
      if (!task) return [];
      const projectHidden = task.projectId !== null && hiddenSet.has(task.projectId);
      return [
        {
          taskId: task.id,
          number: task.number,
          title: task.title,
          projectId: projectHidden ? null : task.projectId,
          projectName: null as string | null,
          minutes: row._sum.minutes ?? 0,
          entriesCount: row._count._all,
        },
      ];
    });
    return { totalMinutes, totalEntries, tasksCount: grouped.length, byTask };
  }
}
