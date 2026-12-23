import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  extractActorTokens,
  type AuthUser,
  type CounterpartyCard,
  type CounterpartyListItem,
  type CounterpartyMatch,
  type FilterGroup,
  type ListCounterpartiesQuery,
  type Paginated,
  type SimilarCounterpartiesQuery,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import { filterTreeHasCustomField } from '../../../core/ports/filter-tree-eval.port.js';
import {
  EMPTY_RESOLVED_ACTORS,
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../../core/ports/filter-actor-resolver.port.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import {
  runPaginatedWithLayoutFallback,
  runWithLayoutFallback,
} from '../../../core/search/layout-fallback.helper.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  LETTER_VISIBILITY_READER,
  type LetterVisibilityReader,
  type LetterVisibilityViewer,
} from '../../correspondence/ports/letter-visibility.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  SAVED_VIEW_READER,
  type SavedViewReader,
} from '../../views/ports/saved-view-reader.port.js';
import { ContactsRepository } from '../contacts/contacts.repository.js';
import { counterpartyFilterSqlSpec } from './counterparty-filter-sql.js';
import { SIMILAR_LIMIT, SIMILAR_NAME_THRESHOLD, similarNameQuery } from './counterparty-match.js';
import { toCounterpartyCard, toCounterpartyListItem } from './counterparty-dto.mapper.js';
import {
  CounterpartiesRepository,
  type CounterpartyCounts,
  type CounterpartyRow,
} from './counterparties.repository.js';

const listCursorSchema = z.object({ shortName: z.string().min(1), id: z.uuid() });

/** Проверяет наличие правила по полю `field` на любом уровне деревьев `FilterGroup`. */
function treeHasField(
  trees: ReadonlyArray<FilterGroup | null | undefined>,
  field: string,
): boolean {
  const visit = (items: FilterGroup['items']): boolean =>
    items.some((item) => (item.kind === 'rule' ? item.field === field : visit(item.items)));
  return trees.some((tree) => (tree ? visit(tree.items) : false));
}

/**
 * Чтения модуля crm: реестр (keyset + серверный поиск + фильтр архива),
 * карточка (контакты и счётчики) и подсказка похожих. Сборка карточки живёт
 * здесь одна — её же использует сервис мутаций для ответа.
 */
@Injectable()
export class CounterpartiesQueryService {
  constructor(
    private readonly counterparties: CounterpartiesRepository,
    private readonly contacts: ContactsRepository,
    @Inject(LETTER_VISIBILITY_READER) private readonly letters: LetterVisibilityReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
    @Optional() @Inject(FILTER_ACTOR_RESOLVER) private readonly actorResolver?: FilterActorResolver,
  ) {}

  /** Список контрагентов с курсорной пагинацией, фильтром и автосменой раскладки поиска (#1807). */
  async list(
    query: ListCounterpartiesQuery,
    viewer: AuthUser | LetterVisibilityViewer,
  ): Promise<Paginated<CounterpartyListItem>> {
    const after = query.cursor ? decodeCursor(query.cursor, listCursorSchema) : null;
    const { extraFilter, hasArchivedRule } = await this.buildExtraFilterSql(
      query,
      viewer as AuthUser,
    );
    const includeArchived = query.includeArchived || hasArchivedRule;
    /** Загружает страницу контрагентов для текущей поисковой строки. */
    const runPage = (effectiveSearch: string) =>
      this.counterparties.findPage(
        {
          search: effectiveSearch || undefined,
          includeArchived,
          ...(extraFilter ? { extraFilter } : {}),
        },
        after,
        query.limit,
      );
    /** Проверяет наличие записей по исходной строке (защита конца пагинации). */
    const probeOriginal = async (originalSearch: string): Promise<boolean> => {
      const probe = await this.counterparties.findPage(
        {
          search: originalSearch,
          includeArchived,
          ...(extraFilter ? { extraFilter } : {}),
        },
        null,
        1,
      );
      return probe.length > 0;
    };
    const { result: rows } = await runPaginatedWithLayoutFallback(
      query.search,
      Boolean(after),
      runPage,
      (res) => res.length === 0,
      probeOriginal,
    );
    const items = rows.slice(0, query.limit);
    const ids = items.map((row) => row.id);
    const [usages, contactCounts] = await Promise.all([
      this.countsOf(ids, viewer),
      this.contacts.countActiveByCounterparties(ids),
    ]);
    const last = items.at(-1);
    return {
      items: items.map((row) =>
        toCounterpartyListItem(row, {
          lettersCount: usages.get(row.id)?.lettersCount ?? 0,
          projectsCount: usages.get(row.id)?.projectsCount ?? 0,
          contactsCount: contactCounts.get(row.id) ?? 0,
        }),
      ),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor({ shortName: last.shortName, id: last.id })
          : null,
    };
  }

  /** Строит SQL-предикат для `viewId` и `filterTree` (Контур А, #1319) и отмечает правило `archived`. */
  private async buildExtraFilterSql(
    query: ListCounterpartiesQuery,
    actor: AuthUser,
  ): Promise<{ extraFilter?: Prisma.Sql; hasArchivedRule: boolean }> {
    if (!query.viewId && !query.filterTree) return { hasArchivedRule: false };
    const now = new Date();
    const viewTree: FilterGroup | null =
      query.viewId && this.savedViews
        ? await this.savedViews.resolveFilterTree(query.viewId, 'counterparty', actor)
        : null;
    const hasArchivedRule = treeHasField([viewTree, query.filterTree], 'archived');
    const tokens = extractActorTokens([viewTree, query.filterTree]);
    const resolvedActors =
      tokens.length > 0 && this.actorResolver
        ? await this.actorResolver.resolveTokens(actor, tokens)
        : EMPTY_RESOLVED_ACTORS;
    const defs = this.customFields ? await this.customFields.definitions() : [];
    const needsHidden =
      Boolean(this.projects) &&
      (filterTreeHasCustomField(viewTree) || filterTreeHasCustomField(query.filterTree));
    const hiddenProjectIds = needsHidden
      ? (await this.projects!.viewScopeFor(actor)).hiddenProjectIds
      : [];
    const spec = counterpartyFilterSqlSpec(new Map(defs.map((d) => [d.id, d])), hiddenProjectIds);
    const parts: Prisma.Sql[] = [];
    if (viewTree) {
      parts.push(
        filterTreeSql(viewTree, spec, resolvedActors, now, {
          tolerateUnknownCustomFields: true,
        }),
      );
    }
    if (query.filterTree) {
      parts.push(
        filterTreeSql(query.filterTree, spec, resolvedActors, now, {
          tolerateUnknownCustomFields: false,
        }),
      );
    }
    if (parts.length === 0) return { hasArchivedRule };
    const extraFilter =
      parts.length === 1 ? parts[0] : Prisma.sql`(${Prisma.join(parts, ' AND ')})`;
    return { extraFilter, hasArchivedRule };
  }

  async card(id: string, viewer: LetterVisibilityViewer): Promise<CounterpartyCard> {
    const row = await this.counterparties.findById(id);
    if (!row) {
      throw DomainException.notFound('Counterparty not found');
    }
    return this.buildCard(row, undefined, viewer);
  }

  /** Сборка карточки из строки (без повторного чтения самой сущности). */
  async buildCard(
    row: CounterpartyRow,
    tx?: TransactionClient,
    viewer?: LetterVisibilityViewer,
  ): Promise<CounterpartyCard> {
    const [contacts, usages] = await Promise.all([
      this.contacts.findByCounterparty(row.id, tx),
      this.countsOf([row.id], viewer),
    ]);
    const counts = usages.get(row.id) ?? { lettersCount: 0, projectsCount: 0 };
    return toCounterpartyCard(row, contacts, counts);
  }

  /** Счётчики связей с правилами видимости писем (#461, Р4) и секретных проектов (SEC-20):
   *  без зрителя (внутренние ответы мутаций) — полные числа, со зрителем — минус
   *  невидимые ему конфиденциальные письма и секретные проекты. */
  private async countsOf(
    ids: readonly string[],
    viewer?: LetterVisibilityViewer,
  ): Promise<Map<string, Omit<CounterpartyCounts, 'contactsCount'>>> {
    const counts = await this.counterparties.countsByIds(ids);
    if (!viewer) return counts;
    const [letterUsages, projectUsages] = await Promise.all([
      this.counterparties.letterUsages(ids),
      this.projects && typeof this.counterparties.projectUsages === 'function'
        ? this.counterparties.projectUsages(ids)
        : Promise.resolve([]),
    ]);
    if (letterUsages.length > 0) {
      const visible = await this.letters.visibleLetterIds(
        letterUsages.map((usage) => usage.sourceId),
        viewer,
      );
      for (const usage of letterUsages) {
        if (visible.has(usage.sourceId)) continue;
        const current = counts.get(usage.counterpartyId);
        if (current) current.lettersCount = Math.max(0, current.lettersCount - 1);
      }
    }
    if (projectUsages.length > 0 && this.projects) {
      const scope = await this.projects.viewScopeFor({
        id: viewer.id,
        permissions: viewer.permissions,
      });
      if (scope.hiddenProjectIds.length > 0) {
        const hidden = new Set(scope.hiddenProjectIds);
        for (const usage of projectUsages) {
          if (!hidden.has(usage.sourceId)) continue;
          const current = counts.get(usage.counterpartyId);
          if (current) current.projectsCount = Math.max(0, current.projectsCount - 1);
        }
      }
    }
    return counts;
  }

  /**
   * Подсказка похожих: точный УНП и/или нечёткое сходство названия
   * (`word_similarity`) с автосменой раскладки по `query.name` (#1807).
   * Пустой запрос — пустой ответ (без запроса к БД).
   */
  async similar(query: SimilarCounterpartiesQuery): Promise<CounterpartyMatch[]> {
    const name = similarNameQuery(query.name);
    const unp = query.unp ?? null;
    if (unp === null && name === '') return [];
    const { result: rows } = await runWithLayoutFallback(
      name ? query.name : undefined,
      (effectiveName) => {
        const normalized = similarNameQuery(effectiveName);
        if (unp === null && normalized === '') return Promise.resolve([]);
        return this.counterparties.findSimilar({
          unp,
          name: normalized,
          threshold: SIMILAR_NAME_THRESHOLD,
          limit: SIMILAR_LIMIT,
        });
      },
      (res) => res.length === 0,
    );
    return rows.map((row) => ({
      id: row.id,
      shortName: row.shortName,
      fullName: row.fullName,
      unp: row.unp,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      matchedBy: row.unpMatch ? 'unp' : 'name',
    }));
  }
}
