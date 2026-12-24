import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  Permission,
  RESTRICTED_REGISTRY_ACCESS,
  registryAccessSchema,
  resolveRegistryViewerAccess,
  type RegistryAccess,
  type RegistryAccessActor,
  type RegistryViewerAccess,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../core/ports/org-structure.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import {
  LETTER_REF_READER,
  type LetterRefReader,
} from '../correspondence/ports/letter-ref-reader.port.js';
import { NODE_REF_READER, type NodeRefReader } from '../projects/ports/node-ref-reader.port.js';
import {
  PROJECT_READER,
  type ProjectActor,
  type ProjectReader,
} from '../projects/ports/project-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import { RegistryRowsRepository } from './registry-rows.repository.js';
import type { RegistryVisibilitySqlFilter } from './registry-rows.sql.js';

/** Безопасный fail-closed разбор матрицы прав реестра из JSONB. */
export function parseRegistryAccess(raw: unknown): RegistryAccess {
  const parsed = registryAccessSchema.safeParse(raw);
  return parsed.success ? parsed.data : RESTRICTED_REGISTRY_ACCESS;
}

/** TTL кэша фильтра видимости строк реестра (PERF-03: list + totals + groups за 1 проход). */
const VISIBILITY_CACHE_TTL_MS = 5_000;

/** Потолок записей in-memory кэша видимости реестров для защиты памяти. */
const VISIBILITY_CACHE_MAX_ENTRIES = 500;

/** Чанкованный батч-запрос видимости по 5000 UUID без переполнения лимита параметров PG. */
async function chunkedVisibleIds(
  ids: readonly string[],
  fn: (chunk: readonly string[]) => Promise<ReadonlySet<string>>,
): Promise<Set<string>> {
  const visible = new Set<string>();
  for (let i = 0; i < ids.length; i += 5000) {
    for (const id of await fn(ids.slice(i, i + 5000))) visible.add(id);
  }
  return visible;
}

/**
 * Сервис расчёта прав на реестры и видимости контекста строк (#636):
 * - объединяет роли (`ROLE_MEMBERSHIP_READER`) и управленческий отдел (`ORG_STRUCTURE_READER`);
 * - вычисляет `RegistryViewerAccess` единой функцией контракта;
 * - строит `RegistryVisibilitySqlFilter` (скрытые проекты, задачи, письма и осиротевшие папки)
 *   для invoker-rights фильтрации списков, итогов, CSV, пикеров и ВПР.
 */
@Injectable()
export class RegistryAccessService {
  /** Короткий TTL-кэш фильтра видимости на пару `(actor, registryId, permissions)` (PERF-03). */
  private readonly visibilityCache = new Map<
    string,
    { expiresAt: number; value: RegistryVisibilitySqlFilter }
  >();
  /** Single-flight карта параллельных вычислений видимости (PERF-03). */
  private readonly visibilityInFlight = new Map<string, Promise<RegistryVisibilitySqlFilter>>();
  /** Глобальная эпоха кэша: растёт при общей инвалидации и отсекает запись устаревших in-flight. */
  private globalCacheEpoch = 0;
  /** Персональные эпохи реестров для точечной инвалидации без отбрасывания чужих записей. */
  private readonly registryEpochs = new Map<string, number>();

  constructor(
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(TASK_REF_READER) private readonly tasks: TaskRefReader,
    @Optional() @Inject(LETTER_REF_READER) private readonly letters?: LetterRefReader,
    @Optional() @Inject(NODE_REF_READER) private readonly nodes?: NodeRefReader,
    private readonly rowsRepo?: RegistryRowsRepository,
  ) {}

  /** Сбрасывает кэш видимости и in-flight слоты (по конкретному реестру или целиком). */
  invalidateCache(registryId?: string): void {
    if (!registryId) {
      this.globalCacheEpoch += 1;
      this.visibilityCache.clear();
      this.visibilityInFlight.clear();
      this.registryEpochs.clear();
      return;
    }
    if (this.registryEpochs.size >= VISIBILITY_CACHE_MAX_ENTRIES) {
      this.globalCacheEpoch += 1;
      this.registryEpochs.clear();
    } else {
      this.registryEpochs.set(registryId, (this.registryEpochs.get(registryId) ?? 0) + 1);
    }
    const marker = `:${registryId}:`;
    for (const key of this.visibilityCache.keys()) {
      if (key.includes(marker) || key.includes(':*:')) this.visibilityCache.delete(key);
    }
    for (const key of this.visibilityInFlight.keys()) {
      if (key.includes(marker) || key.includes(':*:')) this.visibilityInFlight.delete(key);
    }
  }

  /** Собирает актора для проверки правил доступа реестра. */
  async resolveActor(actor: ProjectActor, tx?: TransactionClient): Promise<RegistryAccessActor> {
    const [roleIds, departmentId] = await Promise.all([
      this.roles.effectiveRoleIds(actor.id, tx),
      this.org.departmentOf(actor.id, tx),
    ]);
    return {
      userId: actor.id,
      departmentId,
      roleIds,
      canManage: actor.permissions.includes(Permission.WORKFLOW_MANAGE),
    };
  }

  /** Права пользователя на конкретный реестр (с учётом режима `appendOnly`). */
  viewerAccessFor(
    accessRaw: unknown,
    accessActor: RegistryAccessActor,
    opts?: { appendOnly?: boolean },
  ): RegistryViewerAccess {
    return resolveRegistryViewerAccess(parseRegistryAccess(accessRaw), accessActor, opts);
  }

  /** Фильтр контекстной видимости (с TTL/single-flight кэшем и эпохой при `!opts.fresh`). */
  async resolveVisibilityFilter(
    actor: ProjectActor,
    opts: { fresh?: boolean; registryId: string },
  ): Promise<RegistryVisibilitySqlFilter> {
    if (opts.fresh) return this.computeVisibilityFilter(actor, [opts.registryId], true);

    const cacheKey = `${actor.id}:${opts.registryId}:${[...actor.permissions].sort().join(',')}`;
    const now = Date.now();
    const cached = this.visibilityCache.get(cacheKey);
    if (cached && cached.expiresAt > now) return cached.value;

    const pending = this.visibilityInFlight.get(cacheKey);
    if (pending) return pending;

    const startGlobal = this.globalCacheEpoch;
    const startReg = this.registryEpochs.get(opts.registryId) ?? 0;

    const promise = this.computeVisibilityFilter(actor, [opts.registryId], false)
      .then((value) => {
        // Не записываем результат, если пока шёл запрос произошла инвалидация кэша.
        const stillFresh =
          this.globalCacheEpoch === startGlobal &&
          (this.registryEpochs.get(opts.registryId) ?? 0) === startReg;
        if (stillFresh) {
          if (this.visibilityCache.size >= VISIBILITY_CACHE_MAX_ENTRIES) {
            const ts = Date.now();
            for (const [k, entry] of this.visibilityCache) {
              if (entry.expiresAt <= ts) this.visibilityCache.delete(k);
            }
            if (this.visibilityCache.size >= VISIBILITY_CACHE_MAX_ENTRIES) {
              this.visibilityCache.clear();
            }
          }
          this.visibilityCache.set(cacheKey, {
            expiresAt: Date.now() + VISIBILITY_CACHE_TTL_MS,
            value,
          });
        }
        return value;
      })
      .finally(() => {
        if (this.visibilityInFlight.get(cacheKey) === promise) {
          this.visibilityInFlight.delete(cacheKey);
        }
      });
    this.visibilityInFlight.set(cacheKey, promise);
    return promise;
  }

  /**
   * Батчевый расчёт фильтра видимости сразу для набора реестров (BI-отчёты без N+1):
   * 1 чтение `viewScopeFor`, 1 SQL по контекстам всех реестров и 1 параллельный раунд проверок.
   */
  async resolveVisibilityFilterMany(
    actor: ProjectActor,
    registryIds: readonly string[],
    opts: { fresh?: boolean } = {},
  ): Promise<RegistryVisibilitySqlFilter> {
    const unique = [...new Set(registryIds)];
    if (unique.length === 0) {
      return {
        hiddenProjectIds: [],
        hiddenTaskIds: [],
        hiddenLetterIds: [],
        hiddenNodeIds: [],
      };
    }
    return this.computeVisibilityFilter(actor, unique, Boolean(opts.fresh));
  }

  /** Вычисляет фильтр видимости для одного или нескольких реестров без кэша (fail-closed). */
  private async computeVisibilityFilter(
    actor: ProjectActor,
    registryIds: readonly string[],
    fresh: boolean,
  ): Promise<RegistryVisibilitySqlFilter> {
    if (!this.rowsRepo) {
      throw new Error('RegistryRowsRepository обязателен для вычисления видимости реестра');
    }
    const projectScopePromise = fresh
      ? this.projects.freshViewScopeFor(actor)
      : this.projects.viewScopeFor(actor);

    const ctxPromise =
      registryIds.length === 1 && typeof this.rowsRepo.distinctContextIds === 'function'
        ? this.rowsRepo.distinctContextIds(registryIds[0]!)
        : this.rowsRepo.distinctContextIdsMany(registryIds);

    const [projectScope, ctxIds] = await Promise.all([projectScopePromise, ctxPromise]);
    const [visibleTasks, visibleLetters, visibleNodes] = await Promise.all([
      ctxIds.taskIds.length > 0
        ? chunkedVisibleIds(ctxIds.taskIds, (c) => this.tasks.visibleForMany(c, actor))
        : Promise.resolve(new Set<string>()),
      ctxIds.letterIds.length > 0 && this.letters
        ? chunkedVisibleIds(ctxIds.letterIds, (c) => this.letters!.visibleForMany(c, actor))
        : Promise.resolve(new Set<string>()),
      ctxIds.orphanNodeIds.length > 0 && this.nodes
        ? chunkedVisibleIds(ctxIds.orphanNodeIds, (c) =>
            this.nodes!.visibleForMany(c, actor, { fresh }),
          )
        : Promise.resolve(new Set<string>()),
    ]);
    return {
      hiddenProjectIds: projectScope.hiddenProjectIds,
      hiddenTaskIds: ctxIds.taskIds.filter((id) => !visibleTasks.has(id)),
      hiddenLetterIds: this.letters
        ? ctxIds.letterIds.filter((id) => !visibleLetters.has(id))
        : ctxIds.letterIds,
      hiddenNodeIds: this.nodes
        ? ctxIds.orphanNodeIds.filter((id) => !visibleNodes.has(id))
        : ctxIds.orphanNodeIds,
    };
  }

  /**
   * Батчевая фильтрация видимости набора строк реестра без N+1 запросов (PERF-06):
   * проверяет проекты, папки, задачи и письма всех строк за 1 параллельный раунд.
   */
  async filterVisibleRows<
    T extends {
      projectId: string | null;
      nodeId?: string | null;
      taskId: string | null;
      letterId?: string | null;
    },
  >(rows: readonly T[], actor: ProjectActor, opts: { fresh?: boolean } = {}): Promise<T[]> {
    if (rows.length === 0) return [];
    const hasProjects = rows.some((row) => Boolean(row.projectId));
    const nodeIds = [
      ...new Set(rows.map((r) => r.nodeId).filter((id): id is string => Boolean(id))),
    ];
    const taskIds = [
      ...new Set(rows.map((r) => r.taskId).filter((id): id is string => Boolean(id))),
    ];
    const letterIds = [
      ...new Set(rows.map((r) => r.letterId).filter((id): id is string => Boolean(id))),
    ];

    const [projectScope, visibleNodes, visibleTasks, visibleLetters] = await Promise.all([
      hasProjects
        ? opts.fresh
          ? this.projects.freshViewScopeFor(actor)
          : this.projects.viewScopeFor(actor)
        : Promise.resolve({ hiddenProjectIds: [] as string[] }),
      nodeIds.length > 0 && this.nodes
        ? chunkedVisibleIds(nodeIds, (c) =>
            this.nodes!.visibleForMany(c, actor, { fresh: opts.fresh }),
          )
        : Promise.resolve(new Set<string>()),
      taskIds.length > 0
        ? chunkedVisibleIds(taskIds, (c) => this.tasks.visibleForMany(c, actor))
        : Promise.resolve(new Set<string>()),
      letterIds.length > 0 && this.letters
        ? chunkedVisibleIds(letterIds, (c) => this.letters!.visibleForMany(c, actor))
        : Promise.resolve(new Set<string>()),
    ]);

    const hiddenProjects = new Set(projectScope.hiddenProjectIds);
    return rows.filter((row) => {
      if (row.projectId && hiddenProjects.has(row.projectId)) return false;
      if (row.nodeId && (!this.nodes || !visibleNodes.has(row.nodeId))) return false;
      if (row.taskId && !visibleTasks.has(row.taskId)) return false;
      if (row.letterId && (!this.letters || !visibleLetters.has(row.letterId))) return false;
      return true;
    });
  }

  /** Проверяет видимость конкретной строки по `projectId`, `nodeId`, `taskId` и `letterId`. */
  async isRowContextVisible(
    row: {
      projectId: string | null;
      nodeId?: string | null;
      taskId: string | null;
      letterId?: string | null;
    },
    actor: ProjectActor,
    opts: { fresh?: boolean } = {},
  ): Promise<boolean> {
    if (row.projectId) {
      const scope = opts.fresh
        ? await this.projects.freshViewScopeFor(actor)
        : await this.projects.viewScopeFor(actor);
      if (scope.hiddenProjectIds.includes(row.projectId)) return false;
    }
    // Проверяем любой непустой `nodeId` с пробросом `opts.fresh` (защита от TTL-кэша и рассинхрона projectId/nodeId).
    if (row.nodeId) {
      if (!this.nodes) return false;
      const visible = await this.nodes.visibleForMany([row.nodeId], actor, { fresh: opts.fresh });
      if (!visible.has(row.nodeId)) return false;
    }
    if (row.taskId) {
      const visible = await this.tasks.visibleFor(row.taskId, actor);
      if (!visible) return false;
    }
    if (row.letterId) {
      if (!this.letters) return false;
      const visible = await this.letters.visibleFor(row.letterId, actor);
      if (!visible) return false;
    }
    return true;
  }
}
