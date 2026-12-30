import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  formatDurationMinutes,
  listsStrings,
  type AuthUser,
  type CustomFieldDefinition,
  type ListEntity,
  type ListLettersQuery,
  type ListSort,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { resolveVisibleRefIdsForFilters } from '../../../core/lists/filter-ref-visibility.helper.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import { runWithLayoutFallback } from '../../../core/search/layout-fallback.helper.js';
import { formatCfValue } from '../../../core/lists/list-cf-format.js';
import {
  buildStageFlagIndex,
  filterSql,
  type ListSqlContext,
} from '../../../core/lists/list-ext-sql.js';
import { companyDate } from '../../../core/time/company-time.js';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  COUNTERPARTY_READER,
  type CounterpartyReader,
} from '../../crm/ports/counterparty-reader.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  DICTIONARY_READER,
  type DictionaryReader,
} from '../../dictionaries/ports/dictionary-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type {
  ListExportQuery,
  ListExportRow,
  ListExportSource,
} from '../../views/list-export-source.port.js';
import { canRegisterLetters, canViewConfidential } from '../access/letter-access.js';
import { letterFilterSqlSpec } from '../letters/letter-filter-sql.js';
import {
  extractJournalStages,
  journalFiltersSql,
  presetSql,
} from '../letters/letter-journal-sql.js';
import {
  LettersExtRepository,
  letterListSqlContext,
  type LetterExportRow,
} from '../letters/letters-ext.repository.js';

/** Порция строк между разрешениями имён. */
const CHUNK = 500;
const SEARCH_COUNTERPARTIES = 50;

/**
 * Источник строк выгрузки CSV «письма» (#435, #465): та же видимость ящика и
 * конфиденциальности, рамка, пресеты, фильтры и все 19 системных колонок, что
 * у ext-списка писем. Посторонним конфиденциальные письма и чужие черновики
 * в выгрузку не попадают.
 */
@Injectable()
export class LetterListExportSource implements ListExportSource {
  constructor(
    private readonly repo: LettersExtRepository,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(COUNTERPARTY_READER) private readonly counterparties: CounterpartyReader,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Optional() @Inject(DICTIONARY_READER) private readonly dictionaries?: DictionaryReader,
  ) {}

  supports(entity: ListEntity): boolean {
    return entity === 'letter';
  }

  async count(actor: AuthUser, query: ListExportQuery): Promise<number> {
    const { result } = await runWithLayoutFallback(
      query.letterJournal?.search,
      async (effectiveSearch) => {
        const { where } = await this.exportWhere(actor, this.withSearch(query, effectiveSearch));
        return this.repo.count(where);
      },
      (n) => n === 0,
    );
    return result;
  }

  async *rows(
    actor: AuthUser,
    query: ListExportQuery,
    chunk = CHUNK,
  ): AsyncGenerator<ListExportRow, void, void> {
    const sorts: ListSort[] =
      query.sort.length > 0 ? query.sort : [{ field: 'regNumber', dir: 'desc' }];
    // При 0 строк по исходному поиску переключаемся на fallback-раскладку до отдачи чанков (#1807).
    const { result: first } = await runWithLayoutFallback(
      query.letterJournal?.search,
      async (effectiveSearch) => {
        const ctxData = await this.exportWhere(actor, this.withSearch(query, effectiveSearch));
        const page = await this.repo.exportPage(
          ctxData.where,
          sorts,
          undefined,
          chunk,
          ctxData.ctx,
        );
        return { ...ctxData, page };
      },
      (res) => res.page.rows.length === 0,
    );
    let page = first.page;
    while (page.rows.length > 0) {
      yield* await this.hydrateChunk(actor, page.rows, first.defOf);
      if (!page.next) break;
      page = await this.repo.exportPage(first.where, sorts, page.next, chunk, first.ctx);
    }
  }

  /** Подменяет поисковую строку журнала писем для fallback по раскладке (#1807). */
  private withSearch(query: ListExportQuery, effectiveSearch: string): ListExportQuery {
    if (!query.letterJournal) return query;
    return {
      ...query,
      letterJournal: { ...query.letterJournal, search: effectiveSearch || undefined },
    };
  }

  /** WHERE выгрузки: та же видимость (`frameSql`), пресет, фильтры журнала,
   *  неснимаемая рамка `scope` и расширенный фильтр #435. */
  private async exportWhere(
    actor: AuthUser,
    query: ListExportQuery,
  ): Promise<{
    where: Prisma.Sql;
    ctx: ListSqlContext;
    defOf: Map<string, CustomFieldDefinition>;
  }> {
    const j = query.letterJournal;
    const canRegister = canRegisterLetters(actor);
    if (j?.box === 'new' && !canRegister) {
      throw new DomainException(ErrorCode.FORBIDDEN, 'Letter registration permission required');
    }
    const [defs, stageFlags, portfolioProjectIds, projectScope] = await Promise.all([
      this.customFields.definitions(),
      this.catalog.liveStageFlags('letter'),
      j?.portfolioId && this.projects.visibleProjectIdsInPortfolio
        ? this.projects.visibleProjectIdsInPortfolio(actor, j.portfolioId)
        : Promise.resolve(undefined),
      this.projects.viewScopeFor
        ? this.projects.viewScopeFor(actor)
        : Promise.resolve({ visibleProjectIds: [], hiddenProjectIds: [] }),
    ]);
    const hiddenProjectIds = projectScope.hiddenProjectIds;
    const defOf = new Map(defs.map((d) => [d.id, d]));
    // Проверяем видимость ссылочных `cf.*` UUID до генерации SQL (I8).
    const visibleRefIdsByType = await resolveVisibleRefIdsForFilters(
      this.customFields,
      defOf,
      actor,
      query.filter,
      query.filterTrees ?? [],
    );
    const ctx = letterListSqlContext(defOf, hiddenProjectIds, visibleRefIdsByType);
    const parts: Prisma.Sql[] = this.repo.frameSql(
      { box: j?.box, preset: j?.preset },
      actor.id,
      canViewConfidential(actor),
      canRegister,
    );
    // Исключённый из закрытого проекта не должен выгружать его письма в CSV (I8, #2038).
    if (!canViewConfidential(actor) && hiddenProjectIds.length > 0) {
      parts.push(
        Prisma.sql`(l.project_id IS NULL OR l.project_id::text <> ALL(${hiddenProjectIds}))`,
      );
    }
    if (j) {
      parts.push(
        ...journalFiltersSql(j as ListLettersQuery, portfolioProjectIds, hiddenProjectIds),
      );
      if (j.preset) {
        parts.push(
          presetSql(j.preset, {
            userId: actor.id,
            canRegister,
            stages: extractJournalStages(stageFlags),
            box: j.box,
            today: companyDate(new Date()),
          }),
        );
      }
      if (j.search) {
        const cpIds = await this.counterparties.searchIds(j.search, SEARCH_COUNTERPARTIES);
        parts.push(this.repo.searchSql(j.search, cpIds));
      }
    }
    if (query.scope.kind === 'project') {
      const targetProject = query.scope.projectId.toLowerCase();
      parts.push(
        hiddenProjectIds.some((id) => id.toLowerCase() === targetProject)
          ? Prisma.sql`FALSE`
          : Prisma.sql`l.project_id = ${query.scope.projectId}::uuid`,
      );
    }
    if (query.scope.kind === 'type_default') {
      parts.push(Prisma.sql`l.type_id = ${query.scope.typeId}::uuid`);
    }
    if (query.filter.length > 0) {
      parts.push(filterSql(query.filter, ctx, buildStageFlagIndex(stageFlags)));
    }
    if (query.filterTrees && query.filterTrees.length > 0) {
      parts.push(
        filterTreeSql(
          query.filterTrees,
          letterFilterSqlSpec(defOf, hiddenProjectIds, visibleRefIdsByType),
          query.resolvedActors,
          new Date(),
          { tolerateUnknownCustomFields: true },
        ),
      );
    }
    return { where: Prisma.join(parts, ' AND '), ctx, defOf };
  }

  private async *hydrateChunk(
    actor: AuthUser,
    rows: readonly LetterExportRow[],
    defOf: ReadonlyMap<string, CustomFieldDefinition>,
  ): AsyncGenerator<ListExportRow, void, void> {
    const userIds = [
      ...new Set(
        rows
          .flatMap((r) => [r.addresseeId, r.executorId, r.resolverId, r.createdBy, r.signedById])
          .filter((id): id is string => id !== null),
      ),
    ];
    const dictIds = [
      ...new Set(
        rows
          .flatMap((r) => [r.receiptMethodId, r.sendMethodId])
          .filter((id): id is string => id !== null),
      ),
    ];
    const [stages, types, counterparties, users, projects, dictItems, cfRefs] = await Promise.all([
      this.catalog.stagesByIds([...new Set(rows.map((r) => r.stageId))]),
      this.catalog.typeRefs([...new Set(rows.map((r) => r.typeId))]),
      this.counterparties.refs(
        rows.map((r) => r.counterpartyId).filter((id): id is string => id !== null),
      ),
      this.profiles.findRefs(userIds),
      this.projects.refsFor(
        actor,
        rows.map((r) => r.projectId).filter((id): id is string => id !== null),
      ),
      this.dictionaries && dictIds.length > 0
        ? this.dictionaries.itemRefs(dictIds)
        : Promise.resolve([]),
      this.customFields.refsMany(
        rows.map((r) => (r.customFields ?? {}) as Record<string, never>),
        actor,
      ),
    ]);
    const stageNames = new Map(stages.map((s) => [s.id, s.name]));
    const typeNames = new Map(types.map((t) => [t.id, t.name]));
    const counterpartyNames = new Map(counterparties.map((c) => [c.id, c.name]));
    const userNames = new Map(users.map((u) => [u.id, u.displayName]));
    const projectNames = new Map(projects.map((p) => [p.id, p.name]));
    const dictNames = new Map(dictItems.map((d) => [d.id, d.name]));
    const refNames = new Map<string, string | null>(cfRefs.map((ref) => [ref.id, ref.name]));

    for (const row of rows) {
      const sentDate = row.sentAt ?? row.theirDate;
      const values: Record<string, string | number | null> = {
        regNumber: row.regNumber,
        regDate: row.regDate?.toISOString().slice(0, 10) ?? null,
        correspondent: row.counterpartyId
          ? (counterpartyNames.get(row.counterpartyId) ?? null)
          : null,
        subject: row.subject,
        sentAt: sentDate?.toISOString().slice(0, 10) ?? null,
        createdAt: row.createdAt.toISOString(),
        deadline: row.responseDeadline?.toISOString().slice(0, 10) ?? null,
        assignee: row.addresseeId ? (userNames.get(row.addresseeId) ?? null) : null,
        executor: row.executorId ? (userNames.get(row.executorId) ?? null) : null,
        resolver: row.resolverId ? (userNames.get(row.resolverId) ?? null) : null,
        author: userNames.get(row.createdBy) ?? null,
        signedBy: row.signedById ? (userNames.get(row.signedById) ?? null) : null,
        receiptMethod: row.receiptMethodId ? (dictNames.get(row.receiptMethodId) ?? null) : null,
        sendMethod: row.sendMethodId ? (dictNames.get(row.sendMethodId) ?? null) : null,
        assignmentsCount: row.assignmentsTotal,
        spentMinutes:
          row.assignmentsSpentMinutes > 0
            ? formatDurationMinutes(row.assignmentsSpentMinutes)
            : null,
        type: typeNames.get(row.typeId) ?? null,
        project: row.projectId ? (projectNames.get(row.projectId) ?? null) : null,
        stage: stageNames.get(row.stageId) ?? null,
      };
      const raw = (row.customFields ?? {}) as Record<string, unknown>;
      for (const [fieldId, def] of defOf) {
        values[`cf.${fieldId}`] = formatCfValue(def, raw[fieldId], refNames, BOOL_LABELS);
      }
      yield { id: row.id, values };
    }
  }
}

const BOOL_LABELS = listsStrings.boolLabels;
