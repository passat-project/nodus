import { Module, forwardRef } from '@nestjs/common';

import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { CustomFieldsPortsModule } from '../custom-fields/custom-fields-ports.module.js';
import { CorrespondencePortsModule } from '../correspondence/correspondence-ports.module.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { RegistriesPortsModule } from '../registries/registries-ports.module.js';
import { TasksPortsModule } from '../tasks/tasks-ports.module.js';
import { WorkflowsPortsModule } from '../workflows/workflows-ports.module.js';
import { ListExportsRepository } from './list-exports.repository.js';
import { ListExportService } from './list-export.service.js';
import { ViewsStorageUsageContributor } from './storage-usage.provider.js';
import {
  FOLDER_LIST_EXPORT_SOURCE,
  LETTER_LIST_EXPORT_SOURCE,
  LIST_EXPORT_SOURCE,
  REGISTRY_LIST_EXPORT_SOURCE,
  TASK_LIST_EXPORT_SOURCE,
} from './list-export-source.port.js';
import { ViewsController } from './views.controller.js';
import { ViewsExportQueue } from './views-export.queue.js';
import { ViewsExportWorker } from './views-export.worker.js';
import { ViewsPortsModule } from './views-ports.module.js';

/**
 * Модуль views (#435, #637): сохранённые настройки списков (виды трёх уровней) и
 * выгрузка CSV. Строки сущностей модуль не читает — только через источники
 * LIST_EXPORT_SOURCE (реализации — порты модулей-владельцев, I3). Таблицы
 * saved_views/list_exports — собственные; фичефлага нет (платформенная
 * механика списков, ядро).
 */
@Module({
  imports: [
    ViewsPortsModule,
    TasksPortsModule,
    CorrespondencePortsModule,
    ProjectsPortsModule,
    WorkflowsPortsModule,
    CustomFieldsPortsModule,
    forwardRef(() => RegistriesPortsModule),
  ],
  controllers: [ViewsController],
  providers: [
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useExisting: UserProfileProvider },
    RoleMembershipProvider,
    { provide: ROLE_MEMBERSHIP_READER, useExisting: RoleMembershipProvider },
    ListExportsRepository,
    ViewsExportQueue,
    ViewsExportWorker,
    ListExportService,
    // Контрибьютор принадлежности CSV-выгрузок для «Хранилища» (#1238).
    ViewsStorageUsageContributor,
    // Источники строк выгрузки по сущностям (Nest не мержит один токен из
    // нескольких модулей — собираем массив фабрикой).
    {
      provide: LIST_EXPORT_SOURCE,
      useFactory: (task: unknown, letter: unknown, folder: unknown, registry: unknown) => [
        task,
        letter,
        folder,
        registry,
      ],
      inject: [
        TASK_LIST_EXPORT_SOURCE,
        LETTER_LIST_EXPORT_SOURCE,
        FOLDER_LIST_EXPORT_SOURCE,
        REGISTRY_LIST_EXPORT_SOURCE,
      ],
    },
  ],
  exports: [ViewsPortsModule],
})
export class ViewsModule {}
