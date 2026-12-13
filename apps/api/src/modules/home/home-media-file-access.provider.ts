import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
import type {
  FileAccessContributor,
  FileAccessDecision,
} from '../../core/ports/file-access.port.js';

/**
 * Контрибьютор прав доступа к медиа-файлам Главной (`owner_scope = 'home'`, #1466, C10).
 * Живёт в ядровом `HomeModule`, поэтому картинки и галереи на Главной продолжают
 * работать даже при выключенном фичефлаге `reports` (I10).
 */
@Injectable()
export class HomeMediaFileAccessContributor implements FileAccessContributor {
  static readonly fileAccessContext = 'home_media';
  readonly fileAccessContext = HomeMediaFileAccessContributor.fileAccessContext;

  constructor(private readonly prisma: PrismaService) {}

  /** Главная видна всем авторизованным сотрудникам; чужие файлы вне `home` пропускает (`null`). */
  async check(fileId: string): Promise<FileAccessDecision | null> {
    const binding = await this.prisma.reportFile.findFirst({
      where: { ownerScope: 'home', ownerId: 'default', fileId },
      select: { fileId: true },
    });
    if (!binding) return null;
    return { canView: true, canEdit: false, immutable: true };
  }
}
