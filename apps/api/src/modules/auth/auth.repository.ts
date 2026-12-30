import { Injectable } from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

/** Учётные данные для проверки пароля (passwordHash не выходит из репозитория).
 *  `passwordHash: null` — приглашённый ещё не задал пароль (#101). */
export interface UserCredentials {
  id: string;
  email: string;
  passwordHash: string | null;
  displayName: string;
  status: 'active' | 'deactivated' | 'invited';
}

/** Профиль пользователя для AuthUser/JWT — БЕЗ прав (#379, ADR-0034 п. 4):
 *  права считает порт `ROLE_MEMBERSHIP_READER`, а не join по прямым ролям. */
export interface AuthProfile {
  id: string;
  email: string;
  displayName: string;
  status: 'active' | 'deactivated' | 'invited';
  /** Текущее управленческое подразделение сотрудника (#437). */
  departmentId?: string | null;
  /** Идентификатор файла аватара (подписывается в `/auth/me`, #1299). */
  avatarFileId?: string | null;
}

/** Идентичность для AuthUser/JWT: профиль + развёрнутые права ролей. */
export interface AuthIdentity extends AuthProfile {
  permissions: string[];
}

export interface SessionRow {
  id: string;
  userId: string;
  refreshTokenHash: string;
  previousRefreshTokenHash: string | null;
  userAgent: string | null;
  ip: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  /** Момент окончания активного «Режима администратора» на этой сессии (#2018). */
  adminElevatedUntil?: Date | null;
  createdAt: Date;
  /** Время последней ротации — основа leeway-окна reuse-detection. */
  updatedAt: Date;
}

/**
 * Доступ к таблицам auth (users — только credential-часть, sessions).
 * Карточка сотрудника — репозиторий модуля directory; здесь — только то,
 * что нужно аутентификации (I3: таблицы users общие ядра, читаем минимум).
 */
@Injectable()
export class AuthRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findCredentialsByEmail(email: string): Promise<UserCredentials | null> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        passwordHash: true,
        displayName: true,
        status: true,
      },
    });
    return user;
  }

  /** Статус до проверки пароля (#101): приглашённый получает отдельное
   *  сообщение «учётка не активирована», не раскрывая при этом хеш. */
  async findStatusByEmail(
    email: string,
  ): Promise<{ id: string; status: 'active' | 'deactivated' | 'invited' } | null> {
    return this.prisma.user.findUnique({
      where: { email },
      select: { id: true, status: true },
    });
  }

  /** Профиль без прав: их даёт порт ролей (прямые роли ∪ подразделение и предки). */
  async findProfileById(id: string, tx?: TransactionClient): Promise<AuthProfile | null> {
    const client = tx ?? this.prisma;
    return client.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        displayName: true,
        status: true,
        departmentId: true,
        avatarFileId: true,
      },
    });
  }

  async updatePassword(
    userId: string,
    passwordHash: string,
    tx?: TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    await client.user.update({ where: { id: userId }, data: { passwordHash } });
  }
  async createSession(
    data: {
      userId: string;
      refreshTokenHash: string;
      userAgent: string | null;
      ip: string | null;
      expiresAt: Date;
    },
    tx?: TransactionClient,
  ): Promise<SessionRow> {
    const client = tx ?? this.prisma;
    return client.session.create({ data });
  }

  async findSessionById(id: string): Promise<SessionRow | null> {
    return this.prisma.session.findUnique({ where: { id } });
  }

  /**
   * Атомарная ротация compare-and-swap: предыдущий хэш ← текущий, текущий ←
   * новый, скользящий expiresAt — ТОЛЬКО если текущий хэш всё ещё равен
   * `expectedCurrentHash`, а сессия жива. Один UPDATE … WHERE: PostgreSQL
   * при конкурентном апдейте той же строки ждёт row-lock и перепроверяет
   * WHERE на свежей версии строки (READ COMMITTED), поэтому из двух
   * параллельных refresh одной cookie выигрывает ровно один; проигравший
   * получает false и перечитывает сессию (leeway-ветка сервиса).
   * Сырой SQL осознанно: updateMany Prisma не гарантирует один оператор
   * (исторически read-then-write по id), а CAS обязан быть одним UPDATE.
   * `updated_at` — явно (Prisma @updatedAt не даёт DEFAULT в БД, gotcha);
   * значение — часы приложения, как и у остальных записей сессии, чтобы
   * leeway-окно сравнивалось в одной шкале времени.
   */
  async rotateSessionIfCurrent(
    id: string,
    expectedCurrentHash: string,
    newHash: string,
    expiresAt: Date,
    tx?: TransactionClient,
    requireAdminElevatedUntil?: Date | null,
  ): Promise<boolean> {
    const client = tx ?? this.prisma;
    const now = new Date();
    // При выпуске `adm`-токена CAS проверяет, что параллельный disable/expire не сбросил режим (#2018).
    const adminCondition = requireAdminElevatedUntil
      ? Prisma.sql`AND admin_elevated_until = ${requireAdminElevatedUntil} AND admin_elevated_until > ${now}`
      : Prisma.empty;
    const rows = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE sessions SET
        previous_refresh_token_hash = refresh_token_hash,
        refresh_token_hash = ${newHash},
        expires_at = ${expiresAt},
        updated_at = ${now}
      WHERE id = ${id}::uuid
        AND refresh_token_hash = ${expectedCurrentHash}
        AND revoked_at IS NULL
        AND expires_at > ${now}
        ${adminCondition}
      RETURNING id
    `);
    return rows.length === 1;
  }

  async revokeSession(id: string, tx?: TransactionClient): Promise<void> {
    const client = tx ?? this.prisma;
    await client.session.update({
      where: { id },
      data: { revokedAt: new Date(), adminElevatedUntil: null },
    });
  }

  /**
   * Атомарный CAS включения «Режима администратора» на живой сессии пользователя (#2018):
   * закрывает TOCTOU-гонку между проверкой пароля (Argon2id) и параллельным logout/отзывом.
   */
  async elevateSessionAdminMode(
    id: string,
    userId: string,
    until: Date,
    tx?: TransactionClient,
  ): Promise<boolean> {
    const client = tx ?? this.prisma;
    const now = new Date();
    const rows = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE sessions
      SET admin_elevated_until = ${until}, updated_at = ${now}
      WHERE id = ${id}::uuid
        AND user_id = ${userId}::uuid
        AND revoked_at IS NULL
        AND expires_at > ${now}
      RETURNING id
    `);
    return rows.length === 1;
  }

  /**
   * Сбрасывает `admin_elevated_until = NULL` на конкретной сессии пользователя (в т.ч. в tx)
   * и возвращает прежнее значение `admin_elevated_until` (`null`, если режим не был активен, #2018).
   */
  async clearSessionAdminElevatedUntilForUser(
    id: string,
    userId: string,
    tx?: TransactionClient,
  ): Promise<Date | null> {
    const client = tx ?? this.prisma;
    const rows = await client.$queryRaw<{ prev_until: Date | null }[]>(Prisma.sql`
      UPDATE sessions s
      SET admin_elevated_until = NULL, updated_at = ${new Date()}
      FROM (
        SELECT id, admin_elevated_until
        FROM sessions
        WHERE id = ${id}::uuid AND user_id = ${userId}::uuid AND admin_elevated_until IS NOT NULL
        FOR UPDATE
      ) prev
      WHERE s.id = prev.id
      RETURNING prev.admin_elevated_until AS prev_until
    `);
    return rows[0]?.prev_until ?? null;
  }

  /** Сбрасывает `admin_elevated_until = NULL` на всех сессиях пользователя (при отзыве роли `admin`). */
  async clearUserAdminElevatedUntil(userId: string, tx?: TransactionClient): Promise<string[]> {
    const client = tx ?? this.prisma;
    const rows = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE sessions
      SET admin_elevated_until = NULL, updated_at = ${new Date()}
      WHERE user_id = ${userId}::uuid AND admin_elevated_until IS NOT NULL
      RETURNING id
    `);
    return rows.map((row) => row.id);
  }

  /** Устанавливает или сбрасывает срок «Режима администратора» на живой сессии (#2018). */
  async setSessionAdminElevatedUntil(
    id: string,
    until: Date | null,
    tx?: TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    await client.session.update({
      where: { id },
      data: { adminElevatedUntil: until },
    });
  }

  /**
   * Атомарно сбрасывает `admin_elevated_until = NULL`, только если он был установлен (#2018).
   * Возвращает `true`, если именно этот вызов снял флаг (дедупликация аудита `auth.admin_mode_expired`).
   */
  async clearSessionAdminElevatedUntilIfSet(id: string, tx?: TransactionClient): Promise<boolean> {
    const client = tx ?? this.prisma;
    const rows = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE sessions
      SET admin_elevated_until = NULL, updated_at = ${new Date()}
      WHERE id = ${id}::uuid AND admin_elevated_until IS NOT NULL
      RETURNING id
    `);
    return rows.length === 1;
  }

  /** Отзыв всех активных сессий пользователя (кроме exceptId — текущей). Возвращает отозванные id. */
  async revokeAllSessions(
    userId: string,
    exceptId?: string,
    tx?: TransactionClient,
  ): Promise<string[]> {
    const client = tx ?? this.prisma;
    const now = new Date();
    const rows = exceptId
      ? await client.$queryRaw<{ id: string }[]>(Prisma.sql`
          UPDATE sessions
          SET revoked_at = ${now}, admin_elevated_until = NULL
          WHERE user_id = ${userId}::uuid AND revoked_at IS NULL AND id <> ${exceptId}::uuid
          RETURNING id
        `)
      : await client.$queryRaw<{ id: string }[]>(Prisma.sql`
          UPDATE sessions
          SET revoked_at = ${now}, admin_elevated_until = NULL
          WHERE user_id = ${userId}::uuid AND revoked_at IS NULL
          RETURNING id
        `);
    return rows.map((row) => row.id);
  }

  /** Отзыв сессий, созданных ДО момента `before` (смена пароля, #101).
   *  Идемпотентно возвращает также уже отозванные в окне жизни access-JWT (20 мин)
   *  сессии, чтобы ретрай критичного outbox-обработчика после сбоя Redis не потерял их `sid`. */
  async revokeSessionsBefore(
    userId: string,
    before: Date,
    tx?: TransactionClient,
  ): Promise<string[]> {
    const client = tx ?? this.prisma;
    const now = new Date();
    const recentCutoff = new Date(Math.min(before.getTime(), now.getTime()) - 20 * 60_000);
    const rows = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
      WITH newly_revoked AS (
        UPDATE sessions
        SET revoked_at = ${now}, admin_elevated_until = NULL
        WHERE user_id = ${userId}::uuid AND revoked_at IS NULL AND created_at <= ${before}
        RETURNING id
      )
      SELECT id FROM newly_revoked
      UNION
      SELECT id FROM sessions
      WHERE user_id = ${userId}::uuid
        AND created_at <= ${before}
        AND revoked_at >= ${recentCutoff}
        AND expires_at > ${now}
    `);
    return rows.map((row) => row.id);
  }

  /**
   * Отзывает чужие сессии пользователя (кроме `exceptId`), созданные ДО момента `before` (#2043).
   * Возвращает отдельно только что отозванные (`newlyRevokedIds`) и полный список отозванных
   * в 20-минутном окне (`allRevokedIds`), чтобы критичный outbox-обработчик при ретраях после
   * сбоя Redis не дублировал `USER_SESSIONS_REVOKED` и при этом гарантированно дозаписывал все `sid`.
   */
  async revokeOtherSessionsBefore(
    userId: string,
    before: Date,
    exceptId: string,
    tx?: TransactionClient,
  ): Promise<{ newlyRevokedIds: string[]; allRevokedIds: string[] }> {
    const client = tx ?? this.prisma;
    const now = new Date();
    const recentCutoff = new Date(Math.min(before.getTime(), now.getTime()) - 20 * 60_000);
    const rows = await client.$queryRaw<{ id: string; is_new: boolean }[]>(Prisma.sql`
      WITH newly_revoked AS (
        UPDATE sessions
        SET revoked_at = ${now}, admin_elevated_until = NULL
        WHERE user_id = ${userId}::uuid
          AND revoked_at IS NULL
          AND created_at <= ${before}
          AND id <> ${exceptId}::uuid
        RETURNING id
      )
      SELECT id, true AS is_new FROM newly_revoked
      UNION
      SELECT id, false AS is_new FROM sessions
      WHERE user_id = ${userId}::uuid
        AND created_at <= ${before}
        AND id <> ${exceptId}::uuid
        AND revoked_at >= ${recentCutoff}
        AND expires_at > ${now}
        AND id NOT IN (SELECT id FROM newly_revoked)
    `);
    const newlyRevokedIds: string[] = [];
    const allRevokedIds: string[] = [];
    for (const row of rows) {
      allRevokedIds.push(row.id);
      if (row.is_new) newlyRevokedIds.push(row.id);
    }
    return { newlyRevokedIds, allRevokedIds };
  }

  /** Активные сессии пользователя для списка «Мои сессии». */
  async listActiveSessions(userId: string): Promise<SessionRow[]> {
    return this.prisma.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }
}
