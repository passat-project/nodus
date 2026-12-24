import { Prisma } from '../../../generated/prisma/client.js';
import type { VisibleRefIdsByType } from '../../../core/lists/filter-ref-visibility.helper.js';
import type { ListSqlContext } from '../../../core/lists/list-ext-sql.js';
import { companyTimeZone } from '../../../core/time/company-time.js';
import { uuidArraySql } from './letter-journal-sql.js';

/**
 * SQL-контекст писем для билдеров `core/lists` (#435, #465):
 * все 19 системных полей `LIST_SYSTEM_FIELDS_BY_ENTITY.letter` + атрибуты `l.custom_fields`.
 * `regNumber` в фильтре/группировке — строка номера; для сортировки используется
 * `letterSortSqlContext`, где `regNumber` идёт по моменту регистрации (`COALESCE(registered_at, received_at)`).
 * `hiddenProjectIds` маскирует секретные проекты в системном поле и `cf.*` (NULL вместо UUID).
 */
export function letterListSqlContext(
  defs: ListSqlContext['defs'],
  hiddenProjectIds: readonly string[] = [],
  visibleRefIdsByType?: VisibleRefIdsByType,
): ListSqlContext {
  const ts = (expr: Prisma.Sql) => ({ expr, cast: 'timestamptz' as const });
  const text = (expr: Prisma.Sql) => ({ expr, cast: 'text' as const });
  const uuid = (expr: Prisma.Sql) => ({ expr, cast: 'uuid' as const });
  const num = (expr: Prisma.Sql) => ({ expr, cast: 'numeric' as const });
  const projectExpr =
    hiddenProjectIds.length > 0
      ? Prisma.sql`CASE WHEN l.project_id = ANY(${uuidArraySql(hiddenProjectIds)}) THEN NULL ELSE l.project_id END`
      : Prisma.sql`l.project_id`;
  return {
    entity: 'letter',
    defs,
    systemExpr: {
      regNumber: text(Prisma.sql`l.reg_number`),
      regDate: text(Prisma.sql`l.reg_date::text`),
      correspondent: uuid(Prisma.sql`l.counterparty_id`),
      subject: text(Prisma.sql`l.subject`),
      sentAt: text(
        Prisma.sql`COALESCE(to_char(l.sent_at AT TIME ZONE ${companyTimeZone()}, 'YYYY-MM-DD'), l.their_date::text)`,
      ),
      createdAt: ts(Prisma.sql`l.created_at`),
      deadline: text(Prisma.sql`l.response_deadline::text`),
      assignee: uuid(Prisma.sql`l.addressee_id`),
      executor: uuid(Prisma.sql`l.executor_id`),
      resolver: uuid(Prisma.sql`l.resolver_id`),
      author: uuid(Prisma.sql`l.created_by`),
      signedBy: uuid(Prisma.sql`l.signed_by_id`),
      receiptMethod: uuid(Prisma.sql`l.receipt_method_id`),
      sendMethod: uuid(Prisma.sql`l.send_method_id`),
      assignmentsCount: num(Prisma.sql`l.assignments_total`),
      spentMinutes: num(Prisma.sql`l.assignments_spent_minutes`),
      type: uuid(Prisma.sql`l.type_id`),
      project: uuid(projectExpr),
      stage: uuid(Prisma.sql`l.stage_id`),
    },
    cfColumn: Prisma.sql`l.custom_fields`,
    idExpr: Prisma.sql`l.id`,
    systemPredicates: {
      typeId: Prisma.sql`l.type_id`,
      stageId: Prisma.sql`l.stage_id`,
      systemState: Prisma.sql`l.system_state`,
    },
    ...(hiddenProjectIds.length > 0 ? { hiddenProjectIds } : {}),
    ...(visibleRefIdsByType ? { visibleRefIdsByType } : {}),
  };
}

/**
 * SQL-контекст сортировки писем (#465): сортировка по `regNumber` идёт по
 * моменту регистрации (`COALESCE(l.registered_at, l.received_at)`), а не по
 * лексикографической строке номера («Вх-10/2026» не обгоняет «Вх-2/2026»).
 * При `preserveRegNumberText: true` (группировка по `regNumber`) сохраняется
 * текстовое выражение `l.reg_number`, чтобы порядок строк совпадал с бакетами `groups`.
 */
export function letterSortSqlContext(
  base: ListSqlContext,
  options?: { preserveRegNumberText?: boolean },
): ListSqlContext {
  if (options?.preserveRegNumberText) return base;
  return {
    ...base,
    systemExpr: {
      ...base.systemExpr,
      regNumber: {
        expr: Prisma.sql`COALESCE(l.registered_at, l.received_at)`,
        cast: 'timestamptz' as const,
      },
    },
  };
}
