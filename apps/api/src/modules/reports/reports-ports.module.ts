import { Injectable, Module, forwardRef } from '@nestjs/common';
import type { AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import { ORG_STRUCTURE_READER } from '../../core/ports/org-structure.port.js';
import { OrgStructureProvider } from '../../core/ports/org-structure.provider.js';
import { REPORT_READER, type ReportReader } from '../../core/ports/report-reader.port.js';
import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { ReportsAccessService } from './reports-access.service.js';
import { ReportsRepository } from './reports.repository.js';

/**
 * Реализация межмодульного порта `REPORT_READER` (#1466, I3/I6):
 * проверяет существование проектных отчётов/шаблонов и фильтрует их видимость для вкладок
 * `kind = 'report'` в модуле проектов с учётом фичефлага `reports`.
 */
@Injectable()
export class ReportReaderProvider implements ReportReader {
  constructor(
    private readonly repo: ReportsRepository,
    private readonly access: ReportsAccessService,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async existsProjectReport(reportId: string, tx?: TransactionClient): Promise<boolean> {
    if (!(await this.featureFlags.isEnabled('reports'))) {
      return false;
    }
    const report = await this.repo.findReportById(reportId, tx);
    // В тип проекта допускается закреплять только шаблоны проектной рамки (без оракула личных/чужих отчётов).
    return report !== null && report.section === 'templates' && report.scopeKind === 'project';
  }

  async filterVisibleReportIds(
    reportIds: readonly string[],
    actor: AuthUser,
  ): Promise<Set<string>> {
    if (reportIds.length === 0) return new Set();
    if (!(await this.featureFlags.isEnabled('reports'))) {
      return new Set();
    }
    const subjects = await this.access.resolveSubjects(actor);
    const reports = await this.repo.listReports({ id: { in: [...reportIds] } });
    const projCache = await this.access.preloadProjectAccess(reports, subjects);
    const visible = new Set<string>();
    for (const report of reports) {
      const eff = await this.access.resolveAccess(report, subjects, projCache);
      if (eff.canView) visible.add(report.id);
    }
    return visible;
  }
}

/**
 * Тонкий модуль портов и ядра прав «Отчётов» без HTTP-контроллеров (#1466).
 * Используется в `ReportsModule`, `ReportsFileAccessModule` и `ProjectsModule`.
 */
@Module({
  imports: [forwardRef(() => ProjectsPortsModule)],
  providers: [
    { provide: ROLE_MEMBERSHIP_READER, useClass: RoleMembershipProvider },
    { provide: ORG_STRUCTURE_READER, useClass: OrgStructureProvider },
    { provide: USER_PROFILE_READER, useClass: UserProfileProvider },
    ReportsRepository,
    ReportsAccessService,
    ReportReaderProvider,
    { provide: REPORT_READER, useExisting: ReportReaderProvider },
  ],
  exports: [
    ROLE_MEMBERSHIP_READER,
    ORG_STRUCTURE_READER,
    USER_PROFILE_READER,
    ReportsRepository,
    ReportsAccessService,
    REPORT_READER,
  ],
})
export class ReportsPortsModule {}
