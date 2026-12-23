import { Inject, Injectable, Optional } from '@nestjs/common';
import type { ContactRef, CounterpartyRef, FilterGroup } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import {
  filterTreeHasCustomField,
  filterTreeHasField,
  type FilterTreeEvalContext,
} from '../../../core/ports/filter-tree-eval.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { counterpartyFilterSqlSpec } from '../counterparties/counterparty-filter-sql.js';
import { CounterpartiesRepository } from '../counterparties/counterparties.repository.js';
import { ContactsRepository } from '../contacts/contacts.repository.js';
import type { CounterpartyReader } from './counterparty-reader.port.js';

/**
 * Реализация read-порта контрагентов (ADR-0012): наружу — только интерфейс,
 * таблицы crm читаются через собственные репозитории модуля. `name` ссылки —
 * краткое (витринное) название, как в остальных ref-контрактах.
 */
@Injectable()
export class CounterpartyReaderProvider implements CounterpartyReader {
  constructor(
    private readonly counterparties: CounterpartiesRepository,
    private readonly contacts: ContactsRepository,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly featureFlags?: FeatureFlagService,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async refs(ids: readonly string[], tx?: TransactionClient): Promise<CounterpartyRef[]> {
    if (ids.length === 0) return [];
    const rows = await this.counterparties.findRefs(ids, tx);
    return rows.map((row) => ({ id: row.id, name: row.shortName }));
  }

  async activeRef(id: string): Promise<CounterpartyRef | null> {
    const row = await this.counterparties.findActiveRef(id);
    return row ? { id: row.id, name: row.shortName } : null;
  }

  async activeRefs(ids: readonly string[]): Promise<CounterpartyRef[]> {
    if (ids.length === 0) return [];
    const rows = await this.counterparties.findActiveRefs(ids);
    return rows.map((row) => ({ id: row.id, name: row.shortName }));
  }

  async contactRefs(ids: readonly string[], tx?: TransactionClient): Promise<ContactRef[]> {
    if (ids.length === 0) return [];
    const rows = await this.contacts.findRefs(ids, tx);
    return rows.map((row) => ({ id: row.id, fullName: row.fullName, position: row.position }));
  }

  async activeContact(counterpartyId: string, contactId: string): Promise<ContactRef | null> {
    const row = await this.contacts.findActiveRef(counterpartyId, contactId);
    return row ? { id: row.id, fullName: row.fullName, position: row.position } : null;
  }

  searchIds(query: string, limit: number): Promise<string[]> {
    return this.counterparties.searchIds(query, limit);
  }

  async findContactsByEmail(
    email: string,
  ): Promise<{ counterpartyId: string; contactId: string }[]> {
    const rows = await this.contacts.findByEmail(email);
    return rows.map((row) => ({ counterpartyId: row.counterpartyId, contactId: row.id }));
  }

  /** Скрытые секретные проекты актёра для маскирования `cf.*` типа `project` (#1749). */
  private async hiddenProjectsFor(ctx: FilterTreeEvalContext): Promise<readonly string[]> {
    if (!this.projects || !filterTreeHasCustomField(ctx.filterTree)) return [];
    const scope = await this.projects.freshViewScopeFor(ctx.actor);
    return scope.hiddenProjectIds;
  }

  /** Число контрагентов, подходящих под `filterTree` определения атрибута (#1749). */
  async countMatchingFilter(ctx: FilterTreeEvalContext): Promise<number> {
    if (!this.prisma) return 0;
    if (this.featureFlags && !(await this.featureFlags.isEnabled('crm'))) return 0;
    const hiddenProjectIds = await this.hiddenProjectsFor(ctx);
    const parts: Prisma.Sql[] = [];
    if (!filterTreeHasField(ctx.filterTree, 'archived')) {
      parts.push(Prisma.sql`c.archived_at IS NULL`);
    }
    if (ctx.filterTree) {
      parts.push(
        filterTreeSql(
          ctx.filterTree,
          counterpartyFilterSqlSpec(ctx.defs, hiddenProjectIds),
          ctx.resolvedActors,
          ctx.now ?? new Date(),
          { tolerateUnknownCustomFields: true },
        ),
      );
    }
    const where = parts.length > 0 ? Prisma.join(parts, ' AND ') : Prisma.sql`true`;
    const rows = await (ctx.tx ?? this.prisma).$queryRaw<{ count: number }[]>(
      Prisma.sql`SELECT COUNT(*)::int AS count FROM counterparties c WHERE ${where}`,
    );
    return Number(rows[0]?.count ?? 0);
  }

  /** Подмножество активных `ids` контрагентов, удовлетворяющих `filterTree` (#1749). */
  async filterMatchingIds(
    ids: readonly string[],
    ctx: FilterTreeEvalContext & { filterTree: FilterGroup },
  ): Promise<ReadonlySet<string>> {
    if (ids.length === 0 || !this.prisma) return new Set();
    if (this.featureFlags && !(await this.featureFlags.isEnabled('crm'))) return new Set();
    const hiddenProjectIds = await this.hiddenProjectsFor(ctx);
    const parts: Prisma.Sql[] = [
      Prisma.sql`c.id = ANY(${[...new Set(ids)]}::uuid[])`,
      filterTreeSql(
        ctx.filterTree,
        counterpartyFilterSqlSpec(ctx.defs, hiddenProjectIds),
        ctx.resolvedActors,
        ctx.now ?? new Date(),
        { tolerateUnknownCustomFields: true },
      ),
    ];
    if (!filterTreeHasField(ctx.filterTree, 'archived')) {
      parts.push(Prisma.sql`c.archived_at IS NULL`);
    }
    const where = Prisma.join(parts, ' AND ');
    const rows = await (ctx.tx ?? this.prisma).$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT c.id FROM counterparties c WHERE ${where}`,
    );
    return new Set(rows.map((r) => r.id));
  }
}
