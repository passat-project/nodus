import { Injectable } from '@nestjs/common';
import { dashboardDocumentSchema } from '@nodus/contracts';

import { extractDashboardMediaFileIds } from '../../core/dashboard/dashboard-media.helper.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type {
  FileAccessContributor,
  FileAccessDecision,
} from '../../core/ports/file-access.port.js';

/**
 * Контрибьютор прав доступа к медиа-файлам Главной (`owner_scope = 'home'`, #1466, C10).
 * Живёт в ядровом `HomeModule`, поэтому картинки и галереи на Главной продолжают
 * работать даже при выключенном фичефлаге `reports` (I10).
 *
 * Доступ открывается только если файл реально присутствует в актуальном
 * опубликованном документе Главной (`dashboards('home', 'default').document`)
 * либо принадлежит загрузившему его редактору до сохранения страницы.
 */
@Injectable()
export class HomeMediaFileAccessContributor implements FileAccessContributor {
  static readonly fileAccessContext = 'home_media';
  readonly fileAccessContext = HomeMediaFileAccessContributor.fileAccessContext;

  constructor(private readonly prisma: PrismaService) {}

  /** Проверяет доступ к медиа-файлу Главной с учётом актуального документа и автора загрузки. */
  async check(fileId: string, userId: string): Promise<FileAccessDecision | null> {
    const binding = await this.prisma.reportFile.findFirst({
      where: { ownerScope: 'home', ownerId: 'default', fileId },
      select: { fileId: true, uploadedById: true },
    });
    if (!binding) return null;
    // Автор загрузки видит свежезагруженную картинку до сохранения черновика Главной.
    if (binding.uploadedById === userId) {
      return { canView: true, canEdit: false, immutable: true };
    }
    const dashboard = await this.prisma.dashboard.findUnique({
      where: { scope_scopeId: { scope: 'home', scopeId: 'default' } },
      select: { document: true },
    });
    const parsed = dashboard?.document
      ? dashboardDocumentSchema.safeParse(dashboard.document)
      : null;
    if (!parsed?.success) return null;
    const referenced = extractDashboardMediaFileIds(parsed.data);
    if (!referenced.has(fileId)) return null;
    return { canView: true, canEdit: false, immutable: true };
  }
}
