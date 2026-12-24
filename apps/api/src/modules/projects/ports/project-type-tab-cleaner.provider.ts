import { Injectable, Optional } from '@nestjs/common';
import { PROJECT_EVENTS, parsePinnedCardTabs } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import type {
  ProjectTypeReportUsage,
  ProjectTypeTabCleaner,
} from '../../../core/ports/project-type-tab-cleaner.port.js';

/**
 * Реализация write/read-порта `PROJECT_TYPE_TAB_CLEANER` (#1466, I3/I6):
 * - находит типы проектов, в которых закреплён шаблон отчёта (`GET /reports/:id/usage`);
 * - при удалении шаблона синхронно очищает ссылки `source.kind === 'report'` в
 *   `project_types.default_tabs_json` под `SELECT ... FOR UPDATE`.
 */
@Injectable()
export class ProjectTypeTabCleanerProvider implements ProjectTypeTabCleaner {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly eventBus?: EventBus,
  ) {}

  async findTypesUsingReport(reportId: string): Promise<ProjectTypeReportUsage[]> {
    const types = await this.prisma.projectType.findMany({
      select: { id: true, name: true, defaultTabsJson: true },
      orderBy: { name: 'asc' },
    });
    const used: ProjectTypeReportUsage[] = [];
    for (const row of types) {
      const tabs = parsePinnedCardTabs(row.defaultTabsJson);
      if (tabs.some((t) => t.source.kind === 'report' && t.source.reportId === reportId)) {
        used.push({ id: row.id, name: row.name });
      }
    }
    return used;
  }

  async removeReportFromProjectTypes(
    reportId: string,
    tx: TransactionClient,
    actorId?: string,
  ): Promise<string[]> {
    const lockedRows = await tx.$queryRaw<
      { id: string; default_tabs_json: unknown }[]
    >`SELECT "id", "default_tabs_json" FROM "project_types" ORDER BY "id" ASC FOR UPDATE`;

    const affectedIds: string[] = [];
    for (const row of lockedRows) {
      const tabs = parsePinnedCardTabs(row.default_tabs_json);
      const next = tabs.filter(
        (t) => !(t.source.kind === 'report' && t.source.reportId === reportId),
      );
      if (next.length === tabs.length) continue;
      await tx.projectType.update({
        where: { id: row.id },
        data: { defaultTabsJson: next as unknown as Prisma.InputJsonValue },
      });
      affectedIds.push(row.id);
      if (this.eventBus) {
        await this.eventBus.emit(
          tx,
          PROJECT_EVENTS.TYPE_CHANGED,
          { typeId: row.id, change: 'updated', fields: ['defaultTabs'] },
          { actorId, aggregateType: 'project_type', aggregateId: row.id },
        );
      }
    }
    return affectedIds;
  }
}
