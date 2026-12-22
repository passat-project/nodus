import { Injectable } from '@nestjs/common';
import { statesOfPhase, type ListTasksQuery } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { escapeLikePattern } from '../../../core/database/like-pattern.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { taskListSelect, type TaskListRow } from './task-row.js';

/** Просрочка — только у фазы open (сданная работа и итог не краснеют,
 *  ADR-0020 дополнение 2). */
const overdueWhere = (now: Date): Prisma.TaskWhereInput => ({
  deadline: { lt: now },
  systemState: { in: statesOfPhase('open') },
});

const numberHostSelect = {
  id: true,
  title: true,
  typeId: true,
  nodeId: true,
  projectId: true,
  parentId: true,
  customFields: true,
  number: true,
  createdAt: true,
} as const;

type NumberHostRow = Prisma.TaskGetPayload<{ select: typeof numberHostSelect }>;

/** Порядок выдачи списка: колонка доски проекта (stageOrder), колонка
 *  канбана задач по последней активности (updatedAt DESC) или номер задачи. */
export type TaskOrder =
  | { kind: 'stage'; after?: { o: string; id: string } }
  | { kind: 'activity'; after?: { u: string; id: string } }
  | { kind: 'number'; after?: { n: number } };

/**
 * Чтения задач вне транзакций (CQRS-лайт, пара TasksQueryService): фиды обеих
 * осей, счётчики колонок, деталь, подзадачи, ветка. where видимости приходит
 * из task-visibility — репозиторий его не сочиняет.
 */
@Injectable()
export class TasksQueryRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Фильтры фида поверх видимости (роль смотрящего, колонка, проект,
   *  ответственный, родитель, тип, просрочка, поиск по названию / «ПП-N»). */
  feedFilters(q: ListTasksQuery, me: string, now: Date): Prisma.TaskWhereInput[] {
    const and: Prisma.TaskWhereInput[] = [];
    if (q.role === 'assignee') and.push({ assigneeId: me });
    if (q.role === 'creator') and.push({ creatorId: me });
    if (q.role === 'coexecutor' || q.role === 'observer') {
      and.push({ participants: { some: { userId: me, role: q.role } } });
    }
    if (q.stageId) and.push({ stageId: q.stageId });
    if (q.stageIds && q.stageIds.length > 0) and.push({ stageId: { in: q.stageIds } });
    if (q.recentClosedDays) {
      const cutoff = new Date(now.getTime() - q.recentClosedDays * 86_400_000);
      and.push({
        OR: [{ systemState: { not: 'closed' } }, { completedAt: { gte: cutoff } }],
      });
    }
    if (q.projectId) and.push({ projectId: q.projectId });
    if (q.nodeId) and.push({ nodeId: q.nodeId });
    if (q.assigneeId) and.push({ assigneeId: q.assigneeId });
    if (q.parentId) and.push({ parentId: q.parentId });
    if (q.typeId) and.push({ typeId: q.typeId });
    if (q.overdue) and.push(overdueWhere(now));
    if (q.search) {
      const n = Number(q.search.replace(/^ПП-/i, ''));
      const needle = escapeLikePattern(q.search);
      and.push({
        OR: [
          { title: { contains: needle, mode: 'insensitive' } },
          // Верхняя граница INT4 (PostgreSQL integer) предотвращает 500 при поиске длинных чисел (УНП/телефон).
          ...(Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647 ? [{ number: n }] : []),
        ],
      });
    }
    return and;
  }

  async list(
    where: Prisma.TaskWhereInput,
    order: TaskOrder,
    limit: number,
    viewerId: string,
  ): Promise<{ rows: TaskListRow[]; sortKeys: Map<string, string> }> {
    const select = taskListSelect(viewerId);
    if (order.kind === 'activity') {
      const a = order.after;
      const cutoff = a ? new Date(a.u) : undefined;
      const rows = await this.prisma.task.findMany({
        where:
          a && cutoff
            ? {
                AND: [
                  where,
                  { OR: [{ updatedAt: { lt: cutoff } }, { updatedAt: cutoff, id: { lt: a.id } }] },
                ],
              }
            : where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        select,
      });
      return { rows, sortKeys: new Map(rows.map((r) => [r.id, r.updatedAt.toISOString()])) };
    }
    if (order.kind === 'stage') {
      const a = order.after;
      const rows = await this.prisma.task.findMany({
        where: a
          ? {
              AND: [
                where,
                { OR: [{ stageOrder: { gt: a.o } }, { stageOrder: a.o, id: { gt: a.id } }] },
              ],
            }
          : where,
        orderBy: [{ stageOrder: 'asc' }, { id: 'asc' }],
        take: limit + 1,
        select,
      });
      return { rows, sortKeys: new Map(rows.map((r) => [r.id, r.stageOrder])) };
    }
    const rows = await this.prisma.task.findMany({
      where: order.after ? { AND: [where, { number: { lt: order.after.n } }] } : where,
      orderBy: { number: 'desc' },
      take: limit + 1,
      select,
    });
    return { rows, sortKeys: new Map() };
  }

  /** Записи-носители номера (#630): задачи отмеченных типов, включая
   *  невидимые смотрящему — флаг видимости считает провайдер. */
  listNumberHosts(
    typeIds: readonly string[],
    tx?: Prisma.TransactionClient,
  ): Promise<NumberHostRow[]> {
    if (typeIds.length === 0) return Promise.resolve([]);
    return (tx ?? this.prisma).task.findMany({
      where: { typeId: { in: [...new Set(typeIds)] }, deletedAt: null },
      select: numberHostSelect,
      orderBy: [{ number: 'asc' }, { id: 'asc' }],
    });
  }

  /** Одна задача-носитель номера (#630). */
  numberHostById(id: string, tx?: Prisma.TransactionClient): Promise<NumberHostRow | null> {
    return (tx ?? this.prisma).task.findFirst({
      where: { id, deletedAt: null },
      select: numberHostSelect,
    });
  }

  /** Значения атрибутов задач пачкой (родительская задача в номере, #630). */
  async customFieldsOf(
    ids: readonly string[],
    tx?: Prisma.TransactionClient,
  ): Promise<Map<string, unknown>> {
    if (ids.length === 0) return new Map();
    const rows = await (tx ?? this.prisma).task.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, customFields: true },
    });
    return new Map(rows.map((row) => [row.id, row.customFields]));
  }

  /** Задача видна смотрящему (#630): те же правила, что у списка и детали. */
  async numberHostVisibleIds(
    ids: readonly string[],
    visible: Prisma.TaskWhereInput,
    tx?: Prisma.TransactionClient,
  ): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await (tx ?? this.prisma).task.findMany({
      where: { AND: [{ id: { in: [...ids] } }, visible] },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  /** Подзадачи карточки — ПЕРВЫЕ limit по номеру (порядок создания): при
   *  переполнении теряются поздние, а не ранние (ранние — костяк ветки). */
  listSubtasks(
    parentId: string,
    visible: Prisma.TaskWhereInput,
    limit: number,
    viewerId: string,
  ): Promise<TaskListRow[]> {
    return this.prisma.task.findMany({
      where: { AND: [{ parentId }, visible] },
      orderBy: { number: 'asc' },
      take: limit,
      select: taskListSelect(viewerId),
    });
  }

  /** Поля карточки сверх строки списка: описание, чек-лист, происхождение. */
  findDetail(id: string) {
    return this.prisma.task.findUniqueOrThrow({
      where: { id },
      include: { checklist: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] } },
    });
  }

  async parentIdOf(id: string): Promise<string | null> {
    const node = await this.prisma.task.findUnique({ where: { id }, select: { parentId: true } });
    return node?.parentId ?? null;
  }

  /** id поддерева от корня (сам корень + живые потомки). */
  async subtreeIds(rootId: string): Promise<string[]> {
    const nodes = await this.prisma.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE tree AS (
        SELECT id FROM tasks WHERE id = ${rootId}::uuid
        UNION SELECT t.id FROM tasks t JOIN tree ON t.parent_id = tree.id WHERE t.deleted_at IS NULL
      ) SELECT id FROM tree`;
    return nodes.map((n) => n.id);
  }

  branchRows(ids: string[]) {
    return this.prisma.task.findMany({
      where: { id: { in: ids } },
      orderBy: { number: 'asc' },
    });
  }

  async visibleIdsAmong(ids: string[], visible: Prisma.TaskWhereInput): Promise<string[]> {
    const rows = await this.prisma.task.findMany({
      where: { AND: [{ id: { in: ids } }, visible] },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** Состав живой задачи (беседа задачи в чате, read-порт ADR-0012). */
  findLiveRoster(taskId: string) {
    return this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null },
      select: { creatorId: true, assigneeId: true, projectId: true, participants: true },
    });
  }

  /** Номер, название и typeId живых задач по id (ссылки чата, #1711). */
  findRefs(taskIds: string[]) {
    return this.prisma.task.findMany({
      where: { id: { in: taskIds }, deletedAt: null },
      select: {
        id: true,
        number: true,
        title: true,
        typeId: true,
        assigneeId: true,
        deadline: true,
        stageId: true,
      },
    });
  }

  /** id живых задач, чьё название/номер похожи на запрос (#956): поиск бесед
   *  по названию сущности. Видимость здесь не фильтруется — chat выдаёт только
   *  беседы, где пользователь состоит, поэтому утечки нет. */
  async findIdsBySearch(query: string, limit: number): Promise<string[]> {
    const n = Number(query.replace(/^ПП-/i, ''));
    const needle = escapeLikePattern(query);
    const rows = await this.prisma.task.findMany({
      where: {
        deletedAt: null,
        OR: [
          { title: { contains: needle, mode: 'insensitive' } },
          // Верхняя граница INT4 (PostgreSQL integer) предотвращает 500 при поиске длинных чисел (УНП/телефон).
          ...(Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647 ? [{ number: n }] : []),
        ],
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: limit,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** Видна ли задача по where видимости смотрящего. */
  async isVisible(taskId: string, visible: Prisma.TaskWhereInput): Promise<boolean> {
    const row = await this.prisma.task.findFirst({
      where: { AND: [{ id: taskId }, visible] },
      select: { id: true },
    });
    return row !== null;
  }

  /** Видимые из пачки (#641): один запрос вместо `isVisible` на ссылку. */
  async visibleIds(taskIds: readonly string[], visible: Prisma.TaskWhereInput): Promise<string[]> {
    if (taskIds.length === 0) return [];
    const rows = await this.prisma.task.findMany({
      where: { AND: [{ id: { in: [...taskIds] } }, visible] },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** Живые неконфиденциальные задачи с `projectId` для fail-closed проверки секретности проекта (#1709). */
  async findNonConfidentialWithProject(taskIds: readonly string[], tx?: TransactionClient) {
    const unique = [...new Set(taskIds)];
    if (unique.length === 0) return [];
    return (tx ?? this.prisma).task.findMany({
      where: { id: { in: unique }, confidential: false, deletedAt: null },
      select: { id: true, projectId: true },
    });
  }

  /** Id конфиденциальных, удалённых или отсутствующих задач (ADR-0050, fail-closed, #1251, #1264). */
  async findConfidentialIds(
    taskIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const unique = [...new Set(taskIds)];
    if (unique.length === 0) return new Set();
    const allowed = new Set(
      (await this.findNonConfidentialWithProject(unique, tx)).map((r) => r.id),
    );
    return new Set(unique.filter((id) => !allowed.has(id)));
  }

  /** Id мягко удалённых или отсутствующих в БД задач из пачки (#1264). */
  async findDeletedIds(taskIds: readonly string[]): Promise<Set<string>> {
    const unique = [...new Set(taskIds)];
    if (unique.length === 0) return new Set();
    const live = new Set(
      (
        await this.prisma.task.findMany({
          where: { id: { in: unique }, deletedAt: null },
          select: { id: true },
        })
      ).map((row) => row.id),
    );
    return new Set(unique.filter((id) => !live.has(id)));
  }

  /** Счётчики колонок глобальной оси (count + overdue) в рамках видимости. */
  async stageCounts(where: Prisma.TaskWhereInput, now: Date) {
    const [all, overdue] = await Promise.all([
      this.prisma.task.groupBy({ by: ['stageId'], where, _count: { _all: true } }),
      this.prisma.task.groupBy({
        by: ['stageId'],
        where: { AND: [where, overdueWhere(now)] },
        _count: { _all: true },
      }),
    ]);
    return { all, overdue };
  }
}
