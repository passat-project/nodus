import { Module } from '@nestjs/common';

import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { KbAccessCoreModule } from './kb-access-core.module.js';
import { KbDashboardProvider } from './dashboard/kb-dashboard.provider.js';
import { KbFilePurgedHandler } from './events/kb-file-purged.handler.js';
import { KbProjectPrivacyHandler } from './events/kb-project-privacy.handler.js';
import { KbAudienceService } from './kb-audience.service.js';
import { KbFilesController } from './kb-files.controller.js';
import { KbFilesService } from './kb-files.service.js';
import { KbGuideSyncRepository } from './kb-guide-sync.repository.js';
import { KbGuideSyncService } from './kb-guide-sync.service.js';
import { KbPagesController } from './kb-pages.controller.js';
import { KbPagesMapper } from './kb-pages.mapper.js';
import { KbPagesRepository } from './kb-pages.repository.js';
import { KbPagesTreeService } from './kb-pages-tree.service.js';
import { KbPagesService } from './kb-pages.service.js';
import { KbProjectLinksService } from './kb-project-links.service.js';
import { KbSearchSourceProvider } from './kb-search-source.provider.js';
import { KbStorageUsageContributor } from './storage-usage.provider.js';
import { KbSpacesController } from './kb-spaces.controller.js';
import { KbSpacesMapper } from './kb-spaces.mapper.js';
import { KbSpacesRepository } from './kb-spaces.repository.js';
import { KbSpacesService } from './kb-spaces.service.js';

/**
 * Модуль «База знаний» (`kb`, #1208, ADR-0059):
 * корпоративные и проектные базы знаний, дерево папок и статей в GFM Markdown,
 * история версий, вложения через `FILE_STORAGE` и источник поисковой проекции `kb_page`.
 *
 * Экспорт прав видимости для `search` идёт через отдельный `KbPortsModule`,
 * контрибьютор прав файлов — через `@Global KbFileAccessModule`.
 */
@Module({
  imports: [KbAccessCoreModule, ProjectsPortsModule],
  controllers: [KbSpacesController, KbPagesController, KbFilesController],
  providers: [
    { provide: USER_PROFILE_READER, useClass: UserProfileProvider },
    KbSpacesRepository,
    KbSpacesMapper,
    KbAudienceService,
    KbSpacesService,
    KbProjectLinksService,
    KbPagesRepository,
    KbPagesMapper,
    KbPagesService,
    KbPagesTreeService,
    KbFilesService,
    // Автосинхронизация системного «Руководства по Nodus» из docs/guide/ при старте API (#1209).
    KbGuideSyncRepository,
    KbGuideSyncService,
    // Источник поисковой проекции «статья БЗ» (находится SearchSourceRegistry через DiscoveryService).
    KbSearchSourceProvider,
    KbDashboardProvider,
    // Контрибьютор принадлежности файлов БЗ для «Хранилища» (#1238), уборка сирот и очистка OCR при `open → secret` (#1709).
    KbStorageUsageContributor,
    KbFilePurgedHandler,
    KbProjectPrivacyHandler,
  ],
})
export class KbModule {}
