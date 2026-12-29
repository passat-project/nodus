import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { runRedisCommand } from '../../core/redis/redis-command.js';
import { REDIS_CLIENT } from '../../core/redis/redis.module.js';
import { AuthRepository } from './auth.repository.js';
import { getAuthConfig } from './auth.config.js';

/** Запас к моменту деактивации: `createdAt` события — начало транзакции в
 *  часах PG, а refresh/login, прочитавший статус до её коммита, подпишет
 *  токен на миллисекунды позже (`iat` — часы Node, точность — секунда). */
const REVOKE_MARGIN_SECONDS = 5;
const ERROR_EVERY_MS = 60_000;

/** Условный сброс `admin-exp:<sid>` в `'0'` для асинхронного outbox (#2018):
 *  не затирает более новое повторное включение режима админа (`cur > maxAdmExpSec`). */
const SET_ADMIN_OFF_IF_LE_SCRIPT = `
local cur = redis.call('GET', KEYS[1])
if (not cur) or cur == '0' or (tonumber(cur) and tonumber(cur) <= tonumber(ARGV[1])) then
  redis.call('SET', KEYS[1], '0', 'EX', ARGV[2])
end
return 1`;

/** SET только вперёд: повтор старого события (бэкофф диспетчера) не
 *  откатывает момент более позднего увольнения. */
const SET_MAX_SCRIPT = `
local cur = tonumber(redis.call('GET', KEYS[1]))
if (not cur) or tonumber(ARGV[1]) > cur then
  redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
end
return 1`;

/**
 * Отзыв действующих access-токенов уволенного сотрудника (#333). Access-JWT
 * stateless (15 мин), поэтому после деактивации нужен стоп-лист:
 * `nodus:auth:revoked-before:<userId>` = момент деактивации + запас (секунды
 * epoch). Токен с `iat` не позже этого момента отвергается. TTL записи = TTL
 * access-токена + запас: к её истечению все токены, выданные до
 * деактивации, умерли сами, а новые не выдаются (вход и refresh проверяют
 * статус, сессии отозваны). Повторная активация не требует снятия записи:
 * новые токены выпущены позже (кроме первых секунд запаса — один 401 и
 * refresh).
 *
 * Недоступный Redis: проверка — запасная по статусу пользователя в БД
 * (деактивирован → токен отозван), лог `error` не чаще раза в минуту
 * (AUD-006). БД тоже недоступна — пропуск (fail-open): отказ Redis не должен
 * превращаться в отказ портала. Запись — ошибка: диспетчер повторит событие
 * с бэкоффом, а не повиснет.
 */
@Injectable()
export class RevokedUsersStore {
  private readonly ttlSeconds = getAuthConfig().accessTtlSeconds + 60;
  private lastErrorAt = 0;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly logger: PinoLogger,
    private readonly authRepository: AuthRepository,
  ) {
    this.logger.setContext(RevokedUsersStore.name);
  }

  private key(userId: string): string {
    // Канонический UUID в нижнем регистре: ParseUUIDPipe пропускает верхний,
    // иначе маркер роли/подразделения не совпал бы с `sub` токена (#101).
    return `nodus:auth:revoked-before:${userId.toLowerCase()}`;
  }

  private sessionKey(sessionId: string): string {
    return `nodus:auth:revoked-sid:${sessionId.toLowerCase()}`;
  }

  /** Ключ позитивного кэша активного окна «Режима администратора» `admExp` для `sid` (#2018). */
  private adminExpKey(sessionId: string): string {
    return `nodus:auth:admin-exp:${sessionId.toLowerCase()}`;
  }

  /**
   * Отзыв всех токенов пользователя, выданных не позже `at + marginSeconds`.
   * По умолчанию `marginSeconds = 5` (деактивация, reset-ссылка, logoutAll — страхует
   * гонку commit/refresh). Для смены ролей/прав передаётся `marginSeconds: 0` (закрывает
   * 1-секундное окно без 5-секундного шторма), а для смены пароля с сохранением текущей
   * сессии / авто-входа — `marginSeconds: -1` в паре с отзывом чужих сессий по `sid` (W1-03).
   */
  async revoke(
    userId: string,
    at: Date = new Date(),
    options?: { marginSeconds?: number },
  ): Promise<void> {
    const margin = options?.marginSeconds ?? REVOKE_MARGIN_SECONDS;
    const seconds = Math.floor(at.getTime() / 1000) + margin;
    await runRedisCommand(this.redis, () =>
      this.redis.eval(
        SET_MAX_SCRIPT,
        1,
        this.key(userId),
        String(seconds),
        String(this.ttlSeconds),
      ),
    );
  }

  /** Отзыв access-токенов конкретной сессии `sid` (`logout` / `DELETE /auth/sessions/:id`, W1-04). */
  async revokeSession(sessionId: string): Promise<void> {
    await runRedisCommand(this.redis, () =>
      this.redis.set(this.sessionKey(sessionId), '1', 'EX', this.ttlSeconds),
    );
  }

  /**
   * Записывает активное окно `admExp` (epoch seconds) режима администратора для `sid` (#2018).
   * Привязка к конкретному `admExp` исключает «воскрешение» старых `adm`-JWT после повторного enable.
   */
  async setAdminModeExp(sessionId: string, admExpSeconds: number): Promise<void> {
    await runRedisCommand(this.redis, () =>
      this.redis.set(this.adminExpKey(sessionId), String(admExpSeconds), 'EX', this.ttlSeconds),
    );
  }

  /** Помечает «Режим администратора» для `sid` немедленно выключенным (`'0'`, #2018). */
  async setAdminModeOff(sessionId: string): Promise<void> {
    await runRedisCommand(this.redis, () =>
      this.redis.set(this.adminExpKey(sessionId), '0', 'EX', this.ttlSeconds),
    );
  }

  /**
   * Условно гасит `admin-exp:<sid>` в `'0'`, только если записанное окно не новее `maxAdmExpSec` (#2018).
   * Защищает от рассинхрона PG↔Redis при запоздалой доставке outbox после смены пароля.
   */
  async setAdminModeOffIfBefore(sessionId: string, maxAdmExpSec: number): Promise<void> {
    await runRedisCommand(this.redis, () =>
      this.redis.eval(
        SET_ADMIN_OFF_IF_LE_SCRIPT,
        1,
        this.adminExpKey(sessionId),
        String(maxAdmExpSec),
        String(this.ttlSeconds),
      ),
    );
  }

  /**
   * Позитивная проверка `adm`-токена: сверяет `expectedAdmExpSeconds` с активным окном сессии `sid`.
   * - Redis `'0'` → `{ valid: false, alreadyOff: true }` (быстрый отказ без повторных записей);
   * - Redis === `expectedAdmExpSeconds` → `{ valid: true, alreadyOff: false }`;
   * - Redis === другое число → `{ valid: false, alreadyOff: false }` (устаревшее окно активации);
   * - промах Redis (`null`, рестарт/сбой) → **fail-closed** сверка `sessions.admin_elevated_until` в БД
   *   с прогревом Redis; при ошибке БД возвращает `{ valid: false, alreadyOff: true }` (#2018).
   */
  async isAdminSessionValid(
    sessionId: string,
    expectedAdmExpSeconds: number,
  ): Promise<{ valid: boolean; alreadyOff: boolean }> {
    let raw: string | null = null;
    try {
      raw = await runRedisCommand(this.redis, () => this.redis.get(this.adminExpKey(sessionId)));
    } catch (error) {
      this.errorThrottled(error);
    }

    if (raw === '0') return { valid: false, alreadyOff: true };
    if (raw !== null) {
      return { valid: raw === String(expectedAdmExpSeconds), alreadyOff: false };
    }

    try {
      if (typeof this.authRepository.findSessionById !== 'function') {
        return { valid: false, alreadyOff: true };
      }
      const session = await this.authRepository.findSessionById(sessionId);
      if (
        !session ||
        session.revokedAt !== null ||
        !session.adminElevatedUntil ||
        session.adminElevatedUntil <= new Date()
      ) {
        return { valid: false, alreadyOff: true };
      }
      const dbExpSec = Math.floor(session.adminElevatedUntil.getTime() / 1000);
      if (dbExpSec !== expectedAdmExpSeconds) {
        return { valid: false, alreadyOff: false };
      }
      await this.setAdminModeExp(sessionId, dbExpSec).catch(() => undefined);
      return { valid: true, alreadyOff: false };
    } catch {
      return { valid: false, alreadyOff: true };
    }
  }

  /** Токен отозван, если выдан до отсечки пользователя ИЛИ принадлежит отозванной сессии `sid`. */
  async isRevoked(
    userId: string,
    issuedAtSeconds: number | undefined,
    sessionId?: string,
  ): Promise<boolean> {
    let userRaw: string | null;
    let sidRaw: string | null = null;
    try {
      if (sessionId && typeof this.redis.mget === 'function') {
        const [u, s] = await runRedisCommand(this.redis, () =>
          this.redis.mget(this.key(userId), this.sessionKey(sessionId)),
        );
        userRaw = u ?? null;
        sidRaw = s ?? null;
      } else {
        userRaw = await runRedisCommand(this.redis, () => this.redis.get(this.key(userId)));
        if (sessionId) {
          sidRaw = await runRedisCommand(this.redis, () =>
            this.redis.get(this.sessionKey(sessionId)),
          );
        }
      }
    } catch (error) {
      this.errorThrottled(error);
      return this.isRevokedInDb(userId, sessionId);
    }
    if (sidRaw !== null) return true;
    if (userRaw === null) return false;
    return issuedAtSeconds === undefined || issuedAtSeconds <= Number(userRaw);
  }

  /** Запасной источник при недоступном Redis (AUD-006, W1-04): статус пользователя
   *  и признак отзыва конкретной сессии `sid` в БД. Ошибка БД — fail-open. */
  private async isRevokedInDb(userId: string, sessionId?: string): Promise<boolean> {
    try {
      const profile = await this.authRepository.findProfileById(userId);
      if (!profile || profile.status !== 'active') return true;
      if (sessionId && typeof this.authRepository.findSessionById === 'function') {
        const session = await this.authRepository.findSessionById(sessionId);
        if (!session || session.revokedAt !== null) return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  private errorThrottled(error: unknown): void {
    const now = Date.now();
    if (now - this.lastErrorAt < ERROR_EVERY_MS) return;
    this.lastErrorAt = now;
    this.logger.error(
      { err: error },
      'revoked-users: Redis недоступен, проверка стоп-листа по статусу в БД',
    );
  }
}
