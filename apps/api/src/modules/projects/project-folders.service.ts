import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  extractActorTokens,
  Permission,
  SYSTEM_FIELD_IDS,
  type AuthUser,
  type CustomFieldRef,
  type CustomFieldValue,
  type FilterGroup,
  type FolderListItem,
  type ListFoldersQuery,
  type ListGroupBucket,
  type ListResult,
  type ListSort,
  type ListTotalValue,
  toListQueryExt,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { decodeCursor, encodeCursor } from '../../core/pagination/cursor.util.js';
import { extCursorSchema, validateExtCursor } from '../../core/lists/list-ext-cursor.js';
import { filterTreeSql } from '../../core/lists/filter-tree-sql.js';
import { filterTreeHasCustomField } from '../../core/ports/filter-tree-eval.port.js';
import {
  EMPTY_RESOLVED_ACTORS,
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../core/ports/filter-actor-resolver.port.js';
import {
  assertListField,
  buildStageFlagIndex,
  filterSql,
  type ListExtCursor,
  type ListSqlContext,
} from '../../core/lists/list-ext-sql.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../custom-fields/ports/custom-field-registry.port.js';
import { SAVED_VIEW_READER, type SavedViewReader } from '../views/ports/saved-view-reader.port.js';
import { buildFolderIndicatorSqlDefs } from './indicators/folder-indicator-defs.js';
import { renderFolderDisplayTitle } from './indicators/folder-display-title.js';
import { FolderIndicatorHydratorService } from './indicators/folder-indicator-hydrator.service.js';
import { folderFilterSqlSpec } from './project-filter-sql.js';
import { NodeKindsRepository } from './project-node-kinds.repository.js';
import { ProjectsRepository } from './projects.repository.js';
import { ProjectsService } from './projects.service.js';
import {
  folderListSqlContext,
  ProjectFoldersRepository,
  type FolderRow,
} from './project-folders.repository.js';

/**
 * Список папок проекта (#435): «+» → «Список» → папки с расширением —
 * фильтр по атрибутам вида, сортировка, группы и итоги по всем папкам
 * рамки проекта. Видимость — как у структуры: проект виден → видны все его
 * папки (секретный проект чужому — 404 без оракула); рамка projectId не
 * снимается.
 */
@Injectable()
export class ProjectFoldersService {
  constructor(
    private readonly repo: ProjectFoldersRepository,
    private readonly projects: ProjectsService,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Optional() private readonly kinds?: NodeKindsRepository,
    @Optional() private readonly indicatorHydrator?: FolderIndicatorHydratorService,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
    @Optional() @Inject(FILTER_ACTOR_RESOLVER) private readonly actorResolver?: FilterActorResolver,
    @Optional() private readonly projectsRepo?: ProjectsRepository,
  ) {}

  async list(
    user: AuthUser,
    projectId: string,
    q: ListFoldersQuery,
  ): Promise<ListResult<FolderListItem>> {
    await this.projects.assertVisible(user, projectId);
    const ext = toListQueryExt(q);
    const [defs, kinds] = await Promise.all([
      this.customFields.definitions(),
      this.kinds ? this.kinds.list() : Promise.resolve([]),
    ]);
    const cfMap = new Map(defs.map((d) => [d.id, d]));
    const hiddenIndicators = this.indicatorHydrator
      ? await this.indicatorHydrator.hiddenIndicatorIds(user, kinds)
      : new Set<string>();
    const indicatorDefs = buildFolderIndicatorSqlDefs(kinds, cfMap, hiddenIndicators);
    const ancestorKindIds = new Set(kinds.map((k) => k.id));
    const ctx = folderListSqlContext(cfMap, indicatorDefs, ancestorKindIds);
    this.assertFields(ext, ctx);
    // Предикаты этапа/состояния у папок ложны (нет маршрута), но `type_is`/`type_in`
    // фильтруют по `n.kind_id` (задано в `ctx.systemPredicates.typeId`).
    const stages = buildStageFlagIndex([]);
    const filterParts: Prisma.Sql[] = [filterSql(ext.filter, ctx, stages)];
    if (q.viewId || q.filterTree) {
      const now = new Date();
      const viewTree: FilterGroup | null =
        q.viewId && this.savedViews
          ? await this.savedViews.resolveFilterTree(q.viewId, 'folder', user, { projectId })
          : null;
      const tokens = extractActorTokens([viewTree, q.filterTree]);
      const resolvedActors =
        tokens.length > 0 && this.actorResolver
          ? await this.actorResolver.resolveTokens(user, tokens)
          : EMPTY_RESOLVED_ACTORS;
      const needsHidden =
        Boolean(this.projectsRepo) &&
        !user.permissions.includes(Permission.PROJECT_VIEW_SECRET) &&
        (filterTreeHasCustomField(viewTree) || filterTreeHasCustomField(q.filterTree));
      let hiddenProjectIds: string[] = [];
      if (needsHidden && this.projectsRepo) {
        const [mine, secrets] = await Promise.all([
          this.projectsRepo.participantProjectIds(user.id),
          this.projectsRepo.secretProjectIds(),
        ]);
        const mySet = new Set(mine);
        hiddenProjectIds = secrets.filter((id) => !mySet.has(id));
      }
      const folderSpec = folderFilterSqlSpec(
        cfMap,
        indicatorDefs,
        ancestorKindIds,
        hiddenProjectIds,
      );
      if (viewTree) {
        filterParts.push(
          filterTreeSql(viewTree, folderSpec, resolvedActors, now, {
            tolerateUnknownCustomFields: true,
          }),
        );
      }
      if (q.filterTree) {
        filterParts.push(
          filterTreeSql(q.filterTree, folderSpec, resolvedActors, now, {
            tolerateUnknownCustomFields: false,
          }),
        );
      }
    }
    const filter = filterParts.length === 1 ? filterParts[0]! : Prisma.join(filterParts, ' AND ');

    const sorts: ListSort[] = ext.group
      ? [{ field: ext.group.field, dir: 'asc' }, ...ext.sort]
      : ext.sort;
    // Когда пользователь не задал свою сортировку, строки (внутри группы и без неё)
    // идут в порядке дерева проекта (#469 п.1).
    const appendTreeOrder = ext.sort.length === 0;
    const cursor = q.cursor
      ? (decodeCursor(q.cursor, extCursorSchema) as ListExtCursor)
      : undefined;
    if (cursor) {
      if (appendTreeOrder) {
        if (cursor.o.length !== sorts.length + 1) {
          throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid cursor');
        }
        const treeVal = cursor.o[sorts.length];
        if (treeVal !== null && typeof treeVal !== 'string') {
          throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid cursor');
        }
        validateExtCursor({ o: cursor.o.slice(0, sorts.length), id: cursor.id }, sorts, ctx, []);
      } else {
        validateExtCursor(cursor, sorts, ctx, []);
      }
    }

    const [page, groupsRow, totalsRow] = await Promise.all([
      this.repo.page(projectId, sorts, cursor, q.limit, ctx, filter, appendTreeOrder),
      ext.group
        ? this.repo.groups(projectId, ext.group.field, ext.totals, ctx, filter)
        : Promise.resolve(null),
      ext.totals.length > 0
        ? this.repo.totals(projectId, ext.totals, ctx, filter)
        : Promise.resolve(null),
    ]);

    const hasMore = page.ids.length > q.limit;
    const ids = page.ids.slice(0, q.limit);
    const values = page.sortValues.slice(0, q.limit);
    const last = ids.length - 1;
    const nextCursor =
      hasMore && last >= 0 ? encodeCursor({ o: values[last], id: ids[last]! }) : null;

    const rawRows = await this.repo.rowsByIds(ids);
    const [indicatorsByNode, allCustomFieldRefs] = await Promise.all([
      this.indicatorHydrator
        ? this.indicatorHydrator.hydrateMany(
            user,
            rawRows.map((row) => ({
              id: row.id,
              kindId: row.kindId,
              indicatorValues: row.indicatorValues ?? {},
            })),
            kinds,
          )
        : Promise.resolve(undefined),
      typeof this.customFields.refsMany === 'function' && rawRows.length > 0
        ? this.customFields.refsMany(
            rawRows.map((row) => (row.customFields ?? {}) as Record<string, CustomFieldValue>),
            user,
          )
        : Promise.resolve<CustomFieldRef[]>([]),
    ]);
    const refsById = new Map(allCustomFieldRefs.map((ref) => [ref.id, ref]));
    const byId = new Map(rawRows.map((row) => [row.id, row]));
    const kindFormulaById = new Map(kinds.map((k) => [k.id, k.titleFormula ?? null]));
    const items: FolderListItem[] = ids
      .map((id) => byId.get(id))
      .filter((row): row is FolderRow => row !== undefined)
      .map((row) => {
        const indVals = indicatorsByNode?.get(row.id);
        const cf = (row.customFields ?? {}) as FolderListItem['customFields'];
        const rowRefs = pickRowCustomFieldRefs(cf, refsById);
        const titleFormula = kindFormulaById.get(row.kindId);
        const nodeCodeRaw = cf[SYSTEM_FIELD_IDS.nodeCode];
        const code =
          typeof nodeCodeRaw === 'string' && nodeCodeRaw.trim().length > 0 ? nodeCodeRaw : row.code;
        const displayTitle = titleFormula
          ? renderFolderDisplayTitle(
              titleFormula,
              { name: row.name, code, customFields: cf },
              indVals,
            )
          : undefined;
        const ancestors = page.ancestorsById?.get(row.id);
        return {
          id: row.id,
          projectId: row.projectId,
          parentId: row.parentId,
          kindId: row.kindId,
          name: row.name,
          ...(displayTitle !== undefined ? { displayTitle } : {}),
          code: row.code,
          customFields: cf,
          ...(rowRefs.length > 0 ? { customFieldRefs: rowRefs } : {}),
          ...(indVals && Object.keys(indVals).length > 0 ? { indicatorValues: indVals } : {}),
          ...(ancestors ? { ancestors } : {}),
          createdAt: row.createdAt.toISOString(),
        };
      });

    const groups: ListGroupBucket[] | undefined = groupsRow
      ? groupsRow.map((bucket) => ({
          key: bucket.key,
          count: bucket.count,
          totals: ext.totals.map((total, i) => ({
            fn: total.fn,
            value: totalValue(bucket.totals[i]),
          })),
        }))
      : undefined;
    const totals: ListTotalValue[] | undefined = totalsRow
      ? ext.totals.map((total, i) => ({
          fn: total.fn,
          value: totalValue(totalsRow[`t${i}`] ?? null),
        }))
      : undefined;
    return { items, nextCursor, ...(groups ? { groups } : {}), ...(totals ? { totals } : {}) };
  }

  private assertFields(ext: ReturnType<typeof toListQueryExt>, ctx: ListSqlContext): void {
    for (const predicate of ext.filter) {
      if (predicate.kind === 'field') assertListField(predicate.field, ctx);
    }
    for (const sort of ext.sort) assertListField(sort.field, ctx);
    if (ext.group) assertListField(ext.group.field, ctx);
    for (const total of ext.totals) {
      if (total.fn !== 'count') assertListField(total.field, ctx);
    }
  }
}

/** Отбирает из общего батча только ссылки `customFieldRefs`, присутствующие в значениях конкретной папки (#469). */
function pickRowCustomFieldRefs(
  cf: Record<string, CustomFieldValue>,
  refsById: ReadonlyMap<string, CustomFieldRef>,
): CustomFieldRef[] {
  if (refsById.size === 0) return [];
  const picked = new Map<string, CustomFieldRef>();
  for (const val of Object.values(cf)) {
    if (typeof val === 'string') {
      const ref = refsById.get(val);
      if (ref) picked.set(ref.id, ref);
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string') {
          const ref = refsById.get(item);
          if (ref) picked.set(ref.id, ref);
        }
      }
    } else if (val !== null && typeof val === 'object') {
      const currencyId = (val as { currencyId?: unknown }).currencyId;
      if (typeof currencyId === 'string') {
        const ref = refsById.get(currencyId);
        if (ref) picked.set(ref.id, ref);
      }
    }
  }
  return [...picked.values()];
}

/** Значение итога в DTO: float8/int — числа, текст/момент — строкой. */
function totalValue(raw: unknown): ListTotalValue['value'] {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) return raw.toISOString();
  if (typeof raw === 'number' || typeof raw === 'string') return raw;
  return String(raw);
}
