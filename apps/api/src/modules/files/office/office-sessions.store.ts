import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { runRedisCommand } from '../../../core/redis/redis-command.js';
import { REDIS_CLIENT } from '../../../core/redis/redis.module.js';

/**
 * Реестр открытых офисных сессий (`view` и `edit`, #356, #1709):
 * - `sessions:<userId>` — все открытые ключи (`view` + `edit`) пользователя для команды `drop`;
 * - `documents:<documentKey>` — строго редакторы (`edit`) для проверки прав в колбэке;
 * - `file-sessions:<fileId>` — открытые пары `userId|documentKey` по файлу для разрыва
 *   сессий при удалении/переводе файла в корзину;
 * - `active-key:<fileId>` — единый активный `document.key` живой edit-сессии (исключает
 *   расщепление совместного редактирования после `forcesave` и коллизию ключей).
 */
const OFFICE_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const ACTIVE_KEY_TTL_SECONDS = 24 * 60 * 60;
const ERROR_EVERY_MS = 60_000;

/** Атомарно возвращает существующий активный ключ правки или записывает новый. */
const GET_OR_CREATE_ACTIVE_KEY_LUA = `
local cur = redis.call('get', KEYS[1])
if cur then
  redis.call('expire', KEYS[1], ARGV[2])
  return cur
end
redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2])
return ARGV[1]
`;

/** Атомарно удаляет активный ключ правки только если он совпадает с завершаемой сессией. */
const CLEAR_ACTIVE_KEY_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0
`;

@Injectable()
export class OfficeSessionsStore {
  private lastErrorAt = 0;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OfficeSessionsStore.name);
  }

  private userKey(userId: string): string {
    return `nodus:office:sessions:${userId}`;
  }

  private documentKey(documentKey: string): string {
    return `nodus:office:documents:${documentKey}`;
  }

  private activeEditKey(fileId: string): string {
    return `nodus:office:active-key:${fileId}`;
  }

  private fileSessionsKey(fileId: string): string {
    return `nodus:office:file-sessions:${fileId}`;
  }

  /**
   * Регистрирует открытую офисную сессию (`view` или `edit`):
   * все сессии попадают в индекс пользователя (для `drop`), а в `documents:<key>`
   * записываются только редакторы (`mode === 'edit'`).
   */
  async register(
    userId: string,
    documentKey: string,
    mode: 'view' | 'edit' = 'edit',
    fileId?: string,
  ): Promise<void> {
    try {
      await runRedisCommand(this.redis, async () => {
        const pipeline = this.redis.pipeline();
        pipeline.sadd(this.userKey(userId), documentKey);
        pipeline.expire(this.userKey(userId), OFFICE_SESSION_TTL_SECONDS);
        if (mode === 'edit') {
          pipeline.sadd(this.documentKey(documentKey), userId);
          pipeline.expire(this.documentKey(documentKey), OFFICE_SESSION_TTL_SECONDS);
        }
        if (fileId) {
          pipeline.sadd(this.fileSessionsKey(fileId), `${userId}|${documentKey}`);
          pipeline.expire(this.fileSessionsKey(fileId), OFFICE_SESSION_TTL_SECONDS);
        }
        await pipeline.exec();
      });
    } catch (error) {
      this.errorThrottled(error);
    }
  }

  /** Текущий активный ключ живой edit-сессии файла (или `null`, если правка не идёт). */
  async getActiveEditKey(fileId: string): Promise<string | null> {
    try {
      return await runRedisCommand(this.redis, () => this.redis.get(this.activeEditKey(fileId)));
    } catch (error) {
      this.errorThrottled(error);
      return null;
    }
  }

  /**
   * Возвращает единый активный `document.key` живой edit-сессии или атомарно создаёт новый
   * с уникальным суффиксом эпохи (`${fileId}.v${version}.${epoch}`), исключая повторное
   * использование ключа после отклонённого сохранения и расщепление сессии после forcesave.
   */
  async getOrCreateActiveEditKey(fileId: string, version: number): Promise<string> {
    const epoch = randomBytes(4).toString('hex');
    const candidate = `${fileId}.v${version}.${epoch}`;
    try {
      const resolved = await runRedisCommand(this.redis, () =>
        this.redis.eval(
          GET_OR_CREATE_ACTIVE_KEY_LUA,
          1,
          this.activeEditKey(fileId),
          candidate,
          String(ACTIVE_KEY_TTL_SECONDS),
        ),
      );
      return typeof resolved === 'string' && resolved.length > 0 ? resolved : candidate;
    } catch (error) {
      this.errorThrottled(error);
      return `${fileId}.v${version}`;
    }
  }

  /** Сбрасывает активный ключ правки после финального `status: 2/4` только для своей эпохи. */
  async clearActiveEditKey(fileId: string, expectedKey: string): Promise<void> {
    try {
      await runRedisCommand(this.redis, () =>
        this.redis.eval(CLEAR_ACTIVE_KEY_LUA, 1, this.activeEditKey(fileId), expectedKey),
      );
    } catch (error) {
      this.errorThrottled(error);
    }
  }

  /** Ключи документов, открытых пользователем (и `view`, и `edit`). */
  async keysOf(userId: string): Promise<string[]> {
    return runRedisCommand(this.redis, () => this.redis.smembers(this.userKey(userId)));
  }

  /** Все открытые пары `{ userId, documentKey }` конкретного файла (для разрыва при удалении). */
  async sessionsOfFile(fileId: string): Promise<Array<{ userId: string; documentKey: string }>> {
    const raw = await runRedisCommand(this.redis, () =>
      this.redis.smembers(this.fileSessionsKey(fileId)),
    );
    const result: Array<{ userId: string; documentKey: string }> = [];
    for (const entry of raw) {
      const sep = entry.indexOf('|');
      if (sep <= 0) continue;
      result.push({ userId: entry.slice(0, sep), documentKey: entry.slice(sep + 1) });
    }
    return result;
  }

  /** Снимает индекс сессий удалённого файла после разрыва. */
  async clearFileSessions(fileId: string): Promise<void> {
    await runRedisCommand(this.redis, () => this.redis.del(this.fileSessionsKey(fileId)));
  }

  /** Все пользователи, открывавшие документ в режиме правки (для колбэка). */
  async editorsOf(documentKey: string): Promise<string[]> {
    return runRedisCommand(this.redis, () => this.redis.smembers(this.documentKey(documentKey)));
  }

  /**
   * Забыть ключи пользователя после `drop`. Членство в `documents:<key>` НЕ
   * снимаем: вторая линия (колбэк) должна видеть, что в документе были
   * уволенные, даже если drop не удался. Set документа живёт TTL и не растёт
   * без границ.
   */
  async clear(userId: string): Promise<void> {
    await runRedisCommand(this.redis, () => this.redis.del(this.userKey(userId)));
  }

  private errorThrottled(error: unknown): void {
    const now = Date.now();
    if (now - this.lastErrorAt < ERROR_EVERY_MS) return;
    this.lastErrorAt = now;
    this.logger.warn(
      { err: error },
      'office sessions: Redis недоступен, сессия не попала в реестр drop',
    );
  }
}
