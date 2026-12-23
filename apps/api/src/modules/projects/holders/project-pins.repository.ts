import { Injectable } from '@nestjs/common';
import type { ProjectListItem } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';

/** Дополняет строки списка проектов персональными флагами закрепления (`isPinned` / `pinnedAt`). */
export function attachProjectPinFlags<T extends ProjectListItem>(
  items: readonly T[],
  pinnedMap: ReadonlyMap<string, Date | string>,
): T[] {
  return items.map((item) => {
    const pinnedAt = pinnedMap.get(item.id);
    return {
      ...item,
      isPinned: pinnedAt !== undefined,
      pinnedAt: pinnedAt
        ? typeof pinnedAt === 'string'
          ? pinnedAt
          : pinnedAt.toISOString()
        : null,
    };
  });
}

/**
 * Репозиторий персональных закреплений проектов (`project_pins`).
 * Хранит только закреплённые пары `(project_id, user_id)`, не смешивая их
 * с `project_views` (отметка просмотра автосмены стадии).
 */
@Injectable()
export class ProjectPinsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Возвращает карту `projectId → pinnedAt` для указанного пользователя среди переданных проектов. */
  async pinnedMapForUser(
    userId: string,
    projectIds: readonly string[],
  ): Promise<Map<string, Date>> {
    if (projectIds.length === 0) return new Map();
    const rows = await this.prisma.projectPin.findMany({
      where: { userId, projectId: { in: [...projectIds] } },
      select: { projectId: true, pinnedAt: true },
    });
    return new Map(rows.map((row) => [row.projectId, row.pinnedAt]));
  }

  /** Идемпотентно закрепляет проект за пользователем (повторный вызов обновляет метку времени). */
  async pin(projectId: string, userId: string): Promise<void> {
    const now = new Date();
    await this.prisma.projectPin.upsert({
      where: { projectId_userId: { projectId, userId } },
      create: { projectId, userId, pinnedAt: now },
      update: { pinnedAt: now },
    });
  }

  /** Идемпотентно снимает закрепление проекта у пользователя. */
  async unpin(projectId: string, userId: string): Promise<void> {
    await this.prisma.projectPin.deleteMany({
      where: { projectId, userId },
    });
  }
}
