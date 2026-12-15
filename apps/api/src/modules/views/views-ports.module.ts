import { Module, forwardRef } from '@nestjs/common';

import { FILTER_ACTOR_RESOLVER } from '../../core/ports/filter-actor-resolver.port.js';
import { FilterActorResolverProvider } from '../../core/ports/filter-actor-resolver.provider.js';
import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { RegistriesPortsModule } from '../registries/registries-ports.module.js';
import { WorkflowsPortsModule } from '../workflows/workflows-ports.module.js';
import { FilterDefaultsRepository } from './filter-defaults.repository.js';
import { FilterDefaultsService } from './filter-defaults.service.js';
import { SAVED_VIEW_CATALOG_SEEDER } from './ports/saved-view-catalog-seeder.port.js';
import { SavedViewCatalogSeederProvider } from './ports/saved-view-catalog-seeder.provider.js';
import { SAVED_VIEW_READER } from './ports/saved-view-reader.port.js';
import { SavedViewReaderProvider } from './ports/saved-view-reader.provider.js';
import { SavedViewsRepository } from './saved-views.repository.js';
import { SavedViewsService } from './saved-views.service.js';

/**
 * Порты модуля `views` для чужих модулей (ADR-0012, #637, #1319):
 * экспортирует `SAVED_VIEW_READER`, `FILTER_ACTOR_RESOLVER`, `ROLE_MEMBERSHIP_READER`
 * (чтобы `ViewsModule` / `ListExportService` сохранили проверку прав SEC-15),
 * а также сервисы сохранённых фильтров и дефолтов.
 */
@Module({
  imports: [
    forwardRef(() => ProjectsPortsModule),
    forwardRef(() => WorkflowsPortsModule),
    forwardRef(() => RegistriesPortsModule),
  ],
  providers: [
    RoleMembershipProvider,
    { provide: ROLE_MEMBERSHIP_READER, useExisting: RoleMembershipProvider },
    FilterActorResolverProvider,
    { provide: FILTER_ACTOR_RESOLVER, useExisting: FilterActorResolverProvider },
    FilterDefaultsRepository,
    SavedViewsRepository,
    SavedViewsService,
    FilterDefaultsService,
    SavedViewReaderProvider,
    { provide: SAVED_VIEW_READER, useExisting: SavedViewReaderProvider },
    SavedViewCatalogSeederProvider,
    { provide: SAVED_VIEW_CATALOG_SEEDER, useExisting: SavedViewCatalogSeederProvider },
  ],
  exports: [
    SAVED_VIEW_READER,
    SAVED_VIEW_CATALOG_SEEDER,
    FILTER_ACTOR_RESOLVER,
    ROLE_MEMBERSHIP_READER,
    FilterDefaultsRepository,
    FilterDefaultsService,
    SavedViewsRepository,
    SavedViewsService,
  ],
})
export class ViewsPortsModule {}
