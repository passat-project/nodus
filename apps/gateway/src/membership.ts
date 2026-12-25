import { Pool } from 'pg';
import type { UserRef } from '@nodus/contracts';

/**
 * READ-ONLY доступ gateway к Postgres api — осознанное исключение I3/I6
 * (зафиксировано в README gateway и спеке #104): gateway не тянет Nest/Prisma
 * ради двух SELECT-ов, но и не пишет в чужие таблицы никогда.
 */
export interface MembershipStore {
  isMember(userId: string, conversationId: string): Promise<boolean>;
  /** Точечная проверка членства на выделенном fanout-пуле (не делит `joinPool`
   *  клиентских `conv:join`, W1-12) — для адресных событий `chat.message_read` (#1880). */
  isMemberForFanout?(userId: string, conversationId: string): Promise<boolean>;
  /** Участники беседы — user-комнаты для событий, меняющих список бесед. */
  memberIds(conversationId: string): Promise<string[]>;
  /** Профиль для presence-entries (кэш TTL). */
  userRef(userId: string): Promise<UserRef | null>;
  /** Пакетное чтение профилей для snapshot (убирает N+1 в PresenceTracker). */
  userRefs?(userIds: readonly string[]): Promise<Map<string, UserRef>>;
  /** Сброс кэша участников беседы при добавлении/исключении участника. */
  invalidateConversation?(conversationId: string): void;
}

/** Статус учётки на хендшейке (#320): деактивация рвёт открытые сокеты
 *  событием, но access-JWT живёт до 15 минут — без проверки статуса новый
 *  хендшейк деактивированного прошёл бы. Один SELECT на подключение, без кэша
 *  (кэш вернул бы окно, которое проверка закрывает). */
export interface UserStatusReader {
  isActiveUser(userId: string): Promise<boolean>;
}

const USER_REF_TTL_MS = 5 * 60_000;
/** Потолок кэшей gateway для предсказуемого потребления памяти (#1431). */
const USER_REF_CACHE_MAX = 5_000;
const MEMBER_IDS_CACHE_MAX = 5_000;
/** Короткий TTL кэша участников беседы (#1431): снимает нагрузку PG на LIST_EVENTS/typing;
 *  инвалидируется мгновенно по событиям chat.member_added/member_removed. */
const MEMBER_IDS_TTL_MS = 30_000;
/** Пул fanout/хендшейков/presence (изолирован от клиентского `conv:join`, W1-12). */
const POOL_MAX = 8;
/** Выделенный пул для клиентских проверок `conv:join` (`isMember`), чтобы флуд не стопорил fanout (W1-12). */
const JOIN_POOL_MAX = 4;
/** Таймауты пула Postgres в gateway: сбой БД не должен бесконечно вешать хендшейки. */
const POOL_CONNECTION_TIMEOUT_MS = 5_000;
const POOL_STATEMENT_TIMEOUT_MS = 5_000;

interface UserRefRow {
  id: string;
  display_name: string;
  avatar_url: string | null;
}

export class PgMembershipStore implements MembershipStore, UserStatusReader {
  private readonly joinPool: Pool;
  private readonly pool: Pool;
  private readonly refCache = new Map<string, { ref: UserRef | null; expiresAt: number }>();
  /** Singleflight для профилей пользователей: исключает дубли SELECT при рестарте. */
  private readonly refInFlight = new Map<string, Promise<UserRef | null>>();
  /** Кэш состава участников бесед (короткий TTL + явная инвалидация по событиям). */
  private readonly membersCache = new Map<string, { ids: string[]; expiresAt: number }>();
  /** Singleflight для memberIds с ключом `${conversationId}:${epoch}` (защита от отравления кэша). */
  private readonly membersInFlight = new Map<string, Promise<string[]>>();
  /** Поколения инвалидации по беседам: растут в `invalidateConversation` (#1431). */
  private readonly memberEpochs = new Map<string, number>();

  constructor(databaseUrl: string) {
    this.joinPool = new Pool({
      connectionString: databaseUrl,
      max: JOIN_POOL_MAX,
      connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
      statement_timeout: POOL_STATEMENT_TIMEOUT_MS,
    });
    this.joinPool.on('error', (error: unknown) => {
      console.error('[gateway] pg joinPool idle error:', error);
    });
    this.pool = new Pool({
      connectionString: databaseUrl,
      max: POOL_MAX,
      connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
      statement_timeout: POOL_STATEMENT_TIMEOUT_MS,
    });
    // Ошибка idle-соединения при рестарте/обрыве Postgres не должна ронять
    // весь процесс WS-gateway через Unhandled 'error' event.
    this.pool.on('error', (error: unknown) => {
      console.error('[gateway] pg pool idle error:', error);
    });
  }

  async isMember(userId: string, conversationId: string): Promise<boolean> {
    const { rows } = await this.joinPool.query(
      'SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1',
      [conversationId, userId],
    );
    return rows.length > 0;
  }

  async isMemberForFanout(userId: string, conversationId: string): Promise<boolean> {
    const { rows } = await this.pool.query(
      'SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1',
      [conversationId, userId],
    );
    return rows.length > 0;
  }

  async memberIds(conversationId: string): Promise<string[]> {
    const now = Date.now();
    const cached = this.membersCache.get(conversationId);
    if (cached && cached.expiresAt > now) {
      return cached.ids;
    }
    const epochAtStart = this.memberEpochs.get(conversationId) ?? 0;
    const inflightKey = `${conversationId}:${epochAtStart}`;
    const inflight = this.membersInFlight.get(inflightKey);
    if (inflight) {
      return inflight;
    }
    const request = this.pool
      .query<{ user_id: string }>(
        'SELECT user_id FROM conversation_members WHERE conversation_id = $1',
        [conversationId],
      )
      .then(({ rows }) => {
        const ids = rows.map((row) => row.user_id);
        // Не кладём устаревший снимок в кэш, если за время SQL пришла инвалидация участника.
        if ((this.memberEpochs.get(conversationId) ?? 0) === epochAtStart) {
          if (this.membersCache.size >= MEMBER_IDS_CACHE_MAX) {
            const oldest = this.membersCache.keys().next().value;
            if (oldest !== undefined) this.membersCache.delete(oldest);
          }
          this.membersCache.set(conversationId, { ids, expiresAt: Date.now() + MEMBER_IDS_TTL_MS });
        }
        return ids;
      })
      .finally(() => {
        this.membersInFlight.delete(inflightKey);
      });
    this.membersInFlight.set(inflightKey, request);
    return request;
  }

  invalidateConversation(conversationId: string): void {
    this.memberEpochs.set(conversationId, (this.memberEpochs.get(conversationId) ?? 0) + 1);
    this.membersCache.delete(conversationId);
  }

  async isActiveUser(userId: string): Promise<boolean> {
    const { rows } = await this.pool.query<{ status: string }>(
      'SELECT status FROM users WHERE id = $1',
      [userId],
    );
    return rows[0]?.status === 'active';
  }

  async userRef(userId: string): Promise<UserRef | null> {
    const cached = this.refCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.ref;
    }
    const inflight = this.refInFlight.get(userId);
    if (inflight) {
      return inflight;
    }
    const request = this.pool
      .query<UserRefRow>('SELECT id, display_name, avatar_url FROM users WHERE id = $1', [userId])
      .then(({ rows }) => {
        const row = rows[0];
        const ref = row
          ? { id: row.id, displayName: row.display_name, avatarUrl: row.avatar_url }
          : null;
        if (this.refCache.size >= USER_REF_CACHE_MAX) {
          const oldest = this.refCache.keys().next().value;
          if (oldest !== undefined) this.refCache.delete(oldest);
        }
        this.refCache.set(userId, { ref, expiresAt: Date.now() + USER_REF_TTL_MS });
        return ref;
      })
      .finally(() => {
        this.refInFlight.delete(userId);
      });
    this.refInFlight.set(userId, request);
    return request;
  }

  /** Пакетная загрузка профилей с переиспользованием refCache (#1431). */
  async userRefs(userIds: readonly string[]): Promise<Map<string, UserRef>> {
    const result = new Map<string, UserRef>();
    const missing: string[] = [];
    const now = Date.now();
    for (const userId of userIds) {
      const cached = this.refCache.get(userId);
      if (cached && cached.expiresAt > now) {
        if (cached.ref) result.set(userId, cached.ref);
      } else {
        missing.push(userId);
      }
    }
    if (missing.length === 0) return result;
    const uniqueMissing = [...new Set(missing)];
    const { rows } = await this.pool.query<UserRefRow>(
      'SELECT id, display_name, avatar_url FROM users WHERE id = ANY($1::uuid[])',
      [uniqueMissing],
    );
    const expiresAt = Date.now() + USER_REF_TTL_MS;
    const found = new Set<string>();
    for (const row of rows) {
      const ref: UserRef = {
        id: row.id,
        displayName: row.display_name,
        avatarUrl: row.avatar_url,
      };
      this.refCache.set(row.id, { ref, expiresAt });
      result.set(row.id, ref);
      found.add(row.id);
    }
    for (const id of uniqueMissing) {
      if (!found.has(id)) {
        this.refCache.set(id, { ref: null, expiresAt });
      }
    }
    return result;
  }

  async close(): Promise<void> {
    await Promise.all([this.pool.end(), this.joinPool.end()]);
  }
}
