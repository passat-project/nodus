import { Module, forwardRef } from '@nestjs/common';

import { ORG_STRUCTURE_READER } from '../../core/ports/org-structure.port.js';
import { OrgStructureProvider } from '../../core/ports/org-structure.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { ChatPortsModule } from '../chat/chat-ports.module.js';
import { CustomFieldsPortsModule } from '../custom-fields/custom-fields-ports.module.js';
import { RegistriesPortsModule } from '../registries/registries-ports.module.js';
import { ViewsPortsModule } from '../views/views-ports.module.js';
import { WorkflowsPortsModule } from '../workflows/workflows-ports.module.js';
import { TaskProjectRights } from './access/task-project-rights.js';
import { TaskFileAccess } from './access/task-file-access.provider.js';
import { ViewerResolver } from './access/task-visibility.js';
import { TaskAttachmentsController } from './attachments/task-attachments.controller.js';
import { TaskAttachmentsRepository } from './attachments/task-attachments.repository.js';
import { TaskAttachmentsService } from './attachments/task-attachments.service.js';
import { FileVersionTaskHandler } from './events/file-version-task.handler.js';
import { StorageFileTrashedTaskHandler } from './events/storage-file-trashed-task.handler.js';
import { TaskAccessTimerHandler } from './events/task-access-timer.handler.js';
import { TaskConfidentialFilesHandler } from './events/task-confidential-files.handler.js';
import { TasksStorageUsageContributor } from './storage-usage.provider.js';
import { TaskDeciders } from './access/task-deciders.service.js';
import { TaskDeciderRecipients } from './access/task-decider-recipients.service.js';
import { TaskDecidersRepository } from './access/task-deciders.repository.js';
import { HistoryRepository } from './activity/history.repository.js';
import { HistoryService } from './activity/history.service.js';
import { RelationsRepository } from './activity/relations.repository.js';
import { RelationsService } from './activity/relations.service.js';
import { ResultsRepository } from './activity/results.repository.js';
import { ResultRevisions } from './activity/result-revisions.js';
import { ResultsService } from './activity/results.service.js';
import { TaskPartsController } from './activity/task-parts.controller.js';
import { BulkService } from './bulk/bulk.service.js';
import { ChecklistRepository } from './checklist/checklist.repository.js';
import { ChecklistService } from './checklist/checklist.service.js';
import {
  TaskCommentDeletedHandler,
  TaskCommentSentHandler,
  TaskCommentsCounter,
} from './events/comments-count.handler.js';
import { CustomFieldValuesCleanupHandler } from './events/custom-field-values-cleanup.handler.js';
import {
  TaskAssignedFormulaHandler,
  TaskCreatedFormulaSourceHandler,
  TaskDeletedFormulaSourceHandler,
  TaskRelationFormulaHandler,
  TaskStageFormulaHandler,
  TaskSystemFieldRunner,
  TaskTypeFormulaHandler,
} from './events/formula-lifecycle.handler.js';
import {
  TaskFormulaDefinitionHandler,
  TaskFormulaRecalcHandler,
} from './events/formula-recalc.handler.js';
import { TaskWorkCalendarFormulaHandler } from './events/formula-work-calendar.handler.js';
import { TaskFormulaRecalcQueue } from './events/task-formula-recalc.queue.js';
import { TaskFormulaRecalcWorker } from './events/task-formula-recalc.worker.js';
import {
  TaskFormulaNodeDeletedSourceHandler,
  TaskFormulaNodeSourceHandler,
  TaskFormulaProjectSourceHandler,
  TaskFormulaTreeCreatedHandler,
  TaskFormulaTreeDeletedHandler,
  TaskFormulaTreeMovedHandler,
  TaskFormulaTreeRunner,
} from './events/formula-source-recalc.handler.js';
import {
  TaskFormulaRegistryCreatedHandler,
  TaskFormulaRegistryDeletedHandler,
  TaskFormulaRegistryMetaHandler,
  TaskFormulaRegistryRunner,
  TaskFormulaRegistryUpdatedHandler,
  TaskFormulaTypeVisibilityHandler,
} from './events/formula-registry-source.handler.js';
import { OverdueScanner } from './events/overdue.scanner.js';
import { TaskCountersRepository } from './holders/task-counters.repository.js';
import { TaskCountersService } from './holders/task-counters.service.js';
import {
  TaskHoldersDirectoryHandler,
  TaskHoldersHandler,
  TaskHoldersProjectHandler,
  TaskHoldersPublishedHandler,
} from './holders/task-holders.handler.js';
import { TaskHoldersRepository } from './holders/task-holders.repository.js';
import { TaskHoldersService } from './holders/task-holders.service.js';
import { TaskPrimaryActionService } from './holders/task-primary-action.service.js';
import { ParticipantsRepository } from './participants/participants.repository.js';
import { ParticipantsService } from './participants/participants.service.js';
import { TaskCreatePolicy } from './tasks/task-create.policy.js';
import { TaskCreationScope } from './tasks/task-creation-scope.service.js';
import { TaskDtoMapper } from './tasks/task-dto.mapper.js';
import { TaskFactsRepository } from './tasks/task-facts.repository.js';
import { TaskEditService } from './tasks/task-edit.service.js';
import { TaskFormulaRecalcService } from './tasks/task-formula-recalc.service.js';
import { TaskFormulaService } from './tasks/task-formula.service.js';
import { TaskFieldsWriter } from './tasks/task-fields.writer.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { TasksController } from './tasks/tasks.controller.js';
import { TasksExtRepository } from './tasks/tasks-ext.repository.js';
import { TasksExtService } from './tasks/tasks-ext.service.js';
import { TasksQueryRepository } from './tasks/tasks-query.repository.js';
import { TasksQueryService } from './tasks/tasks-query.service.js';
import { TasksRepository } from './tasks/tasks.repository.js';
import { TasksService } from './tasks/tasks.service.js';
import { TimeEntriesRepository } from './time/time-entries.repository.js';
import { TimeController } from './time/time.controller.js';
import { TimeEntryEditService } from './time/time-entry-edit.service.js';
import { TimeService } from './time/time.service.js';
import { TaskTypeChangeService } from './types/task-type-change.service.js';
import { StageMover } from './workflow/stage-mover.js';
import { TaskFormApplier } from './workflow/task-form.applier.js';
import { TaskStepTarget } from './workflow/task-step-target.js';
import { TaskTransitionsService } from './workflow/task-transitions.service.js';
import { TaskWorkflowAdapter } from './workflow/task-workflow.adapter.js';
import { TaskPressController } from './press/press.controller.js';
import { TaskPressEvents } from './press/task-press-events.js';
import { TaskPressHost } from './press/task-press-host.js';
import { TaskPressHostRepository } from './press/task-press-host.repository.js';
import { TaskWorkflowController } from './workflow/task-workflow.controller.js';
import { TasksDashboardProvider } from './dashboard/tasks-dashboard.provider.js';

/**
 * Модуль tasks (#37, эпик M4 #49; ADR-0008, ADR-0020, ADR-0024, ADR-0026):
 * самостоятельные задачи (проект необязателен), единый экран «Мои действия»
 * (проекция `task_action_holders`, #438), участники, чек-лист, время, результат,
 * связи, история, bulk. Движок маршрутов, типы процессов, редактор и публикация
 * — модуль «Процессы» (`workflows`): задачи подключаются к нему адаптером
 * сущности (TaskWorkflowAdapter, категория `task`) и портами WORKFLOW_ENGINE /
 * PROCESS_CATALOG_READER. Изоляция (I3/I6): профили и оргструктура — read-порты
 * core (ADR-0012); чат задачи — модуль chat по событиям task.* (#252). Флаг
 * `tasks` (I10).
 */
@Module({
  // Read-порты чата (ADR-0012): доступ к сообщению для «В задачу»/результата.
  // WorkflowsPortsModule — порты «Процессов»: движок и читатель каталога.
  // Реестр атрибутов (#431): значения, умолчания и проверка — порт, не таблица.
  imports: [
    ChatPortsModule,
    WorkflowsPortsModule,
    CustomFieldsPortsModule,
    ProjectsPortsModule,
    forwardRef(() => RegistriesPortsModule),
    forwardRef(() => ViewsPortsModule),
  ],
  controllers: [
    TasksController,
    TaskAttachmentsController,
    TaskWorkflowController,
    TaskPressController,
    TaskPartsController,
    TimeController,
  ],
  providers: [
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useClass: UserProfileProvider },
    OrgStructureProvider,
    { provide: ORG_STRUCTURE_READER, useClass: OrgStructureProvider },
    // Репозитории — единственная точка доступа к таблицам модуля (patterns.md).
    TasksRepository,
    TasksQueryRepository,
    // Ext-список задач (#435): фильтр/сортировка/группы/итоги сырым SQL.
    TasksExtRepository,
    TaskFactsRepository,
    // Проекция держателей «Моих действий», счётчик и главная кнопка карточек (#438).
    TaskHoldersRepository,
    TaskHoldersService,
    TaskCountersRepository,
    TaskCountersService,
    TaskPrimaryActionService,
    TaskHoldersHandler,
    TaskHoldersPublishedHandler,
    TaskHoldersDirectoryHandler,
    TaskHoldersProjectHandler,
    ParticipantsRepository,
    ChecklistRepository,
    TimeEntriesRepository,
    ResultsRepository,
    RelationsRepository,
    HistoryRepository,
    // Вложения карточки задачи (#495): репозиторий, сервис, права файлов, учёт хранилища и события.
    TaskAttachmentsRepository,
    TaskAttachmentsService,
    TaskFileAccess,
    TasksStorageUsageContributor,
    TaskConfidentialFilesHandler,
    StorageFileTrashedTaskHandler,
    FileVersionTaskHandler,
    TaskAccessTimerHandler,
    ViewerResolver,
    TaskProjectRights,
    // Сбор отметок (#434, #463): цикл раунда — движок «Процессы» (порт
    // WORKFLOW_PRESS); здесь — хост категории `task` (блокировки, права,
    // роли/видимость, личные эффекты сдачи) и события task.press_*.
    TaskPressHostRepository,
    TaskPressEvents,
    TaskPressHost,
    // Решающие (#433): факты актора, вакансии, видимость и адресаты.
    TaskDecidersRepository,
    TaskDeciderRecipients,
    TaskDeciders,
    StageMover,
    // Общие писатели полей/времени/итога (#380): окно перехода и PATCH
    // правят задачу одной доменной логикой, а не копиями.
    TaskFieldsWriter,
    TaskFormApplier,
    // Политика создания по типу (#432): скрытые значения и обязательность
    // на всех путях создания — одна точка.
    TaskCreatePolicy,
    // «Где создаётся» (#665): тип проекта, папка и «без проекта» — одна
    // проверка на создание, перенос и смену типа.
    TaskCreationScope,
    ResultRevisions,
    // Адаптер задач для движка «Процессов» (ADR-0024): регистрируется
    // DiscoveryService по статическому workflowCategory.
    TaskWorkflowAdapter,
    // Цель шагов кнопок «Процессов» (#634): пишет поля, состав и связи задачи
    // от имени системы; регистрируется DiscoveryService по stepRecordKind.
    TaskStepTarget,
    TaskTransitionsService,
    TaskTypeChangeService,
    TaskDtoMapper,
    TasksQueryService,
    TasksExtService,
    TasksService,
    // BI-источник Главной «задачи, трудозатраты и переработки» (#1201, ADR-0058).
    TasksDashboardProvider,
    TaskEditService,
    TaskFormulaService,
    TaskFormulaRecalcService,
    ParticipantsService,
    ChecklistService,
    TimeService,
    TimeEntryEditService,
    ResultsService,
    RelationsService,
    HistoryService,
    BulkService,
    OverdueScanner,
    // Счётчик комментариев = сообщения беседы задачи (#252, события chat.*).
    TaskCommentsCounter,
    TaskCommentSentHandler,
    TaskCommentDeletedHandler,
    // Уборка значений удалённого атрибута (#431): событие custom_field.definition_changed.
    CustomFieldValuesCleanupHandler,
    TaskFormulaRecalcHandler,
    TaskFormulaRecalcQueue,
    TaskFormulaDefinitionHandler,
    TaskWorkCalendarFormulaHandler,
    TaskFormulaRecalcWorker,
    // Пересчёт формул задач по событиям-источникам чужих модулей (#632):
    // значения и структура проектов/папок — пишутся только ячейки задач (I3).
    TaskFormulaProjectSourceHandler,
    TaskFormulaNodeSourceHandler,
    TaskFormulaNodeDeletedSourceHandler,
    TaskFormulaTreeRunner,
    TaskFormulaTreeCreatedHandler,
    TaskFormulaTreeMovedHandler,
    TaskFormulaTreeDeletedHandler,
    // Жизненный цикл задачи: связи, создание и удаление (агрегаты родителя).
    TaskRelationFormulaHandler,
    TaskCreatedFormulaSourceHandler,
    TaskDeletedFormulaSourceHandler,
    // Системные поля без task.updated: стадия и ответственный (Р4).
    TaskSystemFieldRunner,
    TaskStageFormulaHandler,
    TaskAssignedFormulaHandler,
    // Смена типа: доступность атрибутов места изменилась (Р3/Р13).
    TaskTypeFormulaHandler,
    // Пересчёт формул задач по событиям строк реестров (#636): ВПР и ссылки.
    TaskFormulaRegistryRunner,
    TaskFormulaRegistryCreatedHandler,
    TaskFormulaRegistryUpdatedHandler,
    TaskFormulaRegistryDeletedHandler,
    TaskFormulaRegistryMetaHandler,
    TaskFormulaTypeVisibilityHandler,
  ],
})
export class TasksModule {}
