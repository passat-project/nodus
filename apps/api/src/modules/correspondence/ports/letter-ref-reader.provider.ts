import { Inject, Injectable, Optional } from '@nestjs/common';
import { Permission, type FilterGroup } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import type { FilterTreeEvalContext } from '../../../core/ports/filter-tree-eval.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { letterFilterSqlSpec } from '../letters/letter-filter-sql.js';
import type { LetterRefInfo, LetterRefReader, LetterRefViewer } from './letter-ref-reader.port.js';
import { LETTER_VISIBILITY_READER, type LetterVisibilityReader } from './letter-visibility.port.js';

/**
 * Реализация read-порта писем для ссылок атрибутов (Р5 #631): видимость —
 * существующий порт #461 (canViewLetter по кругу доступа), имя —
 * регистрационный номер и контрагент одним запросом. Надгробия спама
 * отдаются с `deleted` («запись удалена»), но видимыми не являются.
 */
@Injectable()
export class LetterRefReaderProvider implements LetterRefReader {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(LETTER_VISIBILITY_READER) private readonly visibility: LetterVisibilityReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() private readonly featureFlags?: FeatureFlagService,
  ) {}

  async refs(letterIds: readonly string[], tx?: TransactionClient): Promise<LetterRefInfo[]> {
    if (letterIds.length === 0) return [];
    const db = tx ?? this.prisma;
    const rows = await db.letter.findMany({
      where: { id: { in: [...letterIds] } },
      select: {
        id: true,
        regNumber: true,
        subject: true,
        projectId: true,
        counterpartyId: true,
        deletedAt: true,
      },
    });
    const counterpartyIds = [
      ...new Set(rows.map((row) => row.counterpartyId).filter((id): id is string => id !== null)),
    ];
    const counterparties = await db.counterparty.findMany({
      where: { id: { in: counterpartyIds } },
      select: { id: true, shortName: true },
    });
    const nameById = new Map(counterparties.map((row) => [row.id, row.shortName]));
    return rows.map((row) => ({
      id: row.id,
      name: [
        row.regNumber ?? '—',
        row.counterpartyId ? (nameById.get(row.counterpartyId) ?? '') : '',
      ]
        .filter((part) => part !== '')
        .join(' · '),
      deleted: row.deletedAt !== null,
      regNumber: row.regNumber,
      subject: row.subject ?? '',
      projectId: row.projectId,
    }));
  }

  async visibleFor(letterId: string, viewer: LetterRefViewer): Promise<boolean> {
    return (await this.visibleForMany([letterId], viewer)).has(letterId);
  }

  async visibleForMany(
    letterIds: readonly string[],
    viewer: LetterRefViewer,
    opts: { includeDeleted?: boolean } = {},
  ): Promise<ReadonlySet<string>> {
    if (letterIds.length === 0) return new Set();
    return this.visibility.visibleLetterIds([...new Set(letterIds)], viewer, opts);
  }

  /** Базовые SQL-условия видимости зарегистрированных писем для актёра (#1749, #2038). */
  private letterVisibilityParts(
    actor: LetterRefViewer,
    hiddenProjectIds?: readonly string[],
  ): Prisma.Sql[] {
    const canViewConf = actor.permissions.includes(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL);
    const parts: Prisma.Sql[] = [
      Prisma.sql`l.deleted_at IS NULL`,
      Prisma.sql`l.registered_at IS NOT NULL`,
    ];
    if (!canViewConf) {
      parts.push(Prisma.sql`(
        l.confidential = false
        OR l.registrar_id = ${actor.id}::uuid
        OR l.addressee_id = ${actor.id}::uuid
        OR l.executor_id = ${actor.id}::uuid
        OR l.resolver_id = ${actor.id}::uuid
        OR (l.direction = 'outgoing' AND l.created_by = ${actor.id}::uuid)
        OR l.signed_by_id = ${actor.id}::uuid
        OR EXISTS (
          SELECT 1 FROM letter_participants lp
          WHERE lp.letter_id = l.id AND lp.user_id = ${actor.id}::uuid
        )
      )`);
      if (hiddenProjectIds && hiddenProjectIds.length > 0) {
        parts.push(
          Prisma.sql`(l.project_id IS NULL OR l.project_id::text <> ALL(${[...hiddenProjectIds]}))`,
        );
      }
    }
    return parts;
  }

  /** Число видимых актёру писем, подходящих под `filterTree` определения атрибута (#1749, #2038). */
  async countMatchingFilter(ctx: FilterTreeEvalContext): Promise<number> {
    if (this.featureFlags && !(await this.featureFlags.isEnabled('correspondence'))) return 0;
    const scope = this.projects ? await this.projects.freshViewScopeFor(ctx.actor) : undefined;
    const parts = this.letterVisibilityParts(ctx.actor, scope?.hiddenProjectIds);
    if (ctx.filterTree) {
      parts.push(
        filterTreeSql(
          ctx.filterTree,
          letterFilterSqlSpec(ctx.defs, scope?.hiddenProjectIds ?? []),
          ctx.resolvedActors,
          ctx.now ?? new Date(),
          { tolerateUnknownCustomFields: true },
        ),
      );
    }
    const where = Prisma.join(parts, ' AND ');
    const rows = await (ctx.tx ?? this.prisma).$queryRaw<{ count: number }[]>(
      Prisma.sql`SELECT COUNT(*)::int AS count FROM letters l WHERE ${where}`,
    );
    return Number(rows[0]?.count ?? 0);
  }

  /** Подмножество `letterIds`, видимых актёру и удовлетворяющих `filterTree` (#1749). */
  async filterMatchingIds(
    letterIds: readonly string[],
    ctx: FilterTreeEvalContext & { filterTree: FilterGroup },
  ): Promise<ReadonlySet<string>> {
    if (letterIds.length === 0) return new Set();
    if (this.featureFlags && !(await this.featureFlags.isEnabled('correspondence'))) {
      return new Set();
    }
    const visible = await this.visibleForMany(letterIds, ctx.actor);
    if (visible.size === 0) return new Set();
    const scope = this.projects ? await this.projects.freshViewScopeFor(ctx.actor) : undefined;
    const parts: Prisma.Sql[] = [
      Prisma.sql`l.id = ANY(${[...visible]}::uuid[])`,
      filterTreeSql(
        ctx.filterTree,
        letterFilterSqlSpec(ctx.defs, scope?.hiddenProjectIds ?? []),
        ctx.resolvedActors,
        ctx.now ?? new Date(),
        { tolerateUnknownCustomFields: true },
      ),
    ];
    const where = Prisma.join(parts, ' AND ');
    const rows = await (ctx.tx ?? this.prisma).$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT l.id FROM letters l WHERE ${where}`,
    );
    return new Set(rows.map((r) => r.id));
  }
}
