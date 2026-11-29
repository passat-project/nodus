import { Module } from '@nestjs/common';

import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { CatalogBootstrap } from './catalog/catalog.bootstrap.js';
import { CatalogRepository } from './catalog/catalog.repository.js';
import { TasksPortsModule } from '../tasks/tasks-ports.module.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { WorkflowPublishedHandler } from './events/workflow-published.handler.js';
import { ProcessTypeCreationCleanupHandler } from './events/process-type-creation-cleanup.handler.js';
import { ProjectTypeCopiedScopeHandler } from './events/project-type-copied-scope.handler.js';
import { ProjectTypeCreatedScopeHandler } from './events/project-type-created-scope.handler.js';
import { TaskTemplatesController } from './templates/task-templates.controller.js';
import { TaskTemplatesService } from './templates/task-templates.service.js';
import { ProcessTypesController } from './types/process-types.controller.js';
import { ProcessTypesService } from './types/process-types.service.js';
import { WorkflowEditorController } from './workflow/editor/workflow-editor.controller.js';
import { WorkflowEditorService } from './workflow/editor/publish.service.js';
import { WorkflowPublishRepository } from './workflow/editor/publish.repository.js';
import { WorkflowStageNamesController } from './workflow/editor/stage-names.controller.js';
import { WorkflowStageNamesService } from './workflow/editor/stage-names.service.js';
import { WorkflowSyncJob } from './workflow/editor/workflow-sync.job.js';
import { WorkflowsPortsModule } from './workflows-ports.module.js';
import { CustomFieldsPortsModule } from '../custom-fields/custom-fields-ports.module.js';

/**
 * Модуль «Процессы» (ADR-0024) — ядро платформы (I10, фичефлага нет): типы
 * процессов (задача | письмо), маршруты (стадии, переходы, правила),
 * редактор и публикация версиями (ADR-0021), холст (ADR-0022), системный
 * каталог «засев один раз», фоновый перенос сущностей публикации. Движок
 * работает с сущностями модулей-владельцев через адаптеры (порт
 * `WorkflowEntityAdapter`, регистрация по `workflowCategory`); чужих таблиц
 * не пишет. Порты для владельцев — `WorkflowsPortsModule` (ADR-0012).
 */
@Module({
  // Реестр атрибутов (#431): публикация проверяет ключи `cf.<id>` окна и
  // гейтов по определениям области маршрута.
  imports: [WorkflowsPortsModule, CustomFieldsPortsModule, TasksPortsModule, ProjectsPortsModule],
  controllers: [
    ProcessTypesController,
    // Шаблоны задач у типа (#436): раздел «Шаблоны» настройки типа.
    TaskTemplatesController,
    WorkflowEditorController,
    WorkflowStageNamesController,
  ],
  providers: [
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useClass: UserProfileProvider },
    // Репозитории — единственная точка доступа к таблицам модуля (patterns.md).
    CatalogRepository,
    WorkflowPublishRepository,
    CatalogBootstrap,
    ProcessTypesService,
    TaskTemplatesService,
    WorkflowEditorService,
    WorkflowStageNamesService,
    WorkflowSyncJob,
    // Фоновый перенос сущностей публикации ставится из outbox (at-least-once).
    WorkflowPublishedHandler,
    // Страховка уборки формы создания при удалении атрибута (#646).
    ProcessTypeCreationCleanupHandler,
    // Копия типа проекта наследует исключения «где создаётся» (#857, #665).
    ProjectTypeCopiedScopeHandler,
    // Свежий тип проекта стартует без подключённых типов задач (#857).
    ProjectTypeCreatedScopeHandler,
  ],
})
export class WorkflowsModule {}
