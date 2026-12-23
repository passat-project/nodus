import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ancestorFieldKey,
  indicatorFieldKey,
  listsStrings,
  Permission,
  type AuthUser,
  type CustomFieldDefinition,
  type ListEntity,
  type ListSort,
} from '@nodus/contracts';

import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import { filterTreeHasCustomField } from '../../../core/ports/filter-tree-eval.port.js';
import { formatCfValue } from '../../../core/lists/list-cf-format.js';
import {
  buildStageFlagIndex,
  filterSql,
  type ListExtCursor,
  type ListSqlContext,
} from '../../../core/lists/list-ext-sql.js';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import type {
  ListExportQuery,
  ListExportRow,
  ListExportSource,
} from '../../views/list-export-source.port.js';
import {
  buildFolderIndicatorSqlDefs,
  formatIndicatorForCsv,
} from '../indicators/folder-indicator-defs.js';
import { FolderIndicatorHydratorService } from '../indicators/folder-indicator-hydrator.service.js';
import { NodeKindsRepository } from '../project-node-kinds.repository.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { assertProjectVisible } from '../project-members.access.js';
import { folderFilterSqlSpec } from '../project-filter-sql.js';
import { ProjectFoldersRepository, folderListSqlContext } from '../project-folders.repository.js';
import { ProjectsRepository } from '../projects.repository.js';

/** Порция строк между разрешениями имён. */
const CHUNK = 500;

/**
 * Источник строк выгрузки CSV «папки проекта» (#435): рамка проекта — путь
 * сущности (scope обязан быть project; проверяет сервис экспорта), видимость
 * проекта — как у структуры (секретный не-участнику — 404 без оракула).
 */
@Injectable()
export class FolderListExportSource implements ListExportSource {
  constructor(
    private readonly repo: ProjectFoldersRepository,
    private readonly kinds: NodeKindsRepository,
    private readonly projects: ProjectsRepository,
    private readonly participants: ProjectParticipantsRepository,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Optional() private readonly indicatorHydrator?: FolderIndicatorHydratorService,
  ) {}

  supports(entity: ListEntity): boolean {
    return entity === 'folder';
  }

  /** Человекочитаемые заголовки показателей (`ind.*`) и предков (`ancestor.*`) для CSV (#469). */
  async columnLabels(actor: AuthUser): Promise<ReadonlyMap<string, string>> {
    const kinds = await this.kinds.list();
    const hidden = this.indicatorHydrator
      ? await this.indicatorHydrator.hiddenIndicatorIds(actor, kinds)
      : new Set<string>();
    const map = new Map<string, string>();
    for (const kind of kinds) {
      map.set(ancestorFieldKey(kind.id), `${listsStrings.panel.ancestorFieldPrefix}${kind.name}`);
      for (const ind of kind.indicators ?? []) {
        if (!hidden.has(ind.id)) map.set(indicatorFieldKey(ind.id), ind.name);
      }
    }
    return map;
  }

  async count(actor: AuthUser, query: ListExportQuery): Promise<number> {
    if (query.scope.kind !== 'project') return 0;
    await assertProjectVisible(actor, query.scope.projectId, this.projects, this.participants);
    const { filter } = await this.context(actor, query);
    return this.repo.count(query.scope.projectId, filter);
  }

  async *rows(
    actor: AuthUser,
    query: ListExportQuery,
    chunk = CHUNK,
  ): AsyncGenerator<ListExportRow, void, void> {
    if (query.scope.kind !== 'project') return;
    await assertProjectVisible(actor, query.scope.projectId, this.projects, this.participants);
    const sorts: ListSort[] = query.sort;
    const appendTreeOrder = query.sort.length === 0;
    const { filter, ctx, defOf } = await this.context(actor, query);
    let cursor: ListExtCursor | undefined;
    do {
      const page = await this.repo.exportPage(
        query.scope.projectId,
        sorts,
        cursor,
        chunk,
        ctx,
        filter,
        appendTreeOrder,
      );
      if (page.rows.length === 0) break;
      yield* await this.hydrateChunk(actor, page.rows, defOf);
      cursor = page.next ?? undefined;
    } while (cursor);
  }

  private async context(
    actor: AuthUser,
    query: ListExportQuery,
  ): Promise<{
    filter: Prisma.Sql;
    ctx: ListSqlContext;
    defOf: Map<string, CustomFieldDefinition>;
  }> {
    const [defs, kinds] = await Promise.all([this.customFields.definitions(), this.kinds.list()]);
    const defOf = new Map(defs.map((d) => [d.id, d]));
    const hidden = this.indicatorHydrator
      ? await this.indicatorHydrator.hiddenIndicatorIds(actor, kinds)
      : new Set<string>();
    const indicatorDefs = buildFolderIndicatorSqlDefs(kinds, defOf, hidden);
    const ancestorKindIds = new Set(kinds.map((k) => k.id));
    const ctx = folderListSqlContext(defOf, indicatorDefs, ancestorKindIds);
    // У папок `type_is`/`type_in` фильтруют по `n.kind_id`, статусные предикаты ложны.
    const parts: Prisma.Sql[] = [filterSql(query.filter, ctx, buildStageFlagIndex([]))];
    if (query.filterTrees && query.filterTrees.length > 0) {
      const needsHidden =
        !actor.permissions.includes(Permission.PROJECT_VIEW_SECRET) &&
        typeof this.projects.secretProjectIds === 'function' &&
        query.filterTrees.some((tree) => filterTreeHasCustomField(tree));
      let hiddenProjectIds: string[] = [];
      if (needsHidden) {
        const [mine, secrets] = await Promise.all([
          this.projects.participantProjectIds(actor.id),
          this.projects.secretProjectIds(),
        ]);
        const mySet = new Set(mine);
        hiddenProjectIds = secrets.filter((id) => !mySet.has(id));
      }
      parts.push(
        filterTreeSql(
          query.filterTrees,
          folderFilterSqlSpec(defOf, indicatorDefs, ancestorKindIds, hiddenProjectIds),
          query.resolvedActors,
          new Date(),
          { tolerateUnknownCustomFields: true },
        ),
      );
    }
    return {
      filter: parts.length === 1 ? parts[0]! : Prisma.join(parts, ' AND '),
      ctx,
      defOf,
    };
  }

  private async *hydrateChunk(
    actor: AuthUser,
    rows: Awaited<ReturnType<ProjectFoldersRepository['exportPage']>>['rows'],
    defOf: ReadonlyMap<string, CustomFieldDefinition>,
  ): AsyncGenerator<ListExportRow, void, void> {
    const [kinds, cfRefs] = await Promise.all([
      this.kinds.list(),
      this.customFields.refsMany(
        rows.map((r) => (r.customFields ?? {}) as Record<string, never>),
        actor,
      ),
    ]);
    const indicatorsByNode = this.indicatorHydrator
      ? await this.indicatorHydrator.hydrateMany(actor, rows, kinds)
      : undefined;
    const kindNames = new Map(kinds.map((k) => [k.id, k.name]));
    const refNames = new Map<string, string | null>(cfRefs.map((ref) => [ref.id, ref.name]));

    for (const row of rows) {
      const values: Record<string, string | number | null> = {
        name: row.name,
        kind: kindNames.get(row.kindId) ?? null,
        createdAt: row.createdAt.toISOString(),
      };
      const raw = (row.customFields ?? {}) as Record<string, unknown>;
      for (const [fieldId, def] of defOf) {
        values[`cf.${fieldId}`] = formatCfValue(def, raw[fieldId], refNames, BOOL_LABELS);
      }
      const indValues = indicatorsByNode?.get(row.id) ?? {};
      for (const [indId, indVal] of Object.entries(indValues)) {
        values[`ind.${indId}`] = formatIndicatorForCsv(indVal, BOOL_LABELS);
      }
      for (const kind of kinds) {
        values[ancestorFieldKey(kind.id)] = row.ancestors?.[kind.id]?.name ?? null;
      }
      yield { id: row.id, values };
    }
  }
}

const BOOL_LABELS = listsStrings.boolLabels;
