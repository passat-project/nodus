import { runAfterCommit } from '../../../core/database/transaction-runner.js';
import type { DeciderTaskRow } from './task-decider-facts.js';

/** TTL кэша видимости решающего: фиды терпят окно, карточка — тоже (5 с). */
const CACHE_TTL_MS = 5_000;
/** TTL общего кэша задач-кандидатов между сотрудниками (3 с, PERF-04). */
const CANDIDATES_TTL_MS = 3_000;
/** Потолок записей кэша решающих в памяти (защита от утечек при росте штата). */
const MAX_CACHE_ENTRIES = 500;

/** Реестр живых хранилищ кэша TaskDeciders (TasksModule + TasksPortsModule) для единого сброса (#1616). */
const liveStores = new Set<WeakRef<TaskDecidersCacheStore>>();

/** Выполняет фактический сброс всех живых хранилищ кэша решающих. */
function flushAllStores(userIds?: readonly string[]): void {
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
 * Сбрасывает кэш решающих и кандидатов во всех инстансах сервиса после мутации задачи.
 * Внутри интерактивной транзакции откладывается до успешного `COMMIT` (исключает гонку
 * `invalidate-before-commit → stale refill → commit`, #1616).
 */
export function invalidateAllTaskDecidersCaches(userIds?: readonly string[]): void {
  const snapshot = userIds && userIds.length > 0 ? [...userIds] : undefined;
  runAfterCommit(() => flushAllStores(snapshot));
}

/**
 * Хранилище TTL-кэшей и single-flight обещаний `TaskDeciders` (#1616, PERF-04):
 * инкапсулирует кэш `taskIdsFor`, общий кэш кандидатов и раздельные эпохи инвалидации
 * (globalEpoch / userEpochs / candidatesEpoch), чтобы точечный сброс одного сотрудника
 * не отбрасывал кэш несвязанных пользователей.
 */
export class TaskDecidersCacheStore {
  private readonly cache = new Map<string, { expiresAt: number; ids: string[] }>();
  private readonly inFlight = new Map<string, Promise<string[]>>();
  private candidatesCache: { key: string; expiresAt: number; rows: DeciderTaskRow[] } | null = null;
  private readonly candidatesInFlight = new Map<string, Promise<DeciderTaskRow[]>>();
  private globalEpoch = 0;
  private candidatesEpoch = 0;
  private readonly userEpochs = new Map<string, number>();

  constructor() {
    liveStores.add(new WeakRef(this));
  }

  /** Сброс кэша решающих и списка кандидатов (точечно по userIds или полностью). */
  invalidate(userIds?: readonly string[]): void {
    this.candidatesEpoch += 1;
    this.candidatesCache = null;
    this.candidatesInFlight.clear();
    if (userIds && userIds.length > 0) {
      for (const userId of userIds) {
        this.userEpochs.set(userId, (this.userEpochs.get(userId) ?? 0) + 1);
        this.cache.delete(userId);
        this.inFlight.delete(userId);
      }
      if (this.userEpochs.size > MAX_CACHE_ENTRIES * 2) {
        this.globalEpoch += 1;
        this.userEpochs.clear();
      }
    } else {
      this.globalEpoch += 1;
      this.userEpochs.clear();
      this.cache.clear();
      this.inFlight.clear();
    }
  }

  /** Возвращает или вычисляет через single-flight список задач решающего. */
  async getOrComputeTaskIds(actorId: string, compute: () => Promise<string[]>): Promise<string[]> {
    const cached = this.cache.get(actorId);
    if (cached && cached.expiresAt > Date.now()) return cached.ids;
    const pending = this.inFlight.get(actorId);
    if (pending) return pending;

    const startGlobal = this.globalEpoch;
    const startUser = this.userEpochs.get(actorId) ?? 0;
    const promise = compute()
      .then((ids) => this.remember(actorId, ids, startGlobal, startUser))
      .finally(() => {
        if (this.inFlight.get(actorId) === promise) {
          this.inFlight.delete(actorId);
        }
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
    const startEpoch = this.candidatesEpoch;
    const promise = load()
      .then((rows) => {
        if (this.candidatesEpoch === startEpoch) {
          this.candidatesCache = { key, expiresAt: Date.now() + CANDIDATES_TTL_MS, rows };
        }
        return rows;
      })
      .finally(() => {
        if (this.candidatesInFlight.get(key) === promise) {
          this.candidatesInFlight.delete(key);
        }
      });
    this.candidatesInFlight.set(key, promise);
    return promise;
  }

  private remember(
    actorId: string,
    ids: string[],
    startGlobal: number,
    startUser: number,
  ): string[] {
    if (this.globalEpoch !== startGlobal || (this.userEpochs.get(actorId) ?? 0) !== startUser) {
      return ids;
    }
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
