import { Inject, Injectable } from '@nestjs/common';

import type {
  FileAccessContributor,
  FileAccessDecision,
} from '../../core/ports/file-access.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { hasRequiredExportPermissions } from './list-export-columns.js';
import { ListExportsRepository } from './list-exports.repository.js';

/**
 * Контрибьютор прав доступа к файлам CSV-выгрузок `list_exports` (#2018):
 * защищает `GET /files/:id/view` от скачивания привилегированной выгрузки
 * (заказанной в режиме администратора или серверного надзора) после выхода
 * из режима администратора, отключения VPN или отзыва роли `admin`.
 */
@Injectable()
export class ListExportFileAccessContributor implements FileAccessContributor {
  static readonly fileAccessContext = 'list_export';
  readonly fileAccessContext = ListExportFileAccessContributor.fileAccessContext;

  constructor(
    private readonly repo: ListExportsRepository,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
  ) {}

  async check(fileId: string, userId: string): Promise<FileAccessDecision | null> {
    const row = await this.repo.findByFileId(fileId);
    if (!row) return null;
    if (row.requestedBy !== userId) {
      return { canView: false, canEdit: false, deny: true, textDenied: true };
    }
    const permissions = await this.roles.effectivePermissions(userId, undefined, { fresh: true });
    if (!hasRequiredExportPermissions(row.actorJson, permissions)) {
      return { canView: false, canEdit: false, deny: true, textDenied: true };
    }
    return { canView: true, canEdit: false, immutable: true };
  }
}
