import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { SYSTEM_REPORT_TEMPLATES } from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { ReportsRepository } from './reports.repository.js';

/**
 * Сидер системных шаблонов и стартовых общих отчётов («засев один раз», ADR-0021, #1466):
 * при старте API идемпотентно создаёт отсутствующие системные записи из `SYSTEM_REPORT_TEMPLATES`
 * по уникальному `systemCode`, никогда не перезаписывая правки администратора.
 */
@Injectable()
export class ReportsCatalogSeeder implements OnModuleInit {
  private readonly logger = new Logger(ReportsCatalogSeeder.name);

  constructor(
    private readonly repo: ReportsRepository,
    private readonly txRunner: TransactionRunner,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.seedMissing();
    } catch (error) {
      // В юнит-тестах бутстрапа или до миграции не роняем старт процесса.
      this.logger.warn(
        `ReportsCatalogSeeder пропущен при старте: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Идемпотентно добавляет недостающие системные шаблоны и общие отчёты. */
  async seedMissing(): Promise<number> {
    let createdCount = 0;
    for (const def of SYSTEM_REPORT_TEMPLATES) {
      const existing = await this.repo.findReportBySystemCode(def.code);
      if (existing) continue;
      await this.txRunner.run(async (tx) => {
        const check = await this.repo.findReportBySystemCode(def.code, tx);
        if (check) return;
        const report = await this.repo.createReport(
          {
            section: def.section,
            scopeKind: def.scopeKind,
            title: def.title,
            description: def.description,
            icon: def.icon,
            isSystem: true,
            systemCode: def.code,
          },
          tx,
        );
        const doc = def.document();
        await this.repo.upsertDashboard(tx, {
          reportId: report.id,
          schemaVersion: doc.schemaVersion,
          revision: 1,
          document: doc as unknown as Prisma.InputJsonValue,
          updatedBy: null,
        });
        if (def.section === 'shared' && def.visibleToAll) {
          await this.repo.replaceShares(tx, report.id, [
            { subjectKind: 'all', subjectId: null, level: 'view' },
          ]);
        }
        createdCount += 1;
      });
    }
    return createdCount;
  }
}
