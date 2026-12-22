import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  extractActorTokens,
  toListQueryExt,
  type AuthUser,
  type CustomFieldValue,
  type FilterGroup,
  type ListGroupBucket,
  type ListRegistryRowsQuery,
  type ListResult,
  type ListSort,
  type ListTotalValue,
  type RegistryRow,
  type RegistryRowLookupQuery,
  type RegistryRowLookupResponse,
  type RegistryRowScopeKind,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { filterTreeSql } from '../../core/lists/filter-tree-sql.js';
import {
  EMPTY_RESOLVED_ACTORS,
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../core/ports/filter-actor-resolver.port.js';
import { extCursorSchema, validateExtCursor } from '../../core/lists/list-ext-cursor.js';
import {
  assertListField,
  buildStageFlagIndex,
  filterSql,
  type ListExtCursor,
} from '../../core/lists/list-ext-sql.js';
import { decodeCursor, encodeCursor } from '../../core/pagination/cursor.util.js';
import {
  LETTER_REF_READER,
  type LetterRefReader,
} from '../correspondence/ports/letter-ref-reader.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../custom-fields/ports/custom-field-registry.port.js';
import { NODE_REF_READER, type NodeRefReader } from '../projects/ports/node-ref-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import { SAVED_VIEW_READER, type SavedViewReader } from '../views/ports/saved-view-reader.port.js';
import { compileRegistryLookupFilter } from './providers/registry-filter-match.js';
import { RegistriesRepository, type RegistryRecord } from './registries.repository.js';
import { RegistryAccessService } from './registry-access.service.js';
import { computeRegistryRowDisplayTitle, RegistryRowsHydrator } from './registry-rows-hydrator.js';
import {
  buildRegistryRowsWhereSql,
  registryRowListSqlContext,
  RegistryRowsRepository,
} from './registry-rows.repository.js';
import { registryRowFilterSqlSpec } from './registry-rows.sql.js';

function totalValue(raw: unknown): string | number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'bigint') return Number(raw);
  if (typeof raw === 'number' || typeof raw === 'string') return raw;
  return String(raw);
}

/**
 * Сервис чтений строк реестра (#636, I5):
 * - серверная пагинация 10k+, фильтрация, сортировка, группировка, итоги;
 * - чтение одной строки и выпадающий поиск `lookup`;
 * - проверка доступа к реестру и видимости принудительной рамки контекста.
 */
@Injectable()
export class RegistryRowsQueryService {
  constructor(
    private readonly registries: RegistriesRepository,
    private readonly rows: RegistryRowsRepository,
    private readonly access: RegistryAccessService,
    private readonly hydrator: RegistryRowsHydrator,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly cfRegistry: CustomFieldRegistry,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(TASK_REF_READER) private readonly tasks: TaskRefReader,
    @Optional() @Inject(NODE_REF_READER) private readonly nodes?: NodeRefReader,
    @Optional() @Inject(LETTER_REF_READER) private readonly letters?: LetterRefReader,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
    @Optional() @Inject(FILTER_ACTOR_RESOLVER) private readonly actorResolver?: FilterActorResolver,
  ) {}

  /** Серверный список строк реестра с фильтрацией, сортировкой, группировкой и итогами. */
  async list(
    user: AuthUser,
    registryId: string,
    q: ListRegistryRowsQuery,
  ): Promise<ListResult<RegistryRow>> {
    const { registry } = await this.requireRegistryAccess(user, registryId, 'view');
    if (q.scopeKind && q.scopeId) {
      await this.assertScopeVisible(user, q.scopeKind, q.scopeId);
    }

    const [defs, visibility] = await Promise.all([
      this.cfRegistry.definitions({ target: { kind: 'registry_kind', id: registry.id } }),
      this.access.resolveVisibilityFilter(user, { registryId: registry.id }),
    ]);
    const defsById = new Map(defs.map((d) => [d.id, d]));
    const ctx = registryRowListSqlContext(defsById);

    const ext = toListQueryExt(q);
    for (const s of ext.sort) assertListField(s.field, ctx);
    if (ext.group) assertListField(ext.group.field, ctx);
    for (const t of ext.totals) {
      if (t.fn !== 'count') assertListField(t.field, ctx);
    }

    const filterParts: Prisma.Sql[] = [];
    if (ext.filter.length > 0) {
      filterParts.push(filterSql(ext.filter, ctx, buildStageFlagIndex([])));
    }
    if (q.viewId || q.filterTree) {
      const now = new Date();
      const viewTree: FilterGroup | null =
        q.viewId && this.savedViews
          ? await this.savedViews.resolveFilterTree(q.viewId, 'registry_row', user, {
              registryId: registry.id,
            })
          : null;
      const tokens = extractActorTokens([viewTree, q.filterTree]);
      const resolvedActors =
        tokens.length > 0 && this.actorResolver
          ? await this.actorResolver.resolveTokens(user, tokens)
          : EMPTY_RESOLVED_ACTORS;
      const filterSpec = registryRowFilterSqlSpec(defsById, visibility.hiddenProjectIds);
      if (viewTree) {
        filterParts.push(
          filterTreeSql(viewTree, filterSpec, resolvedActors, now, {
            tolerateUnknownCustomFields: true,
          }),
        );
      }
      if (q.filterTree) {
        filterParts.push(
          filterTreeSql(q.filterTree, filterSpec, resolvedActors, now, {
            tolerateUnknownCustomFields: false,
          }),
        );
      }
    }
    const extraFilter =
      filterParts.length === 0
        ? undefined
        : filterParts.length === 1
          ? filterParts[0]
          : Prisma.join(filterParts, ' AND ');
    const where = buildRegistryRowsWhereSql({
      registryId: registry.id,
      visibility,
      scope: q.scopeKind && q.scopeId ? { kind: q.scopeKind, id: q.scopeId } : undefined,
      search: q.search,
      extraFilter,
    });

    const sorts: ListSort[] = ext.group
      ? [{ field: ext.group.field, dir: 'asc' }, ...ext.sort]
      : ext.sort;
    const cursor = q.cursor
      ? (decodeCursor(q.cursor, extCursorSchema) as ListExtCursor)
      : undefined;
    if (cursor) validateExtCursor(cursor, sorts, ctx, ['timestamptz']);

    const [page, groupsRow, totalsRow] = await Promise.all([
      this.rows.page(where, sorts, cursor, q.limit, ctx),
      !cursor && ext.group
        ? this.rows.groups(where, ext.group.field, ext.totals, ctx)
        : Promise.resolve(null),
      !cursor && ext.totals.length > 0
        ? this.rows.totals(where, ext.totals, ctx)
        : Promise.resolve(null),
    ]);

    const hasMore = page.ids.length > q.limit;
    const ids = page.ids.slice(0, q.limit);
    const values = page.sortValues.slice(0, q.limit);
    const last = ids.length - 1;
    const nextCursor =
      hasMore && last >= 0 ? encodeCursor({ o: values[last], id: ids[last]! }) : null;

    const rawRows = await this.rows.findManyByIds(ids);
    const byId = new Map(rawRows.map((r) => [r.id, r]));
    const ordered = ids
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
    const items = await this.hydrator.hydrateMany(user, registry, ordered, defs);

    const groups: ListGroupBucket[] | undefined = groupsRow
      ? groupsRow.map((b) => ({
          key: b.key,
          count: b.count,
          totals: ext.totals.map((t, i) => ({ fn: t.fn, value: totalValue(b.totals[i]) })),
        }))
      : undefined;

    const totals: ListTotalValue[] | undefined = totalsRow
      ? ext.totals.map((t, i) => ({
          fn: t.fn,
          value: t.fn === 'count' ? Number(totalsRow.count ?? 0) : totalValue(totalsRow[`t${i}`]),
        }))
      : undefined;

    return { items, nextCursor, ...(groups ? { groups } : {}), ...(totals ? { totals } : {}) };
  }

  /** Получение одной строки реестра; без права или скрытый контекст → 404 без оракула. */
  async getById(user: AuthUser, registryId: string, rowId: string): Promise<RegistryRow> {
    const { registry } = await this.requireRegistryAccess(user, registryId, 'view');
    const row = await this.rows.findById(registry.id, rowId);
    if (!row || !(await this.access.isRowContextVisible(row, user))) {
      throw new DomainException(
        ErrorCode.REGISTRY_NOT_FOUND,
        'Registry row not found',
        undefined,
        404,
      );
    }
    const defs = await this.cfRegistry.definitions({
      target: { kind: 'registry_kind', id: registry.id },
    });
    const [dto] = await this.hydrator.hydrateMany(user, registry, [row], defs);
    return dto!;
  }

  /** Выпадающий поиск строк реестра для поля «ссылка на строку реестра» (только видимые + filterTree #1749!). */
  async lookup(
    user: AuthUser,
    registryId: string,
    q: RegistryRowLookupQuery,
  ): Promise<RegistryRowLookupResponse> {
    const { registry } = await this.requireRegistryAccess(user, registryId, 'view');
    const [defs, visibility] = await Promise.all([
      this.cfRegistry.definitions({ target: { kind: 'registry_kind', id: registry.id } }),
      this.access.resolveVisibilityFilter(user, { registryId: registry.id }),
    ]);
    const defsById = new Map(defs.map((d) => [d.id, d]));
    const ctx = registryRowListSqlContext(defsById);
    const extraFilter = await compileRegistryLookupFilter(
      q.filterTree,
      defsById,
      user,
      this.actorResolver,
      visibility.hiddenProjectIds,
    );
    const where = buildRegistryRowsWhereSql({
      registryId: registry.id,
      visibility,
      search: q.search,
      extraFilter,
    });
    const page = await this.rows.page(where, [], undefined, q.limit, ctx);
    const ids = page.ids.slice(0, q.limit);
    const rawRows = await this.rows.findManyByIds(ids);
    const byId = new Map(rawRows.map((r) => [r.id, r]));
    const ordered = ids
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
    return {
      items: ordered.map((row) => {
        const cf = (row.customFields ?? {}) as Record<string, CustomFieldValue>;
        return {
          id: row.id,
          registryId: row.registryId,
          label: computeRegistryRowDisplayTitle(registry, cf, defs, row.id),
          subtitle: null,
        };
      }),
    };
  }

  /** Проверяет доступ к реестру (`view` или `create`); без `view` — 404 без оракула. */
  async requireRegistryAccess(
    user: AuthUser,
    registryId: string,
    need: 'view' | 'create',
  ): Promise<{
    registry: RegistryRecord;
    viewer: ReturnType<RegistryAccessService['viewerAccessFor']>;
  }> {
    const registry = await this.registries.findById(registryId);
    if (!registry) {
      throw new DomainException(ErrorCode.REGISTRY_NOT_FOUND, 'Registry not found', undefined, 404);
    }
    const accessActor = await this.access.resolveActor(user);
    const viewer = this.access.viewerAccessFor(registry.accessJson, accessActor, {
      appendOnly: registry.appendOnly,
    });
    if (!viewer.canView || (registry.archivedAt && !accessActor.canManage)) {
      throw new DomainException(ErrorCode.REGISTRY_NOT_FOUND, 'Registry not found', undefined, 404);
    }
    if (need === 'create' && !viewer.canCreate) {
      throw DomainException.forbidden('No create access to registry');
    }
    return { registry, viewer };
  }

  /** Проверяет, что запрашиваемая рамка контекста (проект/папка/задача/письмо) видима актору. */
  async assertScopeVisible(
    user: AuthUser,
    scopeKind: RegistryRowScopeKind,
    scopeId: string,
  ): Promise<void> {
    const deny = (msg: string) =>
      new DomainException(ErrorCode.REGISTRY_SCOPE_FORBIDDEN, msg, undefined, 404);
    if (scopeKind === 'project') {
      const refs = await this.projects.refsFor(user, [scopeId]);
      if (refs.length === 0) throw deny('Project scope not visible');
    } else if (scopeKind === 'task') {
      if (!(await this.tasks.visibleFor(scopeId, user))) throw deny('Task scope not visible');
    } else if (scopeKind === 'node') {
      if (!this.nodes || !(await this.nodes.visibleFor(scopeId, user))) {
        throw deny('Node scope not visible');
      }
    } else if (scopeKind === 'letter') {
      if (!this.letters || !(await this.letters.visibleFor(scopeId, user))) {
        throw deny('Letter scope not visible');
      }
    }
  }
}
