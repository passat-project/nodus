import { Injectable } from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client.js';
import { escapeLikePattern } from '../../core/database/like-pattern.js';
import {
  countJsonbMultiValuesSql,
  normalizeJsonbSingleValuesSql,
} from '../../core/database/jsonb-multi.sql.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

const userCardInclude = {
  roles: { select: { role: { select: { id: true, code: true, name: true } } } },
} satisfies Prisma.UserInclude;

export type UserCardRow = Prisma.UserGetPayload<{ include: typeof userCardInclude }>;

const userListSelect = {
  id: true,
  displayName: true,
  status: true,
  avatarUrl: true,
  avatarFileId: true,
  email: true,
  managerId: true,
  departmentId: true,
  positionId: true,
  position: { select: { name: true } },
  department: { select: { name: true } },
} satisfies Prisma.UserSelect;

export type UserListRow = Prisma.UserGetPayload<{ select: typeof userListSelect }>;

export interface UserPageFilter {
  search?: string;
  departmentId?: string;
  status?: 'active' | 'deactivated' | 'invited';
  /** Параметризованное SQL-условие универсального фильтра (`filterTree`/`viewId`, #1319). */
  extraFilter?: Prisma.Sql;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

/** Календарные поля Prisma `@db.Date` принимают только Date, а контракты
 *  отдают «yyyy-mm-dd»: строка валилась PrismaClientValidationError (500) —
 *  правка дня рождения/даты приёма не сохранялась (#923). Переводим в
 *  UTC-полночь: чтение — `toISOString().slice(0,10)` (user-dto), день не съезжает. */
function withDateOnly<T extends { birthDate?: unknown; hiredAt?: unknown }>(data: T): T {
  const next = { ...data };
  for (const field of ['birthDate', 'hiredAt'] as const) {
    const value = next[field];
    if (typeof value === 'string' && value.length > 0) {
      (next as Record<string, unknown>)[field] = new Date(`${value}T00:00:00.000Z`);
    }
  }
  return next;
}

/** Доступ к таблице users (карточка и список сотрудников, роли — здесь же). */
@Injectable()
export class UsersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Курсорная страница справочника; сортировка детерминирована (ФИО + id). */
  async findPage(
    filter: UserPageFilter,
    cursor?: string,
    limit = DEFAULT_LIMIT,
  ): Promise<{ items: UserListRow[]; nextCursor: string | null }> {
    const take = Math.min(limit, MAX_LIMIT);
    if (filter.extraFilter) {
      return this.findPageWithExtraSql(filter, filter.extraFilter, cursor, take);
    }
    const where: Prisma.UserWhereInput = {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.departmentId ? { departmentId: filter.departmentId } : {}),
      ...(filter.search
        ? {
            OR: [
              { displayName: { contains: escapeLikePattern(filter.search), mode: 'insensitive' } },
              { email: { contains: escapeLikePattern(filter.search), mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.user.findMany({
      where,
      select: userListSelect,
      take: take + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    });

    const hasMore = rows.length > take;
    const items = hasMore ? rows.slice(0, take) : rows;
    return { items, nextCursor: hasMore ? items[items.length - 1]!.id : null };
  }

  /** Курсорная выборка с произвольным параметризованным WHERE от `filterTreeSql` (#1319). */
  private async findPageWithExtraSql(
    filter: UserPageFilter,
    extraFilter: Prisma.Sql,
    cursor: string | undefined,
    take: number,
  ): Promise<{ items: UserListRow[]; nextCursor: string | null }> {
    const parts: Prisma.Sql[] = [extraFilter];
    if (filter.status) parts.push(Prisma.sql`u.status::text = ${filter.status}::text`);
    if (filter.departmentId) parts.push(Prisma.sql`u.department_id = ${filter.departmentId}::uuid`);
    if (filter.search) {
      const pattern = `%${escapeLikePattern(filter.search)}%`;
      parts.push(Prisma.sql`(u.display_name ILIKE ${pattern} OR u.email ILIKE ${pattern})`);
    }
    if (cursor) {
      const cur = await this.prisma.user.findUnique({
        where: { id: cursor },
        select: { id: true, lastName: true, firstName: true },
      });
      if (!cur) return { items: [], nextCursor: null };
      parts.push(
        Prisma.sql`(u.last_name, u.first_name, u.id) > (${cur.lastName}, ${cur.firstName}, ${cur.id}::uuid)`,
      );
    }
    const idRows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT u.id::text AS id
      FROM users u
      WHERE ${Prisma.join(parts, ' AND ')}
      ORDER BY u.last_name ASC, u.first_name ASC, u.id ASC
      LIMIT ${take + 1}
    `);
    const hasMore = idRows.length > take;
    const pageIds = (hasMore ? idRows.slice(0, take) : idRows).map((r) => r.id);
    if (pageIds.length === 0) return { items: [], nextCursor: null };
    const items = await this.prisma.user.findMany({
      where: { id: { in: pageIds } },
      select: userListSelect,
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    });
    return { items, nextCursor: hasMore ? items[items.length - 1]!.id : null };
  }

  /** Строка списка по id — профиль «кто я» и руководитель (#919). */
  async findListById(id: string): Promise<UserListRow | null> {
    return this.prisma.user.findUnique({ where: { id }, select: userListSelect });
  }

  /** Строки списка пачкой (подчинённые): детерминированный порядок ФИО + id. */
  async findListByIds(ids: readonly string[], limit = 200): Promise<UserListRow[]> {
    if (ids.length === 0) return [];
    return this.prisma.user.findMany({
      where: { id: { in: [...ids] } },
      select: userListSelect,
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
      take: limit,
    });
  }

  async findCardById(id: string, tx?: TransactionClient): Promise<UserCardRow | null> {
    const client = tx ?? this.prisma;
    return client.user.findUnique({ where: { id }, include: userCardInclude });
  }

  /** Текущий управленческий отдел сотрудника (#923): перевод читает его
   *  В ТРАНЗАКЦИИ — снимок «до» мог устареть (параллельный перевод), и тогда
   *  руководящую роль сняли бы не у того подразделения. */
  async findDepartmentId(id: string, tx?: TransactionClient): Promise<string | null> {
    const row = await (tx ?? this.prisma).user.findUnique({
      where: { id },
      select: { departmentId: true },
    });
    return row?.departmentId ?? null;
  }

  async emailExists(email: string): Promise<boolean> {
    const count = await this.prisma.user.count({ where: { email } });
    return count > 0;
  }

  async create(
    data: Prisma.UserUncheckedCreateInput,
    tx?: TransactionClient,
  ): Promise<UserCardRow> {
    const client = tx ?? this.prisma;
    return client.user.create({ data: withDateOnly(data), include: userCardInclude });
  }

  async update(
    id: string,
    data: Prisma.UserUncheckedUpdateInput,
    tx?: TransactionClient,
  ): Promise<UserCardRow> {
    const client = tx ?? this.prisma;
    return client.user.update({
      where: { id },
      data: withDateOnly(data),
      include: userCardInclude,
    });
  }

  /** Полная замена набора ролей сотрудника. */
  async setRoles(userId: string, roleIds: string[], tx?: TransactionClient): Promise<void> {
    const client = tx ?? this.prisma;
    await client.userRole.deleteMany({ where: { userId } });
    if (roleIds.length > 0) {
      await client.userRole.createMany({
        data: roleIds.map((roleId) => ({ userId, roleId })),
      });
    }
  }

  async countByIds(ids: string[]): Promise<number> {
    return this.prisma.user.count({ where: { id: { in: ids } } });
  }

  /** Все сотрудники подразделения, включая уволенных (#881): при удалении
   *  подразделения они переезжают к родителю в данных, структура показывает
   *  только активных. Порядок детерминирован. */
  async findIdsByDepartmentId(departmentId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).user.findMany({
      where: { departmentId },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  /** Массовый перевод сотрудников при удалении подразделения (#881). */
  async moveDepartment(
    userIds: readonly string[],
    departmentId: string,
    tx: TransactionClient,
  ): Promise<void> {
    if (userIds.length === 0) return;
    await tx.user.updateMany({
      where: { id: { in: [...userIds] } },
      data: { departmentId },
    });
  }

  /** Активные сотрудники управленческих подразделений (bind #490 и отзыв токенов). */
  async findActiveIdsByDepartmentIds(
    departmentIds: string[],
    tx?: TransactionClient,
  ): Promise<string[]> {
    return this.findIdsByDepartmentIdsAndStatus(departmentIds, 'active', tx);
  }

  /** Приглашённые (`status = 'invited'`) сотрудники управленческих подразделений (#1639):
   *  участвуют в bind-проверке переноса подразделения, чтобы нельзя было обойти bind
   *  через перенос отдела с приглашённым и публичное принятие ссылки. */
  async findInvitedIdsByDepartmentIds(
    departmentIds: string[],
    tx?: TransactionClient,
  ): Promise<string[]> {
    return this.findIdsByDepartmentIdsAndStatus(departmentIds, 'invited', tx);
  }

  /** Вспомогательная выборка id сотрудников поддерева по статусу в детерминированном порядке. */
  private async findIdsByDepartmentIdsAndStatus(
    departmentIds: string[],
    status: 'active' | 'invited',
    tx?: TransactionClient,
  ): Promise<string[]> {
    if (departmentIds.length === 0) return [];
    const rows = await (tx ?? this.prisma).user.findMany({
      where: { departmentId: { in: departmentIds }, status },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  /** Ссылка-сотрудник (валидация оргструктуры #441): статус без карточки. */
  async findRef(
    id: string,
    tx?: TransactionClient,
  ): Promise<{ id: string; status: 'active' | 'deactivated' | 'invited' } | null> {
    return (tx ?? this.prisma).user.findUnique({
      where: { id },
      select: { id: true, status: true },
    });
  }

  /** Блокировка строки карточки на транзакцию (#814): read-modify-write JSONB
   *  `custom_fields` без лока терял параллельные ключи. Порядок локов —
   *  дерево/узел/должности/роль admin ДО строки, реестр (431,0) до неё же
   *  (см. users.service.updateUser). */
  async lockForUpdate(id: string, tx: TransactionClient): Promise<void> {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${id}::uuid FOR UPDATE`;
  }

  /** Сколько карточек имеют значение атрибута (#814): все статусы, включая
   *  уволенных и приглашённых — удаление определения чистит и их. */
  async countCustomFieldValues(fieldId: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*)::bigint AS count FROM users WHERE jsonb_exists(custom_fields, ${fieldId})
    `;
    return Number(rows[0]?.count ?? 0);
  }

  /** Число карточек сотрудников с > 1 значением в массиве атрибута (#1748). */
  async countCustomFieldMultiValues(fieldId: string, tx?: TransactionClient): Promise<number> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ count: bigint }[]>(
      countJsonbMultiValuesSql('users', fieldId),
    );
    return Number(rows[0]?.count ?? 0);
  }

  /** Нормализует `[x] → x` и удаляет `[]` в карточках сотрудников при сужении `multiple` (#1748). */
  async normalizeCustomFieldSingleValues(fieldId: string, tx?: TransactionClient): Promise<void> {
    await (tx ?? this.prisma).$executeRaw(normalizeJsonbSingleValuesSql('users', fieldId));
  }

  /** Уборка значений удалённого атрибута (#814) пачками: `jsonb - key` для
   *  строк, где ключ ещё есть; идемпотентно (повтор события дочищает).
   *  Возвращает число очищенных карточек. `updated_at` не двигаем: уборка —
   *  следствие удаления определения, а не правка карточки. */
  async removeCustomFieldValues(fieldId: string, batch = 500): Promise<number> {
    let removed = 0;
    for (;;) {
      const count = await this.prisma.$executeRaw`
        UPDATE users
        SET custom_fields = custom_fields - ${fieldId}
        WHERE id IN (
          SELECT id FROM users WHERE jsonb_exists(custom_fields, ${fieldId}) LIMIT ${batch}
        )
      `;
      removed += count;
      if (count < batch) return removed;
    }
  }
}
