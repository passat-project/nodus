import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { runRedisCommand } from '../../core/redis/redis-command.js';
import { REDIS_CLIENT } from '../../core/redis/redis.module.js';

/** Порог IP-троттлинга: ≤ 10 запросов за 15 минут (HTTP 429, #1486). */
const IP_WINDOW_SECONDS = 15 * 60;
const IP_MAX_REQUESTS = 10;

/** Порог email-троттлинга: не чаще 1 письма / 2 минуты и ≤ 5 писем / час (тихий 200, #1486). */
const EMAIL_COOLDOWN_SECONDS = 120;
const EMAIL_HOUR_WINDOW_SECONDS = 60 * 60;
const EMAIL_HOUR_MAX_REQUESTS = 5;

/** Потолок локального кэша на случай отказа Redis (защита памяти, Л1 C1). */
const MAX_LOCAL_ENTRIES = 10_000;
const ERROR_EVERY_MS = 60_000;

interface LocalWindowState {
  count: number;
  expiresAt: number;
}

/** Атомарный INCR+EXPIRE: сбой между командами не оставит вечный ключ. */
const INCR_WITH_TTL_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return count`;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Двухуровневый троттлинг публичного «Забыли пароль?» (#1486):
 * 1) по IP клиента (`nodus:dir:pwd_reset_ip:<sha256(ip)>`, ≤ 10 / 15 мин → 429);
 * 2) по нормализованному email: сначала атомарный cooldown 120 с (`SET NX EX 120`),
 *    и ТОЛЬКО если cooldown свободен — часовой кап ≤ 5 / час (тихий 200, анти-enumeration).
 * При падении Redis защита не отключается: работает in-memory `Map` с тем же TTL,
 * потолком `MAX_LOCAL_ENTRIES` (удаление просроченных → FIFO) и error-логом раз в 60 с.
 */
@Injectable()
export class PasswordResetThrottleService {
  private readonly localIp = new Map<string, LocalWindowState>();
  private readonly localCooldown = new Map<string, number>();
  private readonly localHourly = new Map<string, LocalWindowState>();
  private lastErrorAt = 0;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PasswordResetThrottleService.name);
  }

  /**
   * Потребляет 1 единицу IP-квоты.
   * Возвращает `true`, если запрос разрешён; `false` — превышен лимит (HTTP 429).
   */
  async consumeIp(ip: string): Promise<boolean> {
    const normalized = ip.trim() || 'unknown';
    const key = `nodus:dir:pwd_reset_ip:${sha256(normalized)}`;
    try {
      const count = Number(
        await runRedisCommand(this.redis, () =>
          this.redis.eval(INCR_WITH_TTL_SCRIPT, 1, key, String(IP_WINDOW_SECONDS)),
        ),
      );
      return count <= IP_MAX_REQUESTS;
    } catch (error) {
      this.errorThrottled(error);
      return this.consumeLocalWindow(this.localIp, key, IP_WINDOW_SECONDS, IP_MAX_REQUESTS);
    }
  }

  /**
   * Потребляет квоту по нормализованному email (до ветвления по существованию юзера!).
   * Возвращает `true`, если разрешено выпустить токен и отправить письмо;
   * `false` — сработал 2-минутный cooldown или часовой лимит (API вернёт тихий 200 OK).
   */
  async consumeEmail(email: string): Promise<boolean> {
    const normalized = email.trim().toLowerCase();
    const digest = sha256(normalized);
    const cdKey = `nodus:dir:pwd_reset_cd:${digest}`;
    const hrKey = `nodus:dir:pwd_reset_hr:${digest}`;

    try {
      const locked = await runRedisCommand(this.redis, () =>
        this.redis.set(cdKey, '1', 'EX', EMAIL_COOLDOWN_SECONDS, 'NX'),
      );
      if (locked !== 'OK') {
        return false;
      }
      const hourCount = Number(
        await runRedisCommand(this.redis, () =>
          this.redis.eval(INCR_WITH_TTL_SCRIPT, 1, hrKey, String(EMAIL_HOUR_WINDOW_SECONDS)),
        ),
      );
      return hourCount <= EMAIL_HOUR_MAX_REQUESTS;
    } catch (error) {
      this.errorThrottled(error);
      if (!this.acquireLocalCooldown(cdKey, EMAIL_COOLDOWN_SECONDS)) {
        return false;
      }
      return this.consumeLocalWindow(
        this.localHourly,
        hrKey,
        EMAIL_HOUR_WINDOW_SECONDS,
        EMAIL_HOUR_MAX_REQUESTS,
      );
    }
  }

  /** Локальный захват cooldown (аналог `SET NX EX`) с очисткой просроченных и FIFO cap. */
  private acquireLocalCooldown(key: string, ttlSeconds: number): boolean {
    const now = Date.now();
    const existing = this.localCooldown.get(key);
    if (existing !== undefined && existing > now) {
      return false;
    }
    // Удаляем просроченный ключ до set, чтобы порядок вставки в Map оставался строго монотонным по expiresAt.
    if (existing !== undefined) this.localCooldown.delete(key);
    this.evictNumberMapIfNeeded(this.localCooldown, now);
    this.localCooldown.set(key, now + ttlSeconds * 1_000);
    return true;
  }

  /** Локальный счётчик окна (аналог `INCR+EXPIRE`) с очисткой просроченных и FIFO cap. */
  private consumeLocalWindow(
    map: Map<string, LocalWindowState>,
    key: string,
    ttlSeconds: number,
    maxCount: number,
  ): boolean {
    const now = Date.now();
    const entry = map.get(key);
    if (!entry || entry.expiresAt <= now) {
      if (entry) map.delete(key);
      this.evictWindowMapIfNeeded(map, now);
      map.set(key, { count: 1, expiresAt: now + ttlSeconds * 1_000 });
      return 1 <= maxCount;
    }
    entry.count += 1;
    return entry.count <= maxCount;
  }

  private evictWindowMapIfNeeded(map: Map<string, LocalWindowState>, now: number): void {
    if (map.size < MAX_LOCAL_ENTRIES) return;
    // Порядок вставки в каждой карте монотонен по expiresAt (TTL константен) — прерываем на первой живой записи.
    for (const [k, v] of map) {
      if (v.expiresAt > now) break;
      map.delete(k);
    }
    while (map.size >= MAX_LOCAL_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  private evictNumberMapIfNeeded(map: Map<string, number>, now: number): void {
    if (map.size < MAX_LOCAL_ENTRIES) return;
    for (const [k, exp] of map) {
      if (exp > now) break;
      map.delete(k);
    }
    while (map.size >= MAX_LOCAL_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  private errorThrottled(error: unknown): void {
    const now = Date.now();
    if (now - this.lastErrorAt < ERROR_EVERY_MS) return;
    this.lastErrorAt = now;
    this.logger.error(
      { err: error },
      'password-reset-throttle: Redis недоступен, защита работает запасным счётчиком в памяти',
    );
  }
}
