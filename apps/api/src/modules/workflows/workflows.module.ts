import { Module, forwardRef } from '@nestjs/common';

import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { CatalogBootstrap } from './catalog/catalog.bootstrap.js';
import { CatalogRepository } from './catalog/catalog.repository.js';
import { TasksPortsModule } from '../tasks/tasks-ports.module.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { CorrespondencePortsModule } from '../correspondence/correspondence-ports.module.js';
import { RegistriesPortsModule } from '../registries/registries-ports.module.js';
import { WorkflowPublishedHandler } from './events/workflow-published.handler.js';
import { StageFlagsCacheInvalidatorHandler } from './events/stage-flags-cache-invalidator.handler.js';
import { ProcessTypeCreationCleanupHandler } from './events/process-type-creation-cleanup.handler.js';
import { ProjectTypeCopiedScopeHandler } from './events/project-type-copied-scope.handler.js';
import { ProjectTypeCreatedScopeHandler } from './events/project-type-created-scope.handler.js';
import {
  LetterReceivedRuleHandler,
  LetterStageChangedRuleHandler,
  LetterUpdatedRuleHandler,
  NodeCreatedRuleHandler,
  NodeUpdatedRuleHandler,
  ProjectCreatedRuleHandler,
  ProjectStageChangedRuleHandler,
  ProjectUpdatedRuleHandler,
  RegistryRowCreatedRuleHandler,
  RegistryRowDeletedRuleHandler,
  RegistryRowUpdatedRuleHandler,
  RuleEventWriter,
  TaskCreatedRuleHandler,
  TaskDeletedRuleHandler,
  TaskStageChangedRuleHandler,
  TaskUpdatedRuleHandler,
} from './rules/workflow-rule-events.handler.js';
import { WorkflowRulesController } from './rules/workflow-rules.controller.js';
import { WorkflowRulesQueue } from './rules/workflow-rules.queue.js';
import { WorkflowRulesRepository } from './rules/workflow-rules.repository.js';
import { WorkflowRulesService } from './rules/workflow-rules.service.js';
import { WorkflowRulesWorker } from './rules/workflow-rules.worker.js';
import { TaskTemplatesController } from './templates/task-templates.controller.js';
import { TaskTemplatesService } from './templates/task-templates.service.js';
import { ProcessTypesController } from './types/process-types.controller.js';
import { ProcessTypesService } from './types/process-types.service.js';
import { PressMaintenanceJob } from './press/press-maintenance.job.js';
import { WorkflowPublishedPressHandler } from './press/workflow-published-press.handler.js';
import { UserDeactivatedPressHandler } from './press/user-deactivated-press.handler.js';
import { WorkflowEditorController } from './workflow/editor/workflow-editor.controller.js';
import { WorkflowEditorService } from './workflow/editor/publish.service.js';
import { WorkflowPublishRepository } from './workflow/editor/publish.repository.js';
import { WorkflowStageNamesController } from './workflow/editor/stage-names.controller.js';
import { WorkflowStageNamesService } from './workflow/editor/stage-names.service.js';
import { WorkflowSyncJob } from './workflow/editor/workflow-sync.job.js';
import { WorkflowsDashboardProvider } from './dashboard/workflows-dashboard.provider.js';
import { WorkflowsPortsModule } from './workflows-ports.module.js';
import { CustomFieldsPortsModule } from '../custom-fields/custom-fields-ports.module.js';
import { DictionariesPortsModule } from '../dictionaries/dictionaries-ports.module.js';
import { ViewsPortsModule } from '../views/views-ports.module.js';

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
  imports: [
    WorkflowsPortsModule,
    CustomFieldsPortsModule,
    TasksPortsModule,
    ProjectsPortsModule,
    // Правила процесса (#448): журнал показывает имена писем — порт
    // корреспонденции (тот же приём, что у чата и задач).
    CorrespondencePortsModule,
    DictionariesPortsModule,
    forwardRef(() => ViewsPortsModule),
    forwardRef(() => RegistriesPortsModule),
  ],
  controllers: [
    ProcessTypesController,
    // Шаблоны задач у типа (#436): раздел «Шаблоны» настройки типа.
    TaskTemplatesController,
    WorkflowEditorController,
    WorkflowStageNamesController,
    // Журнал и включение правил процесса (#448).
    WorkflowRulesController,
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
    // Правила процесса (#448): журнал, очередь, воркер и обработчики событий
    // записей. Задание ставится из outbox (at-least-once), запуск идемпотентен
    // по ключу `rule × запись × событие`.
    WorkflowRulesRepository,
    WorkflowRulesService,
    WorkflowRulesQueue,
    WorkflowRulesWorker,
    RuleEventWriter,
    TaskCreatedRuleHandler,
    TaskDeletedRuleHandler,
    TaskStageChangedRuleHandler,
    TaskUpdatedRuleHandler,
    LetterReceivedRuleHandler,
    LetterStageChangedRuleHandler,
    LetterUpdatedRuleHandler,
    // События проектов (#856): создание, смена стадии маршрута и правка полей.
    ProjectCreatedRuleHandler,
    ProjectStageChangedRuleHandler,
    ProjectUpdatedRuleHandler,
    // События дерева проекта (#448/#38): хозяин правила — папка вида.
    NodeCreatedRuleHandler,
    NodeUpdatedRuleHandler,
    // События реестров (#636): добавление, изменение и удаление строки реестра.
    RegistryRowCreatedRuleHandler,
    RegistryRowUpdatedRuleHandler,
    RegistryRowDeletedRuleHandler,
    // Фоновый перенос сущностей публикации ставится из outbox (at-least-once).
    WorkflowPublishedHandler,
    // Сброс короткого кэша флагов стадий при изменении каталога процессов (#1431).
    StageFlagsCacheInvalidatorHandler,
    // Страховка уборки формы создания при удалении атрибута (#646).
    ProcessTypeCreationCleanupHandler,
    // Копия типа проекта наследует исключения «где создаётся» (#857, #665).
    ProjectTypeCopiedScopeHandler,
    // Свежий тип проекта стартует без подключённых типов задач (#857).
    ProjectTypeCreatedScopeHandler,
    // Сбор отметок (#434, #463): старт раундов после публикации маршрута и
    // снятие деактивированных из открытых раундов — массовые проходы в BullMQ.
    PressMaintenanceJob,
    WorkflowPublishedPressHandler,
    UserDeactivatedPressHandler,
    WorkflowsDashboardProvider,
  ],
})
export class WorkflowsModule {}
