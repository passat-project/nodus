import { Inject, Injectable, Optional } from '@nestjs/common';
import { statesOfPhase } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { computeStageKeyAt } from './task-stage-order.helper.js';
import {
  queryChildrenWithParticipants,
  queryParentAudienceIds,
  stopTaskRunningTimers,
  syncTaskTimeEntriesProject,
} from './task-tree-audience.helper.js';
import {
  findLiveTaskDescendants,
  lockTasksMany,
  type LiveTaskDescendantRow,
} from './tasks-tree.queries.js';
import { taskListInclude } from './task-row.js';
export type { NewTaskData, TaskFieldsPatch, TaskStageMove } from './task-write.types.js';
import type { NewTaskData, TaskFieldsPatch, TaskStageMove } from './task-write.types.js';

/** Параллельное «В задачу» по тому же сообщению проиграло частичному unique
 *  `tasks_source_dedup_key` (P2002): победитель уже создал задачу — сервис
 *  дочитывает её вне упавшей транзакции. */
export class DuplicateTaskSourceError extends Error {
  constructor() {
    super('Task for this source already exists');
    this.name = 'DuplicateTaskSourceError';
  }
}

/**
 * Таблица `tasks`: записи, блокировки и чтения внутри транзакций сервисов
 * (чтения фидов/детали/ветки — TasksQueryRepository). Файл длиннее 200
 * строк осознанно: единая точка доступа к строке задачи (локи, денормализации
 * spent/checklist/comments, мягкое удаление) — дробление развело бы инварианты
 * одной строки по файлам.
 */
@Injectable()
export class TasksRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  findOne(where: Prisma.TaskWhereInput, viewerId: string, tx?: TransactionClient) {
    return (tx ?? this.prisma).task.findFirst({ where, include: taskListInclude(viewerId) });
  }

  /** Строка задачи в форме DTO списка (после записи — внутри или вне tx). */
  findListRow(id: string, viewerId: string, tx?: TransactionClient) {
    return (tx ?? this.prisma).task.findUniqueOrThrow({
      where: { id },
      include: taskListInclude(viewerId),
    });
  }

  /** Задача с участниками (роли актора, аудитория событий, держатели плана). */
  findWithParticipants(id: string, tx: TransactionClient) {
    return tx.task.findUniqueOrThrow({ where: { id }, include: { participants: true } });
  }

  /** Батч-чтение задач с участниками для страницы канбана/списка (PERF-01). */
  findManyWithParticipants(ids: readonly string[], tx: TransactionClient) {
    if (ids.length === 0) return Promise.resolve([]);
    return tx.task.findMany({
      where: { id: { in: [...ids] } },
      include: { participants: true },
    });
  }

  /** Запись сбора отметок (#463): строка задачи или null, если её нет
   *  (хост категории читает без исключения — раунд мог остаться от удалённой). */
  findPressRecord(id: string, tx: TransactionClient) {
    return tx.task.findUnique({ where: { id }, include: { participants: true } });
  }

  /** Живая задача с составом (для событий по чужому триггеру); удалённая — null. */
  findLiveRoster(id: string, tx: TransactionClient) {
    return tx.task.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, number: true, creatorId: true, assigneeId: true, participants: true },
    });
  }

  /** Блокировка строки задачи на время транзакции (сериализация переходов). */
  async lock(tx: TransactionClient, taskId: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM tasks WHERE id = ${taskId}::uuid FOR UPDATE`;
  }

  /** Живые задачи маршрута в указанных стадиях — старт сбора после публикации. */
  async liveIdsInStages(workflowId: string, stageIds: readonly string[]): Promise<string[]> {
    if (stageIds.length === 0) return [];
    const rows = await this.prisma.task.findMany({
      where: {
        workflowId,
        stageId: { in: [...stageIds] },
        deletedAt: null,
      },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** Дедуп «В задачу»: живая задача постановщика по сообщению чата. */
  async findLiveIdBySource(creatorId: string, messageId: string): Promise<string | null> {
    const found = await this.prisma.task.findFirst({
      where: { source: 'chat_message', sourceId: messageId, creatorId, deletedAt: null },
      select: { id: true },
    });
    return found?.id ?? null;
  }

  async create(data: NewTaskData, tx: TransactionClient) {
    const { participants, customFields, fieldLocks, ...task } = data;
    try {
      return await tx.task.create({
        data: {
          ...task,
          // JSONB-колонка: значения уже проверены портом реестра (#431).
          customFields: (customFields ?? {}) as Prisma.InputJsonValue,
          // Замки окна создания (#496, Р4): карта собрана контрактом.
          fieldLocks: (fieldLocks ?? {}) as Prisma.InputJsonValue,
          participants: { create: participants },
        },
      });
    } catch (error) {
      if (task.sourceId && (error as { code?: string }).code === 'P2002') {
        throw new DuplicateTaskSourceError();
      }
      throw error;
    }
  }

  async updateFields(tx: TransactionClient, id: string, patch: TaskFieldsPatch): Promise<void> {
    const { customFields, fieldLocks, ...rest } = patch;
    await tx.task.update({
      where: { id },
      data: {
        ...rest,
        ...(customFields === undefined
          ? {}
          : { customFields: customFields as Prisma.InputJsonValue }),
        ...(fieldLocks === undefined ? {} : { fieldLocks: fieldLocks as Prisma.InputJsonValue }),
      },
    });
  }

  /** Текущий родитель (свежий, под блокировкой вызывающего). */
  async parentIdOf(tx: TransactionClient, id: string): Promise<string | null> {
    const row = await tx.task.findUniqueOrThrow({ where: { id }, select: { parentId: true } });
    return row.parentId;
  }

  async stageIdOf(tx: TransactionClient, id: string): Promise<string> {
    const row = await tx.task.findUniqueOrThrow({ where: { id }, select: { stageId: true } });
    return row.stageId;
  }

  async numberOf(tx: TransactionClient, id: string): Promise<number> {
    const row = await tx.task.findUniqueOrThrow({ where: { id }, select: { number: true } });
    return row.number;
  }

  /** Живые задачи стадии пачкой keyset (перенос публикации, идемпотентный повтор, #1454). */
  idsByStage(stageId: string, take: number) {
    return this.prisma.task.findMany({
      where: { stageId, deletedAt: null },
      orderBy: { id: 'asc' },
      take,
      select: { id: true },
    });
  }

  /** Живые задачи стадии с чужим системным состоянием (смена группы, пачка, #1454). */
  idsToRestate(stageId: string, systemState: string, take: number) {
    return this.prisma.task.findMany({
      where: { stageId, systemState: { not: systemState }, deletedAt: null },
      orderBy: { id: 'asc' },
      take,
      select: { id: true },
    });
  }

  /** Счётчики задач по стадиям (диалог публикации, мета списка типов). */
  async countByStages(
    stageIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<{ stageId: string; count: number }[]> {
    const rows = await (tx ?? this.prisma).task.groupBy({
      by: ['stageId'],
      where: { stageId: { in: [...stageIds] }, deletedAt: null },
      _count: { _all: true },
    });
    return rows.map((row) => ({ stageId: row.stageId, count: row._count._all }));
  }

  async setStageOrder(tx: TransactionClient, id: string, stageOrder: string): Promise<void> {
    await tx.task.update({ where: { id }, data: { stageOrder } });
  }

  async moveToStage(tx: TransactionClient, id: string, move: TaskStageMove): Promise<void> {
    await tx.task.update({ where: { id }, data: move });
  }

  /** Смена типа задачи и её маршрута (#378; стадия — отдельно StageMover). */
  async setType(
    tx: TransactionClient,
    id: string,
    type: { typeId: string; workflowId: string },
  ): Promise<void> {
    await tx.task.update({ where: { id }, data: type });
  }

  /** Пересчёт состояния без смены стадии (стадия сменила группу, #378). */
  async setState(
    tx: TransactionClient,
    id: string,
    state: Omit<TaskStageMove, 'stageId' | 'stageOrder'>,
  ): Promise<void> {
    await tx.task.update({ where: { id }, data: state });
  }

  /** Отметка «задача изменилась» (updatedAt) без правки полей. */
  async touch(tx: TransactionClient, id: string): Promise<void> {
    await tx.task.update({ where: { id }, data: { updatedAt: new Date() } });
  }

  async setCommentsCount(tx: TransactionClient, id: string, commentsCount: number): Promise<void> {
    await tx.task.update({ where: { id }, data: { commentsCount } });
  }

  async softDelete(tx: TransactionClient, id: string, at: Date): Promise<void> {
    await tx.task.update({ where: { id }, data: { deletedAt: at } });
  }

  async reparentChildren(
    tx: TransactionClient,
    parentId: string,
    newParentId: string | null,
  ): Promise<void> {
    await tx.task.updateMany({ where: { parentId }, data: { parentId: newParentId } });
  }

  /** Живые прямые подзадачи с участниками — для эмиссии `task.updated` при удалении родителя (#1452). */
  findChildrenWithParticipants(tx: TransactionClient, parentId: string) {
    return queryChildrenWithParticipants(tx, parentId);
  }

  /** Участники живой родительской задачи для обезличенного WS-сигнала родителя (#1452). */
  parentAudienceIds(tx: TransactionClient, parentId: string | null | undefined): Promise<string[]> {
    return queryParentAudienceIds(tx, parentId, this.projects);
  }

  /** Переносит `time_entries.project_id` вслед за задачей (#1454). */
  syncTimeEntriesProject(tx: TransactionClient, taskId: string, projectId: string | null) {
    return syncTaskTimeEntriesProject(tx, taskId, projectId);
  }

  /** Останавливает открытые таймеры на удаляемой задаче (#1454). */
  stopRunningTimersForTask(tx: TransactionClient, taskId: string, now: Date) {
    return stopTaskRunningTimers(tx, taskId, now);
  }

  /** Ближайший ЖИВОЙ предок задачи (мягко удалённые звенья пропускаются);
   *  нет — null. Глубина-предохранитель от испорченного дерева. */
  async liveAncestorId(tx: TransactionClient, taskId: string): Promise<string | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      WITH RECURSIVE up AS (
        SELECT p.id, p.parent_id, p.deleted_at, 1 AS depth
          FROM tasks t JOIN tasks p ON p.id = t.parent_id WHERE t.id = ${taskId}::uuid
        UNION ALL
        SELECT p.id, p.parent_id, p.deleted_at, up.depth + 1
          FROM tasks p JOIN up ON p.id = up.parent_id
          WHERE up.deleted_at IS NOT NULL AND up.depth < 1000
      ) SELECT id FROM up WHERE deleted_at IS NULL ORDER BY depth LIMIT 1`);
    return rows[0]?.id ?? null;
  }

  /** Просроченные живые задачи фазы open без уведомления (частичный индекс
   *  tasks_overdue_scan_idx), старейший срок первым. Сданная работа
   *  («Утверждение») и итог не просрочены (ADR-0020, дополнение 2). */
  findOverdueToNotify(tx: TransactionClient, now: Date, limit: number) {
    return tx.task.findMany({
      where: {
        deletedAt: null,
        overdueNotifiedAt: null,
        deadline: { lt: now },
        systemState: { in: statesOfPhase('open') },
      },
      include: { participants: true },
      orderBy: [{ deadline: 'asc' }, { id: 'asc' }],
      take: limit,
    });
  }

  async markOverdueNotified(tx: TransactionClient, id: string, at: Date): Promise<void> {
    await tx.task.update({ where: { id }, data: { overdueNotifiedAt: at } });
  }

  /** Атомарный захват задачи на отправку `task.overdue` (#1676):
   *  исключает TOCTOU между выборкой и чанками записи (перенос срока, смена
   *  ответственного, сдача «На утверждении» или перекрытие проходов). */
  async claimOverdueNotified(
    tx: TransactionClient,
    task: { id: string; deadline: Date | null; assigneeId: string },
    at: Date,
  ): Promise<boolean> {
    if (!task.deadline) return false;
    const res = await tx.task.updateMany({
      where: {
        id: task.id,
        deletedAt: null,
        overdueNotifiedAt: null,
        deadline: task.deadline,
        assigneeId: task.assigneeId,
        systemState: { in: statesOfPhase('open') },
      },
      data: { overdueNotifiedAt: at },
    });
    return res.count === 1;
  }

  /** Перечитывает актуальные строки с участниками внутри транзакции чанка сканера (#1676):
   *  гарантирует свежие `projectId`, `creatorId`, `title` и `participants` после `claim*`. */
  findByIdsWithParticipants(tx: TransactionClient, ids: readonly string[]) {
    if (ids.length === 0) return Promise.resolve([]);
    return tx.task.findMany({
      where: { id: { in: [...ids] }, deletedAt: null },
      include: { participants: true },
    });
  }

  /** Живые открытые задачи фазы open со сроком в окне `(now, soonEnd]` без
   *  напоминания «скоро срок» (частичный индекс `tasks_deadline_soon_scan_idx`, #1676). */
  findDeadlineSoonToNotify(tx: TransactionClient, now: Date, soonEnd: Date, limit: number) {
    return tx.task.findMany({
      where: {
        deletedAt: null,
        deadlineSoonNotifiedAt: null,
        overdueNotifiedAt: null,
        deadline: { gt: now, lte: soonEnd },
        systemState: { in: statesOfPhase('open') },
      },
      include: { participants: true },
      orderBy: [{ deadline: 'asc' }, { id: 'asc' }],
      take: limit,
    });
  }

  /** Атомарный захват задачи на отправку `task.deadline_soon` (#1676):
   *  исключает TOCTOU при параллельном переносе срока, смене ответственного,
   *  сдаче «На утверждении» или перекрытии двух проходов сканера. */
  async claimDeadlineSoonNotified(
    tx: TransactionClient,
    task: { id: string; deadline: Date | null; assigneeId: string },
    at: Date,
  ): Promise<boolean> {
    if (!task.deadline) return false;
    const res = await tx.task.updateMany({
      where: {
        id: task.id,
        deletedAt: null,
        deadlineSoonNotifiedAt: null,
        overdueNotifiedAt: null,
        deadline: task.deadline,
        assigneeId: task.assigneeId,
        systemState: { in: statesOfPhase('open') },
      },
      data: { deadlineSoonNotifiedAt: at },
    });
    return res.count === 1;
  }

  /** Ключ порядка для позиции index в колонке глобальной оси (без самой задачи, #1448). */
  stageKeyAt(
    tx: TransactionClient,
    stageId: string,
    index: number | undefined,
    exceptId?: string,
  ): Promise<string> {
    return computeStageKeyAt(tx, stageId, index, exceptId);
  }

  /** Глобальная очередь смен родителя (pg_advisory_xact_lock до конца tx). */
  async lockTree(tx: TransactionClient): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nodus:tasks:tree'))`;
  }

  /** Предок ли candidate задачи taskId (защита от цикла родителя). */
  async isDescendant(
    tx: TransactionClient,
    ancestorId: string,
    candidateId: string,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      WITH RECURSIVE sub AS (
        SELECT id FROM tasks WHERE parent_id = ${ancestorId}::uuid
        UNION SELECT t.id FROM tasks t JOIN sub ON t.parent_id = sub.id
      ) SELECT id FROM sub WHERE id = ${candidateId}::uuid LIMIT 1`);
    return rows.length > 0;
  }

  /** Все живые потомки задачи в порядке `id ASC` (для каскадного переноса в папку, #557). */
  findLiveDescendants(tx: TransactionClient, rootId: string): Promise<LiveTaskDescendantRow[]> {
    return findLiveTaskDescendants(tx, rootId);
  }

  /** Блокирует набор задач `FOR UPDATE` в каноническом порядке `id ASC` (защита от дедлоков). */
  lockMany(tx: TransactionClient, ids: readonly string[]): Promise<void> {
    return lockTasksMany(tx, ids);
  }

  /** Массово обновляет папку `node_id` у набора подзадач (каскад переноса, #557). */
  async updateNodesBulk(
    tx: TransactionClient,
    ids: readonly string[],
    nodeId: string | null,
  ): Promise<void> {
    if (ids.length === 0) return;
    await tx.task.updateMany({ where: { id: { in: [...ids] } }, data: { nodeId } });
  }

  /** Своё время задачи + всех ЖИВЫХ подзадач на любую глубину (#463): один
   *  рекурсивный CTE на пачку корней, суммы — по возвращённым строкам (без
   *  N+1 на задачу). Мягко удалённые подзадачи в сумму не входят; `UNION`
   *  (не `ALL`) защищает от зацикленного дерева. */
  async spentWithSubtasks(
    taskIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, number>> {
    const ids = [...new Set(taskIds)];
    if (ids.length === 0) return new Map();
    const roots = Prisma.join(
      ids.map((id) => Prisma.sql`${id}::uuid`),
      ', ',
    );
    const rows = await (tx ?? this.prisma).$queryRaw<
      { root_id: string; spent_minutes: number }[]
    >(Prisma.sql`
      WITH RECURSIVE tree AS (
        SELECT t.id, t.parent_id, t.id AS root_id, t.spent_minutes
          FROM tasks t
         WHERE t.id = ANY(ARRAY[${roots}]::uuid[]) AND t.deleted_at IS NULL
        UNION
        SELECT c.id, c.parent_id, tree.root_id, c.spent_minutes
          FROM tasks c JOIN tree ON c.parent_id = tree.id
         WHERE c.deleted_at IS NULL
      ) SELECT root_id, spent_minutes FROM tree`);
    const totals = new Map<string, number>();
    for (const row of rows) {
      totals.set(row.root_id, (totals.get(row.root_id) ?? 0) + row.spent_minutes);
    }
    return totals;
  }
}
