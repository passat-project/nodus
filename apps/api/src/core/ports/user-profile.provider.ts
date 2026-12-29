import { Injectable } from '@nestjs/common';
import type { UserRef } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { IMMUTABLE_MEDIA_BUCKET_SECONDS, SignedUrlService } from '../crypto/signed-url.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { buildSmartSearchSql } from '../search/smart-search-sql.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import { nextBirthday } from '../time/next-birthday.js';
import type { UserProfileReader, UserExportProfile } from './user-profile.port.js';

/** Минимум полей профиля для гидратации чужих DTO (ADR-0012, #1686). */
const userRefSelect = {
  id: true,
  displayName: true,
  avatarFileId: true,
  status: true,
} as const;

type UserRefRow = {
  id: string;
  displayName: string;
  avatarFileId: string | null;
  status: UserRef['status'];
};

/**
 * Реализация read-порта UserProfileReader (ADR-0012): единственное место,
 * где модуль directory отдаёт профиль наружу другим модулям. Токен
 * USER_PROFILE_READER — в провайдерах модуля-потребителя.
 * Аватар — файл-дериват (#186): в UserRef уходит подписная ссылка отдачи
 * (сущность хранит fileId; старая колонка avatar_url не используется).
 */
@Injectable()
export class UserProfileProvider implements UserProfileReader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signedUrls: SignedUrlService,
  ) {}

  async findRefs(
    userIds: string[],
    tx?: TransactionClient,
    options?: { avatarTtlSeconds?: number },
  ): Promise<UserRef[]> {
    if (userIds.length === 0) return [];
    // Без фильтра статуса: деактивированные (уволенные) остаются в истории
    // сообщений/задач — их имена должны гидратироваться корректно.
    // tx — чтение по соединению транзакции отправителя (раунд 3).
    const rows = await (tx ?? this.prisma).user.findMany({
      where: { id: { in: userIds } },
      select: userRefSelect,
    });
    return rows.map((row) => this.toRef(row, options?.avatarTtlSeconds));
  }

  async findExportProfiles(
    userIds: string[],
    tx?: TransactionClient,
  ): Promise<UserExportProfile[]> {
    if (userIds.length === 0) return [];
    const rows = await (tx ?? this.prisma).user.findMany({
      where: { id: { in: userIds } },
      select: {
        id: true,
        displayName: true,
        department: { select: { name: true } },
        position: { select: { name: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      displayName: row.displayName,
      departmentName: row.department?.name ?? null,
      positionName: row.position?.name ?? null,
    }));
  }

  /** Возвращает email сотрудника для проверки серверного надзора в фоновых воркерах (#2018). */
  async findEmailById(userId: string, tx?: TransactionClient): Promise<string | null> {
    const row = await (tx ?? this.prisma).user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    return row?.email ?? null;
  }

  /** Проверяет наличие активного окна `admin_elevated_until > now` среди живых сессий пользователя (#2018). */
  async hasActiveAdminMode(userId: string, tx?: TransactionClient): Promise<boolean> {
    const now = new Date();
    const row = await (tx ?? this.prisma).session.findFirst({
      where: {
        userId,
        revokedAt: null,
        expiresAt: { gt: now },
        adminElevatedUntil: { gt: now },
      },
      select: { id: true },
    });
    return row !== null;
  }

  /** Умный многословный поиск активных сотрудников по ФИО (любой порядок слов + ё↔е, #1964). */
  async searchByDisplayName(query: string, limit: number): Promise<UserRef[]> {
    const predicate = buildSmartSearchSql(query, [{ expr: Prisma.sql`display_name` }]);
    const rows = await this.prisma.$queryRaw<UserRefRow[]>(Prisma.sql`
      SELECT id::text AS id, display_name AS "displayName", avatar_file_id AS "avatarFileId", status
      FROM users
      WHERE status = 'active'
        AND ${predicate}
      ORDER BY last_name ASC, first_name ASC, id ASC
      LIMIT ${limit}::int
    `);
    return rows.map((row) => this.toRef(row));
  }

  /** Умный многословный поиск сотрудников всех статусов (вкл. уволенных, #1686, #1964). */
  async searchAllByDisplayName(query: string, limit: number): Promise<UserRef[]> {
    const predicate = buildSmartSearchSql(query, [{ expr: Prisma.sql`display_name` }]);
    const rows = await this.prisma.$queryRaw<UserRefRow[]>(Prisma.sql`
      SELECT id::text AS id, display_name AS "displayName", avatar_file_id AS "avatarFileId", status
      FROM users
      WHERE ${predicate}
      ORDER BY last_name ASC, first_name ASC, id ASC
      LIMIT ${limit}::int
    `);
    return rows.map((row) => this.toRef(row));
  }

  /** Лёгкий поиск только `id` сотрудников всех статусов по ФИО без генерации подписанных аватаров (#2021). */
  async searchAllIdsByDisplayName(query: string, limit: number): Promise<string[]> {
    const predicate = buildSmartSearchSql(query, [{ expr: Prisma.sql`display_name` }]);
    const rows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id::text AS id
      FROM users
      WHERE ${predicate}
      ORDER BY last_name ASC, first_name ASC, id ASC
      LIMIT ${limit}::int
    `);
    return rows.map((row) => row.id);
  }

  /** Активные сотрудники из списка id (#176): уведомление @упоминания летит
   *  только действующим — деактивированный остаётся чипом-ссылкой в истории. */
  async filterActiveUserIds(userIds: string[], tx?: TransactionClient): Promise<string[]> {
    if (userIds.length === 0) return [];
    const rows = await (tx ?? this.prisma).user.findMany({
      where: { id: { in: userIds }, status: 'active' },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** Уволенные (`deactivated`) сотрудники из списка id (#1686). */
  async findDeactivatedUserIds(userIds: string[], tx?: TransactionClient): Promise<string[]> {
    if (userIds.length === 0) return [];
    const rows = await (tx ?? this.prisma).user.findMany({
      where: { id: { in: userIds }, status: 'deactivated' },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** Все уволенные (`deactivated`) сотрудники (#1686) для SQL-фильтров модуля `chat`. */
  async listDeactivatedIds(tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).user.findMany({
      where: { status: 'deactivated' },
      select: { id: true },
      orderBy: [{ id: 'asc' }],
    });
    return rows.map((row) => row.id);
  }

  /** Снимок всех активных сотрудников (#434): источник «Все сотрудники».
   *  Порядок ФИО → id — стабильные номера отметок в раунде. */
  async listActiveIds(tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).user.findMany({
      where: { status: 'active' },
      select: { id: true },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => row.id);
  }

  /** Первый действующий администратор портала (`roles.code = 'admin'`) для роли owner (#1590). */
  async findFirstActiveAdminId(tx?: TransactionClient): Promise<string | null> {
    const admin = await (tx ?? this.prisma).user.findFirst({
      where: {
        status: 'active',
        roles: { some: { role: { code: 'admin' } } },
      },
      select: { id: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return admin?.id ?? null;
  }

  async findBirthdaysInRange(fromDate: string, toDate: string) {
    const users = await this.prisma.user.findMany({
      where: { status: 'active', birthDate: { not: null } },
      select: { ...userRefSelect, birthDate: true },
    });
    const result: { user: UserRef; date: string }[] = [];
    for (const user of users) {
      const date = user.birthDate && nextBirthday(user.birthDate, fromDate);
      if (date && date <= toDate) result.push({ date, user: this.toRef(user) });
    }
    return result.sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.user.displayName.localeCompare(b.user.displayName, 'ru') ||
        a.user.id.localeCompare(b.user.id),
    );
  }

  /** Ставки сотрудников (`workRate ?? 1`) для расчёта переработок (#1201). */
  async findWorkRates(userIds: string[]): Promise<Map<string, number>> {
    const rates = new Map<string, number>();
    if (userIds.length === 0) return rates;
    const rows = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, workRate: true },
    });
    for (const row of rows) {
      rates.set(row.id, row.workRate && row.workRate > 0 ? row.workRate : 1);
    }
    return rates;
  }

  /** Идентификаторы активных сотрудников подразделения (`null` = без подразделения, #1201, #38)
   *  в алфавитном порядке ФИО (используется для источника роли «присутствующий сотрудник»). */
  async findIdsByDepartment(
    departmentId: string | null,
    tx?: TransactionClient,
  ): Promise<string[]> {
    const rows = await (tx ?? this.prisma).user.findMany({
      where: { status: 'active', departmentId },
      select: { id: true },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => row.id);
  }

  /** Батчевый поиск активных сотрудников набора управленческих подразделений и их поддеревьев (#1466). */
  async findIdsByDepartments(
    departmentIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<string[]> {
    const unique = [...new Set(departmentIds)];
    if (unique.length === 0) return [];
    const rows = await (tx ?? this.prisma).$queryRaw<{ id: string }[]>(Prisma.sql`
      WITH RECURSIVE subtree(id, depth) AS (
        SELECT d.id, 0
        FROM departments d
        WHERE d.id = ANY(${unique}::uuid[]) AND d.is_active AND d.kind = 'management'
        UNION ALL
        SELECT child.id, s.depth + 1
        FROM departments child JOIN subtree s ON child.parent_id = s.id
        WHERE s.depth < 32 AND child.is_active AND child.kind = 'management'
      )
      SELECT DISTINCT u.id::text AS id
      FROM users u
      WHERE u.status = 'active' AND u.department_id IN (SELECT id FROM subtree)
    `);
    return rows.map((r) => r.id);
  }

  private toRef(row: UserRefRow, avatarTtlSeconds?: number): UserRef {
    return {
      id: row.id,
      displayName: row.displayName,
      avatarUrl: row.avatarFileId
        ? this.signedUrls.fileContentUrl(
            row.avatarFileId,
            avatarTtlSeconds === undefined
              ? { bucketSeconds: IMMUTABLE_MEDIA_BUCKET_SECONDS }
              : { ttlSeconds: avatarTtlSeconds },
          )
        : null,
      ...(row.status !== undefined ? { status: row.status } : {}),
    };
  }
}
