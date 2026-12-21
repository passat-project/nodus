import type { Redis } from 'ioredis';

/** Ключ отзыва токенов пользователя (пишет `RevokedUsersStore` apps/api, #333). */
const USER_KEY_PREFIX = 'nodus:auth:revoked-before:';
/** Ключ отзыва одиночной сессии `sid` (W1-04). */
const SID_KEY_PREFIX = 'nodus:auth:revoked-sid:';
/** Потолок горячего пути хендшейка: Redis не должен вешать подключение. */
const COMMAND_TIMEOUT_MS = 300;
/** TTL и потолок локального in-memory watermark-кэша ревокаций: перекрывает 15-мин TTL access-JWT + запас (W1-07). */
const LOCAL_WATERMARK_TTL_MS = 16 * 60 * 1_000;
const LOCAL_WATERMARK_MAX = 10_000;

export type TokenRevokedChecker = (
  userId: string,
  issuedAtSeconds: number | undefined,
  sessionId?: string | null,
) => Promise<boolean>;

/**
 * Короткий in-memory watermark ревокаций на узле gateway (W1-04, W1-07):
 * выставляется синхронно при получении события отзыва из Redis Stream ДО `disconnectSockets`,
 * чтобы реконнект со старым JWT не проскочил при мигании Redis или гонке записей.
 */
export class LocalRevocationCache {
  private readonly users = new Map<string, { cutoffSec: number; expiresAt: number }>();
  private readonly sessions = new Map<string, number>();

  markUserRevoked(userId: string, cutoffSec: number, now = Date.now()): void {
    const key = userId.toLowerCase();
    const prev = this.users.get(key);
    const nextCutoff =
      prev && prev.expiresAt > now ? Math.max(prev.cutoffSec, cutoffSec) : cutoffSec;
    if (!this.users.has(key) && this.users.size >= LOCAL_WATERMARK_MAX) {
      const oldest = this.users.keys().next().value;
      if (oldest !== undefined) this.users.delete(oldest);
    }
    this.users.set(key, { cutoffSec: nextCutoff, expiresAt: now + LOCAL_WATERMARK_TTL_MS });
  }

  markSessionRevoked(sessionId: string, now = Date.now()): void {
    const key = sessionId.toLowerCase();
    if (!this.sessions.has(key) && this.sessions.size >= LOCAL_WATERMARK_MAX) {
      const oldest = this.sessions.keys().next().value;
      if (oldest !== undefined) this.sessions.delete(oldest);
    }
    this.sessions.set(key, now + LOCAL_WATERMARK_TTL_MS);
  }

  isRevoked(
    userId: string,
    issuedAtSeconds: number | undefined,
    sessionId?: string | null,
    now = Date.now(),
  ): boolean {
    if (sessionId) {
      const sidExp = this.sessions.get(sessionId.toLowerCase());
      if (sidExp !== undefined) {
        if (sidExp > now) return true;
        this.sessions.delete(sessionId.toLowerCase());
      }
    }
    const userKey = userId.toLowerCase();
    const entry = this.users.get(userKey);
    if (!entry) return false;
    if (entry.expiresAt <= now) {
      this.users.delete(userKey);
      return false;
    }
    return issuedAtSeconds === undefined || issuedAtSeconds <= entry.cutoffSec;
  }
}

/**
 * Стоп-лист access-токенов на хендшейке gateway (#101, W1-04):
 * проверяет `revoked-before:<userId>` и `revoked-sid:<sid>` одним `MGET` на
 * отдельном неблокирующем Redis-клиенте (таймаут 300 мс, fail-open при отказе Redis).
 */
export function createTokenRevokedChecker(redis: Redis): TokenRevokedChecker {
  return async (userId, issuedAtSeconds, sessionId) => {
    if (redis.status !== 'ready') return false;
    let timer: NodeJS.Timeout | undefined;
    try {
      const userKey = `${USER_KEY_PREFIX}${userId.toLowerCase()}`;
      const fetchValues = async (): Promise<[string | null, string | null]> => {
        if (sessionId && typeof redis.mget === 'function') {
          const [u, s] = await redis.mget(userKey, `${SID_KEY_PREFIX}${sessionId.toLowerCase()}`);
          return [u ?? null, s ?? null];
        }
        const u = await redis.get(userKey);
        const s = sessionId ? await redis.get(`${SID_KEY_PREFIX}${sessionId.toLowerCase()}`) : null;
        return [u, s];
      };
      const [userRaw, sidRaw] = await Promise.race([
        fetchValues(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), COMMAND_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
      if (sidRaw !== null) return true;
      if (userRaw === null) return false;
      return issuedAtSeconds === undefined || issuedAtSeconds <= Number(userRaw);
    } catch (error) {
      console.error('[gateway] revoked-before check failed:', error);
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
