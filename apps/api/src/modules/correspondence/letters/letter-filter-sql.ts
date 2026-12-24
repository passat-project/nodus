import { Prisma } from '../../../generated/prisma/client.js';
import type { VisibleRefIdsByType } from '../../../core/lists/filter-ref-visibility.helper.js';
import type { FilterSqlSpec } from '../../../core/lists/filter-tree-sql.js';
import type { ListCfDef } from '../../../core/lists/list-ext-sql.js';
import { companyTimeZone } from '../../../core/time/company-time.js';
import { uuidArraySql } from './letter-journal-sql.js';

/**
 * Единая SQL-спецификация универсального фильтра `FilterGroup` для Писем (#1319).
 * Покрывает все 19 системных полей `LIST_SYSTEM_FIELDS_BY_ENTITY.letter` + `cf.*`,
 * маскирует недоступные зрителю секретные проекты (`hiddenProjectIds` -> NULL)
 * и ограничивает ссылочные UUID видимыми актёру (`visibleRefIdsByType`).
 */
export function letterFilterSqlSpec(
  defs: ReadonlyMap<string, ListCfDef>,
  hiddenProjectIds: readonly string[] = [],
  visibleRefIdsByType?: VisibleRefIdsByType,
): FilterSqlSpec {
  const projectExpr =
    hiddenProjectIds.length > 0
      ? Prisma.sql`CASE WHEN l.project_id = ANY(${uuidArraySql(hiddenProjectIds)}) THEN NULL ELSE l.project_id END`
      : Prisma.sql`l.project_id`;
  return {
    cfColumn: Prisma.sql`l.custom_fields`,
    defs,
    ...(hiddenProjectIds.length > 0 ? { hiddenProjectIds } : {}),
    ...(visibleRefIdsByType ? { visibleRefIdsByType } : {}),
    fields: {
      regNumber: { kind: 'text', expr: Prisma.sql`l.reg_number` },
      regDate: { kind: 'date', expr: Prisma.sql`l.reg_date` },
      correspondent: { kind: 'uuid', expr: Prisma.sql`l.counterparty_id` },
      subject: { kind: 'text', expr: Prisma.sql`l.subject` },
      sentAt: {
        kind: 'date',
        expr: Prisma.sql`COALESCE((l.sent_at AT TIME ZONE ${companyTimeZone()})::date, l.their_date)`,
      },
      createdAt: { kind: 'timestamptz', expr: Prisma.sql`l.created_at` },
      deadline: { kind: 'date', expr: Prisma.sql`l.response_deadline` },
      assignee: { kind: 'actor', expr: Prisma.sql`l.addressee_id` },
      executor: { kind: 'actor', expr: Prisma.sql`l.executor_id` },
      resolver: { kind: 'actor', expr: Prisma.sql`l.resolver_id` },
      author: { kind: 'actor', expr: Prisma.sql`l.created_by` },
      signedBy: { kind: 'actor', expr: Prisma.sql`l.signed_by_id` },
      receiptMethod: { kind: 'uuid', expr: Prisma.sql`l.receipt_method_id` },
      sendMethod: { kind: 'uuid', expr: Prisma.sql`l.send_method_id` },
      assignmentsCount: { kind: 'numeric', expr: Prisma.sql`l.assignments_total` },
      spentMinutes: { kind: 'numeric', expr: Prisma.sql`l.assignments_spent_minutes` },
      type: { kind: 'uuid', expr: Prisma.sql`l.type_id` },
      project: { kind: 'uuid', expr: projectExpr },
      stage: { kind: 'uuid', expr: Prisma.sql`l.stage_id` },
    },
  };
}
