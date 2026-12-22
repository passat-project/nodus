import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  ErrorCode,
  listsStrings,
  type AuthUser,
  type CustomFieldValue,
  type ListEntity,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import { formatCfValue } from '../../../core/lists/list-cf-format.js';
import {
  assertListField,
  buildStageFlagIndex,
  filterSql,
  type ListExtCursor,
} from '../../../core/lists/list-ext-sql.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import type {
  ListExportQuery,
  ListExportRow,
  ListExportSource,
} from '../../views/list-export-source.port.js';
import { RegistriesRepository } from '../registries.repository.js';
import { RegistryAccessService } from '../registry-access.service.js';
import { RegistryRowsHydrator } from '../registry-rows-hydrator.js';
import {
  buildRegistryRowsWhereSql,
  registryRowListSqlContext,
  RegistryRowsRepository,
} from '../registry-rows.repository.js';
import { registryRowFilterSqlSpec } from '../registry-rows.sql.js';

/**
 * Источник строк выгрузки CSV для реестров (#636 + #435):
 * выгружает только строки, видимые актору (права реестра + контекстная видимость),
 * с теми же фильтрами, сортировкой и свежими формулами, что и экран реестра.
 */
@Injectable()
export class RegistryListExportSourceProvider implements ListExportSource {
  constructor(
    private readonly registries: RegistriesRepository,
    private readonly rowsRepo: RegistryRowsRepository,
    private readonly access: RegistryAccessService,
    private readonly hydrator: RegistryRowsHydrator,
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly cfRegistry: CustomFieldRegistry,
    @Optional() private readonly flags?: FeatureFlagService,
  ) {}

  supports(entity: ListEntity): boolean {
    return entity === 'registry_row';
  }

  async count(actor: AuthUser, query: ListExportQuery): Promise<number> {
    const { where } = await this.buildQuery(actor, query);
    return this.rowsRepo.countWhere(where);
  }

  async *rows(
    actor: AuthUser,
    query: ListExportQuery,
    chunk = 500,
  ): AsyncGenerator<ListExportRow, void, void> {
    const { registry, defs, ctx, where } = await this.buildQuery(actor, query);
    let cursor: ListExtCursor | undefined;
    while (true) {
      const page = await this.rowsRepo.page(where, query.sort, cursor, chunk, ctx);
      const hasMore = page.ids.length > chunk;
      const ids = page.ids.slice(0, chunk);
      if (ids.length === 0) break;

      const rawRows = await this.rowsRepo.findManyByIds(ids);
      const byId = new Map(rawRows.map((r) => [r.id, r]));
      const ordered = ids
        .map((id) => byId.get(id))
        .filter((r): r is NonNullable<typeof r> => Boolean(r));
      const hydrated = await this.hydrator.hydrateMany(actor, registry, ordered, defs);

      for (const row of hydrated) {
        const refNames = new Map<string, string | null>(
          row.customFieldRefs.map((ref) => [ref.id, ref.name]),
        );
        const values: Record<string, string | number | null> = {
          createdAt: row.createdAt,
          author: row.createdBy.displayName,
          project: row.context.project?.name ?? null,
          folder: row.context.node?.name ?? null,
          task: row.context.task ? `#${row.context.task.number} ${row.context.task.title}` : null,
        };
        for (const def of defs) {
          const raw: CustomFieldValue | undefined = row.customFields[def.id];
          values[`cf.${def.id}`] = formatCfValue(def, raw, refNames, listsStrings.boolLabels);
        }
        yield { id: row.id, values };
      }

      if (!hasMore) break;
      const last = ids.length - 1;
      cursor = { o: page.sortValues[last]!, id: ids[last]! };
    }
  }

  private async buildQuery(actor: AuthUser, query: ListExportQuery) {
    // Фичефлаг `registries` (I10): при выключенном модуле выгрузка недоступна.
    if (this.flags && !(await this.flags.isEnabled('registries'))) {
      throw new DomainException(ErrorCode.REGISTRY_NOT_FOUND, 'Registry not found', undefined, 404);
    }
    if (query.scope.kind !== 'registry') {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Registry export requires registry scope',
        undefined,
        400,
      );
    }
    const registry = await this.registries.findById(query.scope.registryId);
    if (!registry) {
      throw new DomainException(ErrorCode.REGISTRY_NOT_FOUND, 'Registry not found', undefined, 404);
    }
    const accessActor = await this.access.resolveActor(actor);
    const viewer = this.access.viewerAccessFor(registry.accessJson, accessActor);
    if (!viewer.canView || (registry.archivedAt && !accessActor.canManage)) {
      throw new DomainException(ErrorCode.REGISTRY_NOT_FOUND, 'Registry not found', undefined, 404);
    }

    const [defs, visibility] = await Promise.all([
      this.cfRegistry.definitions({ target: { kind: 'registry_kind', id: registry.id } }),
      this.access.resolveVisibilityFilter(actor, { registryId: registry.id }),
    ]);
    const defsById = new Map(defs.map((d) => [d.id, d]));
    const ctx = registryRowListSqlContext(defsById);
    for (const s of query.sort) assertListField(s.field, ctx);
    const filterParts: Prisma.Sql[] = [];
    if (query.filter.length > 0) {
      filterParts.push(filterSql(query.filter, ctx, buildStageFlagIndex([])));
    }
    if (query.filterTrees && query.filterTrees.length > 0) {
      filterParts.push(
        filterTreeSql(
          query.filterTrees,
          registryRowFilterSqlSpec(defsById, visibility.hiddenProjectIds),
          query.resolvedActors,
          new Date(),
          { tolerateUnknownCustomFields: true },
        ),
      );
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
      extraFilter,
    });
    return { registry, defs, ctx, where };
  }
}
