import { Module, forwardRef } from '@nestjs/common';

import { CorrespondencePortsModule } from '../correspondence/correspondence-ports.module.js';
import { CustomFieldsPortsModule } from '../custom-fields/custom-fields-ports.module.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { TasksPortsModule } from '../tasks/tasks-ports.module.js';
import { ViewsPortsModule } from '../views/views-ports.module.js';
import { RegistryFieldDeletedHandler } from './events/registry-field-deleted.handler.js';
import { RegistryFormulaRecalcHandler } from './events/registry-formula-recalc.handler.js';
import { RegistryFormulaRecalcQueue } from './events/registry-formula-recalc.queue.js';
import { RegistryFormulaRecalcWorker } from './events/registry-formula-recalc.worker.js';
import { RegistryNumberHostProvider } from './providers/registry-number-host.provider.js';
import { RegistriesDashboardProvider } from './dashboard/registries-dashboard.provider.js';
import { RegistriesController } from './registries.controller.js';
import { RegistriesPortsModule } from './registries-ports.module.js';
import { RegistriesService } from './registries.service.js';
import { RegistryRowsController } from './registry-rows.controller.js';
import { RegistryRowsQueryService } from './registry-rows-query.service.js';
import { RegistryRowsService } from './registry-rows.service.js';

/**
 * Модуль «Реестры» (#636, ADR-0037 п.9, ADR-0042 п.8–10):
 * универсальные операционные таблицы со своими строками, правами per-registry
 * (`view`/`create`/`edit`/`delete`), счётчиками, ВПР и шагами автоматизации.
 */
@Module({
  imports: [
    RegistriesPortsModule,
    forwardRef(() => CorrespondencePortsModule),
    forwardRef(() => CustomFieldsPortsModule),
    forwardRef(() => ProjectsPortsModule),
    forwardRef(() => TasksPortsModule),
    forwardRef(() => ViewsPortsModule),
  ],
  controllers: [RegistriesController, RegistryRowsController],
  providers: [
    RegistriesService,
    RegistryRowsQueryService,
    RegistryRowsService,
    RegistryNumberHostProvider,
    RegistryFieldDeletedHandler,
    RegistryFormulaRecalcQueue,
    RegistryFormulaRecalcHandler,
    RegistryFormulaRecalcWorker,
    RegistriesDashboardProvider,
  ],
  exports: [RegistriesPortsModule],
})
export class RegistriesModule {}
