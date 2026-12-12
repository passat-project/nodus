import { Inject, Injectable } from '@nestjs/common';

import { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import type {
  FileAccessContributor,
  FileAccessDecision,
} from '../../core/ports/file-access.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { ReportsAccessService } from './reports-access.service.js';
import { ReportsRepository } from './reports.repository.js';

/**
 * Контрибьютор прав доступа к медиа-файлам отчётов (`owner_scope = 'report'`, #1466, C10):
 * - не привязанный к отчётам файл пропускает (`null`), чтобы не мешать Главной и другим модулям;
 * - при выключенном фичефлаге `reports` отдаёт жёсткий `deny: true` (I10);
 * - проверяет `canView` хотя бы одного привязанного отчёта, иначе `deny: true` поверх `owner_id`.
 */
@Injectable()
export class ReportsFileAccessContributor implements FileAccessContributor {
  static readonly fileAccessContext = 'report_media';
  readonly fileAccessContext = ReportsFileAccessContributor.fileAccessContext;

  constructor(
    private readonly repo: ReportsRepository,
    private readonly access: ReportsAccessService,
    private readonly featureFlags: FeatureFlagService,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
  ) {}

  async check(fileId: string, userId: string): Promise<FileAccessDecision | null> {
    const bindings = await this.repo.findReportFileBindings(fileId);
    if (bindings.length === 0) return null;

    if (!(await this.featureFlags.isEnabled('reports'))) {
      return { canView: false, canEdit: false, deny: true };
    }

    const permissions = await this.roles.effectivePermissions(userId, undefined, { fresh: true });
    const subjects = await this.access.resolveSubjects({ id: userId, permissions });

    const ownerIds = bindings.map((b) => b.ownerId);
    const reports = await this.repo.findReportsByIds(ownerIds);
    const projCache = await this.access.preloadProjectAccess(reports, subjects);
    for (const report of reports) {
      const eff = await this.access.resolveAccess(report, subjects, projCache);
      if (eff.canView) {
        return { canView: true, canEdit: false, immutable: true };
      }
    }
    return { canView: false, canEdit: false, deny: true };
  }
}
