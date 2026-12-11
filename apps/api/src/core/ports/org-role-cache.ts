/**
 * Общий короткий TTL-кэш + singleflight для read-портов оргструктуры и ролей (#1431).
 *
 * `OrgStructureProvider` и `RoleMembershipProvider` зарегистрированы через `useClass`
 * в ~12 модулях, но в продакшне все инжектят единый синглтон `PrismaService`.
 * Хранение бакета в `WeakMap<object, OrgRoleCacheBucket>` по ключу `prisma`:
 * - объединяет кэш и дедупликацию (singleflight) всех модулей в одном процессе;
 * - мгновенно сбрасывается при событиях изменения оргструктуры/ролей (`invalidateOrgRoleCache`);
 * - полностью изолирует юнит-тесты с отдельными моками `prisma` (нет утечек между тестами).
 *
 * Транзакционные вызовы (`tx !== undefined`) кэш обходят, чтобы видеть незакоммиченные правки.
 */

const ORG_ROLE_CACHE_TTL_MS = 30_000;
const ORG_ROLE_CACHE_MAX_ENTRIES = 2_000;

/** Счётчик глобальной инвалидации кэша: растёт при событиях `directory.*` без импорта PrismaService в обработчиках. */
let globalEpoch = 0;

interface CacheEntry {
  value: unknown;
  expiresAt: number;
  epoch: number;
}

interface OrgRoleCacheBucket {
  entries: Map<string, CacheEntry>;
  inFlight: Map<string, Promise<unknown>>;
}

const buckets = new WeakMap<object, OrgRoleCacheBucket>();

/** Возвращает или создаёт кэш-бакет, привязанный к конкретному экземпляру PrismaService. */
function bucketFor(prisma: object): OrgRoleCacheBucket {
  let bucket = buckets.get(prisma);
  if (!bucket) {
    bucket = { entries: new Map(), inFlight: new Map() };
    buckets.set(prisma, bucket);
  }
  return bucket;
}

/**
 * Читает значение из кэша по `key` либо выполняет `loader` с дедупликацией параллельных запросов.
 * `clone` защищает закэшированное значение от случайной мутации вызывающим кодом.
 */
export async function getOrLoadOrgRoleCache<T>(
  prisma: object,
  key: string,
  loader: () => Promise<T>,
  clone: (value: T) => T = (v) => v,
): Promise<T> {
  const bucket = bucketFor(prisma);
  const now = Date.now();
  const epochAtStart = globalEpoch;
  const cached = bucket.entries.get(key);
  if (cached && cached.expiresAt > now && cached.epoch === epochAtStart) {
    return clone(cached.value as T);
  }

  // Индексируем inFlight по эпохе, чтобы после invalidateAllOrgRoleCaches()
  // новый запрос не прицепился к устаревшему параллельному SQL (#1431).
  const inFlightKey = `${epochAtStart}:${key}`;
  const pending = bucket.inFlight.get(inFlightKey) as Promise<T> | undefined;
  if (pending) {
    return clone(await pending);
  }

  const request = (async (): Promise<T> => {
    const loaded = await loader();
    // Если пока шёл SQL-запрос случилась инвалидация, не кладём устаревший снимок в кэш.
    if (globalEpoch === epochAtStart) {
      if (bucket.entries.size >= ORG_ROLE_CACHE_MAX_ENTRIES) {
        const oldest = bucket.entries.keys().next().value;
        if (oldest !== undefined) bucket.entries.delete(oldest);
      }
      bucket.entries.set(key, {
        value: loaded,
        expiresAt: Date.now() + ORG_ROLE_CACHE_TTL_MS,
        epoch: epochAtStart,
      });
    }
    return loaded;
  })().finally(() => {
    bucket.inFlight.delete(inFlightKey);
  });

  bucket.inFlight.set(inFlightKey, request);
  return clone(await request);
}

/** Полностью сбрасывает кэш оргструктуры и ролей для указанного `PrismaService`. */
export function invalidateOrgRoleCache(prisma: object): void {
  const bucket = buckets.get(prisma);
  if (!bucket) return;
  bucket.entries.clear();
  bucket.inFlight.clear();
}

/** Глобально инвалидирует все бакеты кэша оргструктуры и ролей (вызывается подписчиком событий). */
export function invalidateAllOrgRoleCaches(): void {
  globalEpoch += 1;
}
