import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  ErrorCode,
  extractActorTokens,
  type AuthUser,
  type FilterGroup,
  type LetterListItem,
  type ListFilter,
  type ListGroupBucket,
  type ListLettersQuery,
  type ListResult,
  type ListSort,
  type ListTotalValue,
  toListQueryExt,
} from '@nodus/contracts';

import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import { extCursorSchema, validateExtCursor } from '../../../core/lists/list-ext-cursor.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import { runExtPageWithLayoutFallback } from '../../../core/search/layout-fallback.helper.js';
import {
  EMPTY_RESOLVED_ACTORS,
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../../core/ports/filter-actor-resolver.port.js';
import {
  assertListField,
  buildStageFlagIndex,
  filterSql,
  type ListExtCursor,
  type ListSqlContext,
} from '../../../core/lists/list-ext-sql.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import { companyDate } from '../../../core/time/company-time.js';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  type CounterpartyReader,
  COUNTERPARTY_READER,
} from '../../crm/ports/counterparty-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  SAVED_VIEW_READER,
  type SavedViewReader,
} from '../../views/ports/saved-view-reader.port.js';
import { canRegisterLetters, canViewConfidential } from '../access/letter-access.js';
import { letterFilterSqlSpec } from './letter-filter-sql.js';
import {
  extractJournalStages,
  journalFiltersSql,
  presetSql,
  requiresMyActionSql,
} from './letter-journal-sql.js';
import {
  letterListSqlContext,
  LettersExtRepository,
  letterSortSqlContext,
} from './letters-ext.repository.js';
import { LettersQueryService } from './letters-query.service.js';
import { LettersRepository } from './letters.repository.js';

/** Поиск по корреспонденту: сколько контрагентов подмешивать в OR. */
const SEARCH_COUNTERPARTIES = 50;

/** Строгая схема курсора для сортировки по умолчанию («мои сверху» + ось даты, #465). */
const defaultJournalCursor = z
  .object({
    o: z.tuple([z.number().int().min(0).max(1), z.iso.datetime()]),
    id: z.uuid(),
  })
  .strict();

/**
 * Список и журналы писем с расширением (#435, #465):
 * - фильтр (предикаты общей выборки #635 + серверные фильтры журнала и пресеты);
 * - сортировка по любой колонке (включая атрибуты JSONB; по умолчанию в
 *   журналах «мои действия сверху», затем свежие);
 * - группировка и итоги по всей видимой выборке;
 * - видимость одна — SQL-эквивалент `boxWhere` + `outgoingVisibilityWhere` +
 *   `confidentialityWhere` (`LettersExtRepository.frameSql`).
 */
@Injectable()
export class LettersExtService {
  constructor(
    private readonly ext: LettersExtRepository,
    private readonly repo: LettersRepository,
    private readonly reads: LettersQueryService,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(COUNTERPARTY_READER) private readonly counterparties: CounterpartyReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
    @Optional() @Inject(FILTER_ACTOR_RESOLVER) private readonly actorResolver?: FilterActorResolver,
  ) {}

  async list(user: AuthUser, q: ListLettersQuery): Promise<ListResult<LetterListItem>> {
    const canRegister = canRegisterLetters(user);
    if (q.box === 'new' && !canRegister) {
      throw new DomainException(ErrorCode.FORBIDDEN, 'Letter registration permission required');
    }
    const ext = toListQueryExt(q);
    const excludeConfidential = AiPrivacyContext.shouldExcludeConfidential();
    const [defs, stageFlags, portfolioProjectIds, projectScope, allSecretProjectIds] =
      await Promise.all([
        this.customFields.definitions(),
        this.catalog.liveStageFlags('letter'),
        q.portfolioId && this.projects?.visibleProjectIdsInPortfolio
          ? this.projects.visibleProjectIdsInPortfolio(user, q.portfolioId)
          : Promise.resolve(undefined),
        this.projects?.viewScopeFor
          ? this.projects.viewScopeFor(user)
          : Promise.resolve({ visibleProjectIds: [], hiddenProjectIds: [] }),
        excludeConfidential && this.projects?.allSecretProjectIds
          ? this.projects.allSecretProjectIds()
          : Promise.resolve<string[] | null>(null),
      ]);
    const hiddenProjectIds =
      excludeConfidential && allSecretProjectIds
        ? [...new Set([...projectScope.hiddenProjectIds, ...allSecretProjectIds])]
        : projectScope.hiddenProjectIds;
    const ctx = letterListSqlContext(new Map(defs.map((d) => [d.id, d])), hiddenProjectIds);
    this.assertFields(ext, ctx);
    const stages = buildStageFlagIndex(stageFlags);
    const journalStages = extractJournalStages(stageFlags);

    const parts: Prisma.Sql[] = [
      ...this.ext.frameSql(q, user.id, canViewConfidential(user), canRegister, excludeConfidential),
      ...journalFiltersSql(q, portfolioProjectIds, hiddenProjectIds),
    ];
    if (excludeConfidential) {
      if (allSecretProjectIds === null) {
        // Fail-closed: без списка секретных проектов скрываем любые письма с проектной привязкой.
        parts.push(Prisma.sql`l.project_id IS NULL`);
      } else if (allSecretProjectIds.length > 0) {
        parts.push(
          Prisma.sql`(l.project_id IS NULL OR l.project_id::text <> ALL(${allSecretProjectIds}))`,
        );
      }
    }
    if (q.preset) {
      parts.push(
        presetSql(q.preset, {
          userId: user.id,
          canRegister,
          stages: journalStages,
          box: q.box,
          today: companyDate(new Date()),
        }),
      );
    }
    const afterSearchParts: Prisma.Sql[] = [];
    if (ext.filter.length > 0) afterSearchParts.push(filterSql(ext.filter, ctx, stages));
    if (q.viewId || q.filterTree) {
      const now = new Date();
      const viewTree: FilterGroup | null =
        q.viewId && this.savedViews
          ? await this.savedViews.resolveFilterTree(q.viewId, 'letter', user, {
              ...(q.projectId ? { projectId: q.projectId } : {}),
            })
          : null;
      const tokens = extractActorTokens([viewTree, q.filterTree]);
      const resolvedActors =
        tokens.length > 0 && this.actorResolver
          ? await this.actorResolver.resolveTokens(user, tokens)
          : EMPTY_RESOLVED_ACTORS;
      const filterSpec = letterFilterSqlSpec(ctx.defs, hiddenProjectIds);
      if (viewTree) {
        afterSearchParts.push(
          filterTreeSql(viewTree, filterSpec, resolvedActors, now, {
            tolerateUnknownCustomFields: true,
          }),
        );
      }
      if (q.filterTree) {
        afterSearchParts.push(
          filterTreeSql(q.filterTree, filterSpec, resolvedActors, now, {
            tolerateUnknownCustomFields: false,
          }),
        );
      }
    }
    /** Сборка `WHERE` с поиском по контрагентам для поддержки fallback раскладки (#1807). */
    const buildWhere = async (search: string | undefined): Promise<Prisma.Sql> => {
      const searchParts = search
        ? [
            this.ext.searchSql(
              search,
              await this.counterparties.searchIds(search, SEARCH_COUNTERPARTIES),
            ),
          ]
        : [];
      return Prisma.join([...parts, ...searchParts, ...afterSearchParts], ' AND ');
    };

    const useDefaultOrder = ext.sort.length === 0 && !ext.group;
    const sorts: ListSort[] = ext.group
      ? [{ field: ext.group.field, dir: 'asc' }, ...ext.sort]
      : ext.sort;
    const cursor = q.cursor
      ? (decodeCursor(
          q.cursor,
          useDefaultOrder ? defaultJournalCursor : extCursorSchema,
        ) as ListExtCursor)
      : undefined;
    if (cursor && !useDefaultOrder) {
      validateExtCursor(cursor, sorts, letterSortSqlContext(ctx), []);
    }
    const prioritySql =
      useDefaultOrder && (q.box === 'incoming' || q.box === 'outgoing')
        ? requiresMyActionSql(user.id, canRegister, journalStages.registrarStageIds)
        : null;

    // Группы и итоги считаем только на первой странице; при пустой выдаче fallback обновляет всё вместе (#1807).
    const { page, groupsRow, totalsRow } = await runExtPageWithLayoutFallback({
      search: q.search,
      hasCursor: Boolean(cursor),
      buildWhere,
      loadPage: (where) =>
        useDefaultOrder
          ? this.ext.defaultJournalPage(where, prioritySql, cursor, q.limit)
          : this.ext.page(where, sorts, cursor, q.limit, ctx),
      loadGroups: (where) =>
        !cursor && ext.group
          ? this.ext.groups(where, ext.group.field, ext.totals, ctx)
          : Promise.resolve(null),
      loadTotals: (where) =>
        !cursor && ext.totals.length > 0
          ? this.ext.totals(where, ext.totals, ctx)
          : Promise.resolve(null),
      probePage: (where) =>
        useDefaultOrder
          ? this.ext.defaultJournalPage(where, prioritySql, undefined, 1)
          : this.ext.page(where, sorts, undefined, 1, ctx),
    });

    const hasMore = page.ids.length > q.limit;
    const ids = page.ids.slice(0, q.limit);
    const values = page.sortValues.slice(0, q.limit);
    const last = ids.length - 1;
    const nextCursor =
      hasMore && last >= 0 ? encodeCursor({ o: values[last], id: ids[last]! }) : null;

    // Гидратация — общий конвейер списка (счётчики, viewed, «ответ на …», requiresMyAction, hasUnreadChat).
    const byId = new Map((await this.repo.rowsByIds(ids)).map((row) => [row.id, row]));
    const rows = ids
      .map((id) => byId.get(id))
      .filter((row): row is NonNullable<typeof row> => row !== undefined);
    const items = await this.reads.pageItems(user, rows, {
      registrarStageIds: new Set(journalStages.registrarStageIds),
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

  /** WHERE выгрузки CSV (#435): та же видимость (без box — зарегистрированные
   * обоих направлений, как общий список) + неснимаемая рамка + фильтр. */
  async exportWhere(
    user: AuthUser,
    scope:
      | { kind: 'journal' }
      | { kind: 'project'; projectId: string }
      | { kind: 'type_default'; typeId: string },
    filter: ListFilter,
  ): Promise<{ where: Prisma.Sql; ctx: ListSqlContext }> {
    const [defs, stageFlags] = await Promise.all([
      this.customFields.definitions(),
      this.catalog.liveStageFlags('letter'),
    ]);
    const ctx = letterListSqlContext(new Map(defs.map((d) => [d.id, d])));
    const stages = buildStageFlagIndex(stageFlags);
    const parts: Prisma.Sql[] = this.ext.frameSql(
      {} as ListLettersQuery,
      user.id,
      canViewConfidential(user),
      canRegisterLetters(user),
    );
    if (scope.kind === 'project') {
      parts.push(Prisma.sql`l.project_id = ${scope.projectId}::uuid`);
    }
    if (scope.kind === 'type_default') {
      parts.push(Prisma.sql`l.type_id = ${scope.typeId}::uuid`);
    }
    if (filter.length > 0) parts.push(filterSql(filter, ctx, stages));
    return { where: Prisma.join(parts, ' AND '), ctx };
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

function totalValue(raw: unknown): ListTotalValue['value'] {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) return raw.toISOString();
  if (typeof raw === 'number' || typeof raw === 'string') return raw;
  return String(raw);
}
