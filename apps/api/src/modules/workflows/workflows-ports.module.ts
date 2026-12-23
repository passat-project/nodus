import { Module, forwardRef } from '@nestjs/common';

import { TasksPortsModule } from '../tasks/tasks-ports.module.js';
import { DiscoveryModule } from '@nestjs/core';

import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { ORG_STRUCTURE_READER } from '../../core/ports/org-structure.port.js';
import { OrgStructureProvider } from '../../core/ports/org-structure.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { CorrespondencePortsModule } from '../correspondence/correspondence-ports.module.js';
import { CustomFieldsPortsModule } from '../custom-fields/custom-fields-ports.module.js';
import { DictionariesPortsModule } from '../dictionaries/dictionaries-ports.module.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { RegistriesPortsModule } from '../registries/registries-ports.module.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { NumberSeriesService } from './numbering/number-series.service.js';
import { NumberSeriesStoreProvider } from './numbering/number-series.provider.js';
import { NUMBER_SERIES_STORE } from './ports/number-series.port.js';
import { WorkflowEntityRegistry } from './workflow/engine/entity-adapter.registry.js';
import { TransitionRecordsRepository } from './workflow/engine/transition-records.repository.js';
import { WorkflowEngine } from './workflow/engine/workflow-engine.js';
import { ConditionEvaluator } from './workflow/conditions/evaluator.service.js';
import { StepRunner } from './workflow/steps/step-runner.service.js';
import { StepPickOptions } from './workflow/steps/step-pick-options.service.js';
import { StepInputs } from './workflow/steps/step-inputs.service.js';
import { TaskTemplatesRepository } from './templates/task-templates.repository.js';
import { WorkflowStepTargetRegistry } from './workflow/steps/step-target.registry.js';
import { WorkflowRepository } from './workflow/workflow.repository.js';
import { ProcessCatalogReaderProvider } from './ports/process-catalog-reader.provider.js';
import { PROCESS_CATALOG_READER } from './ports/process-catalog-reader.port.js';
import { WorkflowFieldUsageProvider } from './ports/workflow-field-usage.provider.js';
import { WORKFLOW_FIELD_USAGE_READER } from './ports/workflow-field-usage.port.js';
import { ProcessTypeFormCleanerProvider } from './ports/process-type-form-cleaner.provider.js';
import { PROCESS_TYPE_FORM_CLEANER } from './ports/process-type-form-cleaner.port.js';
import { WORKFLOW_ENGINE } from './ports/workflow-engine.port.js';
import { WORKFLOW_STEP_INPUTS } from './ports/workflow-step-inputs.port.js';
import { WorkflowRulesReaderProvider } from './ports/workflow-rules-reader.provider.js';
import { WORKFLOW_RULES_READER } from './ports/workflow-rules-reader.port.js';
import { WorkflowPressReaderProvider } from './ports/workflow-press-reader.provider.js';
import { WORKFLOW_PRESS_READER } from './ports/workflow-press-reader.port.js';
import { WorkflowPressHostRegistry } from './press/press-host.registry.js';
import { WORKFLOW_PRESS_HOSTS } from '../../core/ports/workflow-press-host.port.js';
import { PressAdminService } from './press/press-admin.service.js';
import { PressRepository } from './press/press.repository.js';
import { PressRosterService } from './press/press-roster.service.js';
import { PressRoundsService } from './press/press-rounds.service.js';
import { PressService } from './press/press.service.js';
import { PressSourcesService } from './press/press-sources.service.js';
import { WORKFLOW_PRESS } from './press/workflow-press.port.js';
import { WorkflowPressProvider } from './press/workflow-press.provider.js';
import { WorkflowRecordWriterProvider } from './ports/workflow-record-writer.provider.js';
import { WORKFLOW_RECORD_WRITER } from './ports/workflow-record-writer.port.js';
import { ProcessTypesRepository } from './types/process-types.repository.js';
import { ResolveCreationService } from './types/resolve-creation.service.js';
import { FOLDER_WORKFLOW_BRIDGE } from './ports/folder-workflow-bridge.port.js';
import { FolderWorkflowBridgeProvider } from './ports/folder-workflow-bridge.provider.js';
import { PROJECT_WORKFLOW_BRIDGE } from './ports/project-workflow-bridge.port.js';
import { ProjectWorkflowBridgeProvider } from './ports/project-workflow-bridge.provider.js';

/**
 * Порты «Процессов» для модулей-владельцев сущностей (ADR-0012, ADR-0024):
 * `WORKFLOW_ENGINE` (доступные переходы и выполнение в транзакции
 * вызывающего) и `PROCESS_CATALOG_READER` (гидратация типов и стадий,
 * разрешение типа в маршрут, каталог стадий). Доменные сервисы редактора и
 * публикации наружу не экспортируются. Реестр адаптеров и репозитории
 * экспортируются для СОБСТВЕННЫХ сервисов WorkflowsModule (редактор, типы,
 * фоновый перенос), не для чужих модулей: чужой модуль берёт только токены
 * портов.
 *
 * #432: доступ к типу считается здесь же — каталог обязан знать роли
 * смотрящего (`ROLE_MEMBERSHIP_READER`, ADR-0034), иначе задачи создавались
 * бы по невидимым типам. Биндинг токена — в модуле-потребителе (ADR-0012).
 *
 * #436: `WORKFLOW_STEP_INPUTS` дописывает кнопкам карточки окно
 * дозаполнения шагов создания задач — вопросы окна знают шаблоны и правила
 * маршрута, поэтому собираются здесь, а не в модулях-владельцах.
 */
@Module({
  // DiscoveryService — скан провайдеров со `static readonly workflowCategory`
  // при bootstrap (тот же приём, что eventType у обработчиков событий).
  // NUMBER_ISSUE движка выдачи (#630) живёт в custom-fields; цикл портов
  // разорван forwardRef (оба модуля — тонкие адаптеры, не домены).
  // Создатель задач для шага «Создать задачи по шаблону» (#436) живёт в
  // порт-модуле задач, который сам импортирует этот модуль — цикл forwardRef.
  imports: [
    DiscoveryModule,
    DictionariesPortsModule,
    forwardRef(() => CustomFieldsPortsModule),
    forwardRef(() => TasksPortsModule),
    forwardRef(() => ProjectsPortsModule),
    forwardRef(() => CorrespondencePortsModule),
    forwardRef(() => RegistriesPortsModule),
  ],
  providers: [
    RoleMembershipProvider,
    { provide: ROLE_MEMBERSHIP_READER, useClass: RoleMembershipProvider },
    // Источник галочек «подразделения» и подписи сотрудников (#436): порты
    // читают оргструктуру и профили, своих таблиц «Процессы» не трогают.
    OrgStructureProvider,
    { provide: ORG_STRUCTURE_READER, useClass: OrgStructureProvider },
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useClass: UserProfileProvider },
    WorkflowRepository,
    ProcessTypesRepository,
    WorkflowEntityRegistry,
    TransitionRecordsRepository,
    NumberSeriesService,
    NumberSeriesStoreProvider,
    { provide: NUMBER_SERIES_STORE, useExisting: NumberSeriesStoreProvider },
    WorkflowEngine,
    // Общая выборка #635: единственный вход вычисления условий и проверок.
    ConditionEvaluator,
    // Шаги кнопок (#634): исполнитель и реестр целей модулей-владельцев.
    WorkflowStepTargetRegistry,
    TaskTemplatesRepository,
    StepRunner,
    // Окно дозаполнения шагов создания задач (#436): варианты галочек и
    // дескрипторы кнопок карточки (порт для задач и корреспонденции).
    StepPickOptions,
    StepInputs,
    { provide: WORKFLOW_STEP_INPUTS, useExisting: StepInputs },
    ProcessCatalogReaderProvider,
    { provide: WORKFLOW_ENGINE, useExisting: WorkflowEngine },
    { provide: PROCESS_CATALOG_READER, useExisting: ProcessCatalogReaderProvider },
    // Пре-резолв ветки старта и формы создания (#1808 Р7): общий для HTTP и шага `create_tasks`.
    ResolveCreationService,
    WorkflowFieldUsageProvider,
    { provide: WORKFLOW_FIELD_USAGE_READER, useExisting: WorkflowFieldUsageProvider },
    ProcessTypeFormCleanerProvider,
    { provide: PROCESS_TYPE_FORM_CLEANER, useExisting: ProcessTypeFormCleanerProvider },
    WorkflowRulesReaderProvider,
    { provide: WORKFLOW_RULES_READER, useExisting: WorkflowRulesReaderProvider },
    WorkflowPressReaderProvider,
    { provide: WORKFLOW_PRESS_READER, useExisting: WorkflowPressReaderProvider },
    // Сбор отметок (#434, #463): цикл раунда живёт в движке, категории
    // записей — хосты WorkflowPressHost (задачи; письмо подключит #464).
    // Реестр хостов — DiscoveryService по `static pressCategory`.
    WorkflowPressHostRegistry,
    { provide: WORKFLOW_PRESS_HOSTS, useExisting: WorkflowPressHostRegistry },
    PressRepository,
    PressSourcesService,
    PressRosterService,
    PressRoundsService,
    PressService,
    PressAdminService,
    WorkflowPressProvider,
    { provide: WORKFLOW_PRESS, useExisting: WorkflowPressProvider },
    WorkflowRecordWriterProvider,
    { provide: WORKFLOW_RECORD_WRITER, useExisting: WorkflowRecordWriterProvider },
    FolderWorkflowBridgeProvider,
    { provide: FOLDER_WORKFLOW_BRIDGE, useExisting: FolderWorkflowBridgeProvider },
    ProjectWorkflowBridgeProvider,
    { provide: PROJECT_WORKFLOW_BRIDGE, useExisting: ProjectWorkflowBridgeProvider },
  ],
  exports: [
    WORKFLOW_ENGINE,
    PROCESS_CATALOG_READER,
    ProcessCatalogReaderProvider,
    WORKFLOW_FIELD_USAGE_READER,
    WORKFLOW_RULES_READER,
    WORKFLOW_PRESS_READER,
    WORKFLOW_RECORD_WRITER,
    FOLDER_WORKFLOW_BRIDGE,
    PROJECT_WORKFLOW_BRIDGE,
    // Сбор отметок (#434, #463): порт цикла для владельцев записей и реестр
    // хостов категорий (WorkflowsModule — свои обработчики публикации и
    // деактивации; задачи — WORKFLOW_PRESS_ROUNDS_READER).
    WORKFLOW_PRESS,
    WorkflowPressHostRegistry,
    WORKFLOW_PRESS_HOSTS,
    PressRoundsService,
    // Обработчики публикации и деактивации (#463) живут в WorkflowsModule:
    // раунды и записи журнала читает репозиторий движка.
    PressRepository,
    PROCESS_TYPE_FORM_CLEANER,
    ROLE_MEMBERSHIP_READER,
    NUMBER_SERIES_STORE,
    WorkflowEntityRegistry,
    WorkflowRepository,
    ProcessTypesRepository,
    ResolveCreationService,
    // Шаблоны задач (#436): настройка типа, публикация (живой шаблон шага
    // «Создать задачи по шаблону») и исполнитель шагов — свои сервисы модуля.
    TaskTemplatesRepository,
    // Окно дозаполнения шагов (#436): модули-владельцы дописывают
    // `stepInputs` своим кнопкам карточки, шаги остаются у «Процессов».
    WORKFLOW_STEP_INPUTS,
    // Правила процесса (#448): воркер правил живёт в WorkflowsModule и
    // исполняет шаги тем же исполнителем и вычислителем условий, что движок.
    StepRunner,
    ConditionEvaluator,
  ],
})
export class WorkflowsPortsModule {}
