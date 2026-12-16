import { Permission } from '@nodus/contracts';

import type { PrismaService } from '../../core/database/prisma.service.js';

/** Считает живые (неархивные) проекты по типам строго в пределах видимости актёра (I8, #1616). */
export async function countVisibleProjectsByType(
  prisma: PrismaService,
  actor: { id: string; permissions: readonly string[] },
): Promise<Map<string, number>> {
  const canViewSecret = actor.permissions.includes(Permission.PROJECT_VIEW_SECRET);
  const grouped = await prisma.project.groupBy({
    by: ['typeId'],
    _count: { _all: true },
    where: {
      archivedAt: null,
      ...(canViewSecret
        ? {}
        : { OR: [{ visibility: 'open' }, { participants: { some: { userId: actor.id } } }] }),
    },
  });
  return new Map(grouped.map((row) => [row.typeId, row._count._all]));
}
