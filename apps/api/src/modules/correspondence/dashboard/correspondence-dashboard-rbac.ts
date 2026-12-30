import { Permission, type AuthUser } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';

/** Кросс-фильтры дашборда корреспонденции. */
export interface LetterDashboardCrossFilters {
  projectId?: string;
  letterDirection?: string;
  letterStageId?: string;
  userId?: string;
}

/** Prisma-условие конфиденциальности и скрытых закрытых проектов (1:1 зеркало `letter-query-where.ts`, #2038). */
export function buildLetterConfidentialityWhere(
  actor: AuthUser,
  hiddenProjectIds?: readonly string[],
): Prisma.LetterWhereInput {
  if (actor.permissions.includes(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL)) return {};
  const confidentialWhere: Prisma.LetterWhereInput = {
    OR: [
      { confidential: false },
      { addresseeId: actor.id },
      { registrarId: actor.id },
      { executorId: actor.id },
      { resolverId: actor.id },
      { signedById: actor.id },
      { direction: 'outgoing', createdBy: actor.id },
      { participants: { some: { userId: actor.id } } },
    ],
  };
  if (!hiddenProjectIds || hiddenProjectIds.length === 0) return confidentialWhere;
  return {
    AND: [
      confidentialWhere,
      { OR: [{ projectId: null }, { projectId: { notIn: [...hiddenProjectIds] } }] },
    ],
  };
}

/** Prisma-условия кросс-фильтров полотна для KPI/графиков корреспонденции. */
export function buildLetterCrossFilterWhere(
  filters?: LetterDashboardCrossFilters,
  deptUserIds?: readonly string[],
  includeDirection = true,
): Prisma.LetterWhereInput[] {
  const extra: Prisma.LetterWhereInput[] = [];
  if (filters?.projectId) extra.push({ projectId: filters.projectId });
  if (
    includeDirection &&
    (filters?.letterDirection === 'incoming' || filters?.letterDirection === 'outgoing')
  ) {
    extra.push({ direction: filters.letterDirection });
  }
  if (filters?.letterStageId) extra.push({ stageId: filters.letterStageId });
  if (filters?.userId) {
    extra.push({ OR: [{ addresseeId: filters.userId }, { registrarId: filters.userId }] });
  }
  if (deptUserIds !== undefined) {
    extra.push({
      OR: [{ addresseeId: { in: [...deptUserIds] } }, { registrarId: { in: [...deptUserIds] } }],
    });
  }
  return extra;
}

/** SQL-предикат конфиденциальности, скрытых проектов, рамки и кросс-фильтров писем (1:1 зеркало `letter-query-where.ts`, I8, #2038). */
export function buildLettersRbacSql(
  actor: AuthUser,
  scopeProjectIds: string[] | null,
  filters?: LetterDashboardCrossFilters,
  deptUserIds?: readonly string[],
  hiddenProjectIds?: readonly string[],
): Prisma.Sql[] {
  const parts: Prisma.Sql[] = [
    Prisma.sql`l."deleted_at" IS NULL`,
    Prisma.sql`l."registered_at" IS NOT NULL`,
  ];
  if (!actor.permissions.includes(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL)) {
    parts.push(Prisma.sql`(
      l."confidential" = false
      OR l."addressee_id" = ${actor.id}::uuid
      OR l."registrar_id" = ${actor.id}::uuid
      OR l."executor_id" = ${actor.id}::uuid
      OR l."resolver_id" = ${actor.id}::uuid
      OR l."signed_by_id" = ${actor.id}::uuid
      OR (l."direction" = 'outgoing' AND l."created_by" = ${actor.id}::uuid)
      OR EXISTS (
        SELECT 1 FROM "letter_participants" lp
        WHERE lp."letter_id" = l."id" AND lp."user_id" = ${actor.id}::uuid
      )
    )`);
    if (hiddenProjectIds && hiddenProjectIds.length > 0) {
      parts.push(
        Prisma.sql`(l."project_id" IS NULL OR l."project_id" <> ALL(${[...hiddenProjectIds]}::uuid[]))`,
      );
    }
  }
  if (scopeProjectIds !== null) {
    parts.push(
      scopeProjectIds.length === 0
        ? Prisma.sql`false`
        : Prisma.sql`l."project_id" = ANY(${scopeProjectIds}::uuid[])`,
    );
  }
  if (filters?.projectId) parts.push(Prisma.sql`l."project_id" = ${filters.projectId}::uuid`);
  if (filters?.letterDirection === 'incoming' || filters?.letterDirection === 'outgoing') {
    parts.push(Prisma.sql`l."direction" = ${filters.letterDirection}`);
  }
  if (filters?.letterStageId) {
    parts.push(Prisma.sql`l."stage_id" = ${filters.letterStageId}::uuid`);
  }
  if (filters?.userId) {
    parts.push(
      Prisma.sql`(l."addressee_id" = ${filters.userId}::uuid OR l."registrar_id" = ${filters.userId}::uuid)`,
    );
  }
  if (deptUserIds !== undefined) {
    parts.push(
      deptUserIds.length === 0
        ? Prisma.sql`false`
        : Prisma.sql`(l."addressee_id" = ANY(${[...deptUserIds]}::uuid[]) OR l."registrar_id" = ANY(${[...deptUserIds]}::uuid[]))`,
    );
  }
  return parts;
}
