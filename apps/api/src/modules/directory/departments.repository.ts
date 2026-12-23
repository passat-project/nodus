import { Injectable } from '@nestjs/common';

import { ErrorCode, type DepartmentLayoutItem } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import {
  clearDeputiesBesidesQuery,
  clearHeadAndDeputyQuery,
  clearHeadBesidesQuery,
  clearLeadershipInQuery,
} from './departments-leadership.queries.js';

const departmentInclude = {
  head: { select: { displayName: true } },
  /** Заместители (#817): порядок показа — sortOrder, имя — для DTO. */
  deputies: {
    orderBy: { sortOrder: 'asc' },
    include: { user: { select: { id: true, displayName: true } } },
  },
  _count: {
    select: {
      members: { where: { status: 'active' as const } },
    },
  },
} satisfies Prisma.DepartmentInclude;

export type DepartmentRow = Prisma.DepartmentGetPayload<{ include: typeof departmentInclude }>;

/** Максимально допустимая глубина дерева подразделений (корень = 1, W9-01). */
export const MAX_DEPARTMENT_DEPTH = 16;

/** Предохранитель обхода рекурсивного CTE (строго больше MAX_DEPARTMENT_DEPTH). */
const MAX_TREE_DEPTH = 32;

/** Доступ к таблице departments (дерево оргструктуры, оба kind). */
@Injectable()
export class DepartmentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Все подразделения вида (дерево собирает сервис); архивные — опционально. */
  async findAllByKind(
    kind: 'management' | 'legal',
    includeArchived = false,
  ): Promise<DepartmentRow[]> {
    return this.prisma.department.findMany({
      where: { kind, ...(includeArchived ? {} : { isActive: true }) },
      include: departmentInclude,
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
  }

  /** Названия подразделений пачкой — путь «кто я» (#919), один запрос. */
  async findNamesByIds(ids: readonly string[]): Promise<{ id: string; name: string }[]> {
    if (ids.length === 0) return [];
    return this.prisma.department.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, name: true },
    });
  }

  /** Корней вида: для management — главная карточка компании (#982/#1028). */
  async countRoots(kind: 'management' | 'legal', tx?: TransactionClient): Promise<number> {
    const client = tx ?? this.prisma;
    return client.department.count({ where: { kind, parentId: null } });
  }

  async findById(id: string, tx?: TransactionClient): Promise<DepartmentRow | null> {
    const client = tx ?? this.prisma;
    return client.department.findUnique({ where: { id }, include: departmentInclude });
  }

  /** Строка подразделения под `FOR UPDATE` (#490): сериализует перенос с
   *  параллельными правками той же строки — решение о bind-снимке принимается
   *  по parentId, зафиксированному в транзакции, а не по чтению вне её. */
  async lockForUpdate(id: string, tx: TransactionClient): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id FROM departments WHERE id = ${id}::uuid FOR UPDATE
    `);
    return rows.length === 1;
  }

  /** Всё дерево подразделений под advisory-локом транзакции (#544): проверка
   *  цикла и смена parentId сериализуются с другими переносами. Построчный
   *  `FOR UPDATE` лочит РАЗНЫЕ строки переносимых узлов — цикл A↔B им не
   *  ловится; дерево задач защищено тем же приёмом (`TasksRepository.lockTree`). */
  async lockTree(tx: TransactionClient): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nodus:departments:tree'))`;
  }

  async create(
    data: Prisma.DepartmentUncheckedCreateInput,
    tx?: TransactionClient,
  ): Promise<DepartmentRow> {
    const client = tx ?? this.prisma;
    return client.department.create({ data, include: departmentInclude });
  }

  async update(
    id: string,
    data: Prisma.DepartmentUncheckedUpdateInput,
    tx?: TransactionClient,
  ): Promise<DepartmentRow> {
    const client = tx ?? this.prisma;
    return client.department.update({ where: { id }, data, include: departmentInclude });
  }

  /**
   * Полный набор заместителей узла (#817): «ПОЛНЫЙ список» из PATCH —
   * отсутствующие строки удаляются, новые добавляются с порядком = позиции в
   * массиве, существующие сохраняют/получают новый sortOrder. Один человек —
   * одно место (UNIQUE user_id): конфликт по чужому отделу ловится сервисом.
   */
  async setDeputies(
    departmentId: string,
    userIds: readonly string[],
    tx: TransactionClient,
  ): Promise<void> {
    await tx.departmentDeputy.deleteMany({
      where: { departmentId, userId: { notIn: [...userIds] } },
    });
    for (const [index, userId] of userIds.entries()) {
      const result = await tx.departmentDeputy.upsert({
        where: { departmentId_userId: { departmentId, userId } },
        create: { departmentId, userId, sortOrder: index },
        update: { sortOrder: index },
      });
      // Prisma на конфликте ЧУЖОГО уникального индекса (`UNIQUE user_id`)
      // отдаёт null вместо ошибки — без сторожа место зама молча терялось бы.
      // Сервис снимает прежнюю строку заранее; сюда мы попадать не должны.
      if (!result) {
        throw new Error(`department_deputies: место зама ${userId} занято в другом подразделении`);
      }
    }
  }

  /** Цепочка родителей (для проверки циклов и глубины при смене parentId).
   *  Внутри транзакции (`tx`) работает fail-closed при цикле или обрыве на `maxDepth` (W9-02). */
  async findParentChain(
    startId: string | null,
    tx?: TransactionClient,
    maxDepth = 50,
  ): Promise<string[]> {
    const client = tx ?? this.prisma;
    const chain: string[] = [];
    const visited = new Set<string>();
    let currentId = startId?.toLowerCase() ?? null;
    for (let depth = 0; currentId && depth < maxDepth; depth += 1) {
      if (visited.has(currentId)) {
        if (tx) {
          throw new DomainException(ErrorCode.CONFLICT, 'Department tree cycle', {
            id: currentId,
          });
        }
        break;
      }
      visited.add(currentId);
      const row = await client.department.findUnique({
        where: { id: currentId },
        select: { id: true, parentId: true },
      });
      if (!row) {
        currentId = null;
        break;
      }
      chain.push(row.id);
      currentId = row.parentId;
    }
    if (currentId !== null && tx) {
      throw new DomainException(ErrorCode.CONFLICT, 'Department tree depth limit exceeded', {
        id: startId,
        maxDepth: MAX_DEPARTMENT_DEPTH,
        reason: 'max_depth',
      });
    }
    return chain;
  }

  /** Прямые дети узла (для удаления #881): порядок детерминирован, как в дереве. */
  async findDirectChildIds(id: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).department.findMany({
      where: { parentId: id },
      select: { id: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => row.id);
  }

  /** Дети удаляемого узла поднимаются на ступень выше (#881); номер колонки
   *  гребёнки сбрасывается, чтобы раскладка удалённого родителя не переезжала
   *  на новый уровень (#1483). */
  async reparentChildren(id: string, parentId: string, tx: TransactionClient): Promise<void> {
    await tx.department.updateMany({
      where: { parentId: id },
      data: { parentId, layoutColumn: null },
    });
  }

  /** Активные прямые дочерние узлы заданного родителя и вида (#1483). */
  async findActiveChildIdsByParent(
    parentId: string,
    kind: 'management' | 'legal',
    tx: TransactionClient,
  ): Promise<string[]> {
    const rows = await tx.department.findMany({
      where: { parentId, kind, isActive: true },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** Пакетное обновление порядка и колонки гребёнки прямых детей одним SQL (#1483). */
  async updateChildrenLayout(
    parentId: string,
    items: readonly DepartmentLayoutItem[],
    tx: TransactionClient,
  ): Promise<void> {
    if (items.length === 0) return;
    const values = Prisma.join(
      items.map(
        (item) => Prisma.sql`(${item.id}::uuid, ${item.sortOrder}::int, ${item.layoutColumn}::int)`,
      ),
    );
    await tx.$executeRaw(Prisma.sql`
      UPDATE departments AS d
      SET sort_order = v.sort_order,
          layout_column = v.layout_column,
          updated_at = NOW()
      FROM (VALUES ${values}) AS v(id, sort_order, layout_column)
      WHERE d.id = v.id
        AND d.parent_id = ${parentId}::uuid
        AND d.kind = 'management'
        AND d.is_active = true
    `);
  }

  /** Жёсткое удаление подразделения (#881); роли/замы уходят каскадом FK. */
  async deleteById(id: string, tx: TransactionClient): Promise<void> {
    await tx.department.delete({ where: { id } });
  }

  /** Поддерево (сам узел и все потомки): рекурсивный SQL CTE с защитой от циклов и
   *  fail-closed отказом при превышении `MAX_TREE_DEPTH` (W9-01). */
  async findSubtreeIds(id: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await this.querySubtreeWithDepth(id, tx);
    return rows.map((row) => row.id);
  }

  /** Высота поддерева в узлах (лист = 1, fail-closed при превышении лимита, W9-01). */
  async findSubtreeHeight(id: string, tx?: TransactionClient): Promise<number> {
    const rows = await this.querySubtreeWithDepth(id, tx);
    let max = 1;
    for (const row of rows) {
      if (row.depth > max) max = row.depth;
    }
    return max;
  }

  /** Единый CTE обхода поддерева с `visited` и проверкой потолка глубины. */
  private async querySubtreeWithDepth(
    id: string,
    tx?: TransactionClient,
  ): Promise<{ id: string; depth: number }[]> {
    const client = tx ?? this.prisma;
    const normalizedId = id.toLowerCase();
    const rows = await client.$queryRaw<{ id: string; depth: number }[]>(Prisma.sql`
      WITH RECURSIVE subtree(id, depth, visited) AS (
        SELECT d.id, 1::int, ARRAY[d.id]
        FROM departments d
        WHERE d.id = ${normalizedId}::uuid
        UNION ALL
        SELECT c.id, s.depth + 1, s.visited || c.id
        FROM departments c
        JOIN subtree s ON c.parent_id = s.id
        WHERE NOT (c.id = ANY(s.visited))
          AND s.depth <= ${MAX_TREE_DEPTH}
      )
      SELECT id, depth FROM subtree
    `);
    if (rows.some((row) => row.depth > MAX_TREE_DEPTH)) {
      throw new DomainException(ErrorCode.CONFLICT, 'Department tree depth limit exceeded', {
        id: normalizedId,
        maxDepth: MAX_DEPARTMENT_DEPTH,
        reason: 'max_depth',
      });
    }
    return rows;
  }

  /** Ссылка-подразделение (валидация оргструктуры #441): вид и активность. */
  async findRef(
    id: string,
    tx?: TransactionClient,
  ): Promise<{ id: string; kind: 'management' | 'legal'; isActive: boolean } | null> {
    return (tx ?? this.prisma).department.findUnique({
      where: { id },
      select: { id: true, kind: true, isActive: true },
    });
  }

  /** Снять место заместителя у сотрудников во всех узлах, кроме указанного (#817). */
  async clearDeputiesBesides(
    userIds: readonly string[],
    keepDepartmentId: string | null,
    tx: TransactionClient,
  ): Promise<string[]> {
    return clearDeputiesBesidesQuery(userIds, keepDepartmentId, tx);
  }

  /** Снять сотрудника с ролей главы и заместителя во всех подразделениях (#923, #817). */
  async clearHeadAndDeputy(
    userId: string,
    tx: TransactionClient,
  ): Promise<{ id: string; head: boolean; deputy: boolean }[]> {
    return clearHeadAndDeputyQuery(userId, tx);
  }

  /** Снять роль главы с сотрудника во всех узлах, кроме указанного (#817). */
  async clearHeadBesides(
    userId: string,
    keepDepartmentId: string | null,
    tx: TransactionClient,
  ): Promise<string[]> {
    return clearHeadBesidesQuery(userId, keepDepartmentId, tx);
  }

  /** Снять сотрудника с ролей главы/заместителя в одном подразделении (#923). */
  async clearLeadershipIn(
    departmentId: string,
    userId: string,
    tx: TransactionClient,
  ): Promise<{ head: boolean; deputy: boolean } | null> {
    return clearLeadershipInQuery(departmentId, userId, tx);
  }
}
