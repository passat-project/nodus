import type { DeciderTaskRow } from './task-decider-facts.js';

/** TTL кэша видимости решающего: фиды терпят окно, карточка — тоже (5 с). */
const CACHE_TTL_MS = 5_000;
/** TTL общего кэша задач-кандидатов между сотрудниками (3 с, PERF-04). */
const CANDIDATES_TTL_MS = 3_000;
/** Потолок записей кэша решающих в памяти (защита от утечек при росте штата). */
const MAX_CACHE_ENTRIES = 500;

/** Реестр живых хранилищ кэша TaskDeciders (TasksModule + TasksPortsModule) для единого сброса (#1616). */
const liveStores = new Set<WeakRef<TaskDecidersCacheStore>>();

/** Сбрасывает кэш решающих и кандидатов во всех инстансах сервиса после мутации задачи. */
export function invalidateAllTaskDecidersCaches(userIds?: readonly string[]): void {
  for (const ref of liveStores) {
    const store = ref.deref();
    if (!store) {
      liveStores.delete(ref);
      continue;
    }
    store.invalidate(userIds);
  }
}

/**
 * Хранилище TTL-кэшей и single-flight обещаний `TaskDeciders` (#1616, PERF-04):
 * инкапсулирует кэш `taskIdsFor`, общий кэш кандидатов и эпоху инвалидации.
 */
export class TaskDecidersCacheStore {
  private readonly cache = new Map<string, { expiresAt: number; ids: string[] }>();
  private readonly inFlight = new Map<string, Promise<string[]>>();
  private candidatesCache: { key: string; expiresAt: number; rows: DeciderTaskRow[] } | null = null;
  private readonly candidatesInFlight = new Map<string, Promise<DeciderTaskRow[]>>();
  /** Эпоха инвалидации: не даёт протухшему параллельному расчёту перезаписать свежий кэш. */
  private cacheEpoch = 0;

  constructor() {
    liveStores.add(new WeakRef(this));
  }

  /** Сброс кэша решающих и списка кандидатов (точечно по userIds или полностью). */
  invalidate(userIds?: readonly string[]): void {
    this.cacheEpoch += 1;
    this.candidatesCache = null;
    this.candidatesInFlight.clear();
    if (userIds && userIds.length > 0) {
      for (const userId of userIds) {
        this.cache.delete(userId);
        this.inFlight.delete(userId);
      }
    } else {
      this.cache.clear();
      this.inFlight.clear();
    }
  }

  /** Возвращает или вычисляет через single-flight список задач решающего. */
  async getOrComputeTaskIds(
    actorId: string,
    compute: (startEpoch: number) => Promise<string[]>,
  ): Promise<string[]> {
    const cached = this.cache.get(actorId);
    if (cached && cached.expiresAt > Date.now()) return cached.ids;
    const pending = this.inFlight.get(actorId);
    if (pending) return pending;

    const startEpoch = this.cacheEpoch;
    const promise = compute(startEpoch)
      .then((ids) => this.remember(actorId, ids, startEpoch))
      .finally(() => {
        this.inFlight.delete(actorId);
      });
    this.inFlight.set(actorId, promise);
    return promise;
  }

  /** Общий короткий кэш + single-flight загрузки задач-кандидатов для всех сотрудников. */
  async getOrLoadCandidates(
    key: string,
    load: () => Promise<DeciderTaskRow[]>,
  ): Promise<DeciderTaskRow[]> {
    if (this.candidatesCache?.key === key && this.candidatesCache.expiresAt > Date.now()) {
      return this.candidatesCache.rows;
    }
    const pending = this.candidatesInFlight.get(key);
    if (pending) return pending;
    const startEpoch = this.cacheEpoch;
    const promise = load()
      .then((rows) => {
        if (this.cacheEpoch === startEpoch) {
          this.candidatesCache = { key, expiresAt: Date.now() + CANDIDATES_TTL_MS, rows };
        }
        return rows;
      })
      .finally(() => this.candidatesInFlight.delete(key));
    this.candidatesInFlight.set(key, promise);
    return promise;
  }

  private remember(actorId: string, ids: string[], startEpoch: number): string[] {
    if (this.cacheEpoch !== startEpoch) return ids;
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const now = Date.now();
      for (const [k, entry] of this.cache) {
        if (entry.expiresAt <= now) this.cache.delete(k);
      }
      if (this.cache.size >= MAX_CACHE_ENTRIES) this.cache.clear();
    }
    this.cache.set(actorId, { expiresAt: Date.now() + CACHE_TTL_MS, ids });
    return ids;
  }
}
