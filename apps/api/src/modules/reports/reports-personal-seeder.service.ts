import { Injectable, Logger } from '@nestjs/common';
import {
  PERSONAL_LABOR_TEMPLATE_CODE,
  dashboardDocumentSchema,
  defaultPersonalLaborReportDocument,
  normalizeDashboardDocument,
  type DashboardDocumentV2,
} from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import {
  cloneReportFileBindings,
  extractDashboardMediaFileIds,
} from '../../core/dashboard/dashboard-media.helper.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { MAX_PERSONAL_REPORTS_PER_USER, ReportsRepository } from './reports.repository.js';

const SEEDED_CACHE_MAX = 2_000;
const DEFAULT_PERSONAL_TITLE = 'Мои трудозатраты';
const DEFAULT_PERSONAL_DESCRIPTION =
  'Личные списания времени за сегодня и период, разбивка по проектам и задачам';

/**
 * Ленивый идемпотентный автопосев стартового личного отчёта «Мои трудозатраты»
 * («засев один раз» на сотрудника, ADR-0021, #1843):
 * - при первом открытии «Моих отчётов» атомарно фиксирует метку в `report_personal_seeds`
 *   (`INSERT ... ON CONFLICT DO NOTHING RETURNING`) и создаёт личный отчёт с рамкой `personal`;
 * - защищён от гонки двух параллельных вкладок и не воскрешает отчёт, если сотрудник его удалил;
 * - кэширует уже посеянные пары `(userId, templateCode)` в ограниченном `Set` (0 лишних SQL).
 */
@Injectable()
export class ReportsPersonalSeederService {
  private readonly logger = new Logger(ReportsPersonalSeederService.name);
  private readonly seededKeys = new Set<string>();

  constructor(
    private readonly repo: ReportsRepository,
    private readonly txRunner: TransactionRunner,
  ) {}

  /** Гарантирует однократное создание стартового личного отчёта для пользователя `userId`. */
  async ensurePersonalDefaultReports(userId: string): Promise<boolean> {
    const code = PERSONAL_LABOR_TEMPLATE_CODE;
    const cacheKey = `${userId}:${code}`;
    if (this.seededKeys.has(cacheKey)) return false;
    if (
      typeof this.repo.hasPersonalSeed !== 'function' ||
      typeof this.repo.claimPersonalSeed !== 'function'
    ) {
      return false;
    }

    try {
      if (await this.repo.hasPersonalSeed(userId, code)) {
        this.rememberSeeded(cacheKey);
        return false;
      }

      const outcome = await this.txRunner.run<'created' | 'already_seeded' | 'quota_exceeded'>(
        async (tx) => {
          // Проверяем квоту личных отчётов (200) ДО фиксации метки посева (#1843).
          if (typeof this.repo.countPersonalByOwnerLocked === 'function') {
            const owned = await this.repo.countPersonalByOwnerLocked(tx, userId);
            if (owned >= MAX_PERSONAL_REPORTS_PER_USER) return 'quota_exceeded';
          }
          const claimed = await this.repo.claimPersonalSeed(tx, userId, code);
          if (!claimed) return 'already_seeded';

          const tplRef = await this.repo.findReportBySystemCode(code, tx);
          // Берём лок шаблона ДО чтения его документа и клонирования `report_files` (порядок локов reports → dashboards).
          if (tplRef && typeof this.repo.lockReport === 'function') {
            await this.repo.lockReport(tx, tplRef.id);
          }
          const tplRecord = tplRef ? await this.repo.findReportById(tplRef.id, tx) : null;
          const tplDash = tplRecord
            ? await this.repo.findDashboard('report', tplRecord.id, tx)
            : null;
          const parsed = tplDash ? dashboardDocumentSchema.safeParse(tplDash.document) : null;
          const doc: DashboardDocumentV2 =
            parsed && parsed.success
              ? normalizeDashboardDocument(parsed.data)
              : defaultPersonalLaborReportDocument();

          const report = await this.repo.createReport(
            {
              section: 'personal',
              scopeKind: 'personal',
              projectId: null,
              portfolioId: null,
              folderId: null,
              ownerId: userId,
              title: tplRecord?.title || DEFAULT_PERSONAL_TITLE,
              description: tplRecord?.description || DEFAULT_PERSONAL_DESCRIPTION,
              icon: tplRecord?.icon || 'clock',
              isSystem: false,
            },
            tx,
          );
          await this.repo.upsertDashboard(tx, {
            reportId: report.id,
            schemaVersion: doc.schemaVersion,
            revision: 1,
            document: doc as unknown as Prisma.InputJsonValue,
            updatedBy: userId,
          });
          // Сохраняем ref-counting `report_files`, если администратор добавил изображения в системный шаблон.
          if (tplRecord) {
            await cloneReportFileBindings(
              tx,
              'report',
              tplRecord.id,
              report.id,
              userId,
              extractDashboardMediaFileIds(doc),
            );
          }
          return 'created';
        },
      );

      if (outcome !== 'quota_exceeded') this.rememberSeeded(cacheKey);
      return outcome === 'created';
    } catch (error) {
      // Никогда не роняем открытие «Моих отчётов», если таблица ещё не мигрирована или БД занята.
      this.logger.warn(
        `Автопосев личного отчёта для ${userId} пропущен: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  /** Сброс in-memory кэша (для unit-тестов). */
  clearCache(): void {
    this.seededKeys.clear();
  }

  private rememberSeeded(key: string): void {
    if (this.seededKeys.size >= SEEDED_CACHE_MAX) {
      const oldest = this.seededKeys.values().next().value;
      if (oldest !== undefined) this.seededKeys.delete(oldest);
    }
    this.seededKeys.add(key);
  }
}
