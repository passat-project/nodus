import { Module, forwardRef } from '@nestjs/common';

import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { RegistriesPortsModule } from '../registries/registries-ports.module.js';
import { WorkflowsPortsModule } from '../workflows/workflows-ports.module.js';
import { SAVED_VIEW_CATALOG_SEEDER } from './ports/saved-view-catalog-seeder.port.js';
import { SavedViewCatalogSeederProvider } from './ports/saved-view-catalog-seeder.provider.js';
import { SAVED_VIEW_READER } from './ports/saved-view-reader.port.js';
import { SavedViewReaderProvider } from './ports/saved-view-reader.provider.js';
import { SavedViewsRepository } from './saved-views.repository.js';
import { SavedViewsService } from './saved-views.service.js';

/**
 * Порты модуля `views` для чужих модулей (ADR-0012, #637):
 * экспортирует `SAVED_VIEW_READER` для серверной проверки видимости
 * закреплённых вкладок-списков в карточках задач, писем и проектов.
 */
@Module({
  imports: [
    forwardRef(() => ProjectsPortsModule),
    forwardRef(() => WorkflowsPortsModule),
    forwardRef(() => RegistriesPortsModule),
  ],
  providers: [
    SavedViewsRepository,
    SavedViewsService,
    SavedViewReaderProvider,
    { provide: SAVED_VIEW_READER, useExisting: SavedViewReaderProvider },
    SavedViewCatalogSeederProvider,
    { provide: SAVED_VIEW_CATALOG_SEEDER, useExisting: SavedViewCatalogSeederProvider },
  ],
  exports: [SAVED_VIEW_READER, SAVED_VIEW_CATALOG_SEEDER, SavedViewsRepository, SavedViewsService],
})
export class ViewsPortsModule {}
