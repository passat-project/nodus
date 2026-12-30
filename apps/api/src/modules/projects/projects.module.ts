import { Module, forwardRef } from '@nestjs/common';

import { ORG_STRUCTURE_READER } from '../../core/ports/org-structure.port.js';
import { OrgStructureProvider } from '../../core/ports/org-structure.provider.js';
import { PROJECT_SCHEME_BUTTONS } from '../../core/ports/project-scheme-buttons.port.js';
import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { AbsencesPortsModule } from '../absences/absences-ports.module.js';
import { CalendarPortsModule } from '../calendar/calendar-ports.module.js';
import { ChatNodePortsModule } from '../chat/ports/chat-node-ports.module.js';
import { CrmPortsModule } from '../crm/crm-ports.module.js';
import { CustomFieldsPortsModule } from '../custom-fields/custom-fields-ports.module.js';
import { DictionariesPortsModule } from '../dictionaries/dictionaries-ports.module.js';
import { TasksPortsModule } from '../tasks/tasks-ports.module.js';
import { RegistriesPortsModule } from '../registries/registries-ports.module.js';
import { ReportsPortsModule } from '../reports/reports-ports.module.js';
import { ViewsPortsModule } from '../views/views-ports.module.js';
import { WorkflowsPortsModule } from '../workflows/workflows-ports.module.js';
import { FolderActionsService } from './actions/folder-actions.service.js';
import { ProjectNodeActionsController } from './actions/project-node-actions.controller.js';
import {
  FolderIndicatorsEventRunner,
  NodeKindChangedFolderIndicatorsHandler,
  ProcessTypeUpdatedFolderIndicatorsHandler,
  RegistryRowCreatedFolderIndicatorsHandler,
  RegistryRowDeletedFolderIndicatorsHandler,
  RegistryRowUpdatedFolderIndicatorsHandler,
  TaskAssignedFolderIndicatorsHandler,
  TaskCreatedFolderIndicatorsHandler,
  TaskDeletedFolderIndicatorsHandler,
  TaskStageChangedFolderIndicatorsHandler,
  TaskTimeLoggedFolderIndicatorsHandler,
  TaskUpdatedFolderIndicatorsHandler,
  WorkflowPublishedFolderIndicatorsHandler,
} from './events/folder-indicators.handler.js';
import { FolderIndicatorHydratorService } from './indicators/folder-indicator-hydrator.service.js';
import { FolderIndicatorRecalcService } from './indicators/folder-indicator-recalc.service.js';
import { FolderIndicatorsRecalcWorker } from './indicators/folder-indicators-recalc.worker.js';
import { ProjectCatalogsController } from './project-catalogs.controller.js';
import { ProjectGroupsRepository } from './project-groups.repository.js';
import { ProjectHistoryRepository } from './project-history.repository.js';
import { ProjectMembersController } from './project-members.controller.js';
import { ProjectNodeKindsController } from './project-node-kinds.controller.js';
import { ProjectNodePreviewController } from './project-node-preview.controller.js';
import { ProjectLifecycleService } from './project-lifecycle.service.js';
import { ProjectMembersService } from './project-members.service.js';
import { ProjectSecretPreviewService } from './project-secret-preview.service.js';
import { ProjectManualMembersService } from './project-manual-members.service.js';
import { ProjectParticipantsRepository } from './project-participants.repository.js';
import { ProjectTypesRepository } from './project-types.repository.js';
import { ProjectDtoMapper } from './project-dto.mapper.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsRepository } from './projects.repository.js';
import { ProjectsQueryService } from './projects-query.service.js';
import { ProjectsDashboardProvider } from './dashboard/projects-dashboard.provider.js';
import { ProjectsService } from './projects.service.js';
import { NodeKindsRepository } from './project-node-kinds.repository.js';
import { NodeKindsService } from './node-kinds.service.js';
import { NodeFormPolicy } from './node-form.policy.js';
import { ProjectFieldValuesCleanupHandler } from './events/project-field-values-cleanup.handler.js';
import { ProjectFormulaDefinitionHandler } from './events/formula-definition.handler.js';
import { ProjectWorkCalendarFormulaHandler } from './events/project-work-calendar-formula.handler.js';
import {
  ProjectFormulaRecalcHandler,
  ProjectNodeCreatedFormulaHandler,
  ProjectNodeDeletedFormulaHandler,
  ProjectNodeFormulaRecalcHandler,
  ProjectNodeKindFormulaHandler,
  ProjectStageChangedFormulaHandler,
  ProjectStructureFormulaRecalcHandler,
  ProjectTypeFormulaHandler,
} from './events/formula-recalc.handler.js';
import { ProjectNodesRepository } from './project-nodes.repository.js';
import { ProjectFormulaEvents } from './project-formula-events.js';
import { ProjectFormulaRecalcService } from './project-formula-recalc.service.js';
import { ProjectFormulaService } from './project-formula.service.js';
import {
  ProjectFormulaTaskSystemHandler,
  TaskCreatedProjectFormulaHandler,
  TaskDeletedProjectFormulaHandler,
  TaskTypeChangedProjectFormulaHandler,
  TaskUpdatedProjectFormulaHandler,
} from './events/formula-task-source.handler.js';
import { ProjectFormulaRecalcQueue } from './events/project-formula-recalc.queue.js';
import { ProjectFormulaRecalcWorker } from './events/project-formula-recalc.worker.js';
import {
  ProjectFormulaRegistryCreatedHandler,
  ProjectFormulaRegistryDeletedHandler,
  ProjectFormulaRegistryMetaHandler,
  ProjectFormulaRegistryRunner,
  ProjectFormulaRegistryUpdatedHandler,
  ProjectFormulaTypeVisibilityHandler,
} from './events/formula-registry-source.handler.js';
import { ProjectStructureController } from './project-structure.controller.js';
import { ProjectFoldersController } from './project-folders.controller.js';
import { ProjectFoldersRepository } from './project-folders.repository.js';
import { ProjectFoldersService } from './project-folders.service.js';
import { ProjectStructureService } from './project-structure.service.js';
import { ProjectStructureMoveService } from './project-structure-move.service.js';
import { ProjectCompositionService } from './project-composition.service.js';
import { ProjectValuesWriter } from './project-values.writer.js';
import { NodeStepTarget, ProjectStepTarget } from './ports/project-step-target.provider.js';
import { ProjectTransitionsController } from './workflow/project-transitions.controller.js';
import { ProjectTransitionsService } from './workflow/project-transitions.service.js';
import { ProjectWorkflowAdapter } from './workflow/project-workflow.adapter.js';
import { ProjectCountersService } from './holders/project-counters.service.js';
import { ProjectPinsController } from './holders/project-pins.controller.js';
import { ProjectPinsRepository } from './holders/project-pins.repository.js';
import { ProjectPinsService } from './holders/project-pins.service.js';
import {
  ProjectHoldersDirectoryHandler,
  ProjectHoldersHandler,
  ProjectHoldersPublishedHandler,
} from './holders/project-holders.handler.js';
import { ProjectHoldersRepository } from './holders/project-holders.repository.js';
import { ProjectHoldersService } from './holders/project-holders.service.js';
import { ProjectRoleResolverService } from './roles/project-role-resolver.service.js';
import { ProjectTypeRolesController } from './roles/project-type-roles.controller.js';
import { ProjectTypeRolesService } from './roles/project-type-roles.service.js';
import { ProjectSchemeButtonsProvider } from './scheme/project-scheme-buttons.provider.js';
import { ProjectSchemeController } from './scheme/project-scheme.controller.js';
import { ProjectSchemeEngineService } from './scheme/project-scheme-engine.service.js';
import {
  ProjectNodeDeletedProjectSchemeHandler,
  ProjectNodeUpdatedProjectSchemeHandler,
  ProjectStageChangedProjectSchemeHandler,
  ProjectUpdatedProjectSchemeHandler,
  TaskStageChangedProjectSchemeHandler,
  TaskUpdatedProjectSchemeHandler,
} from './scheme/project-scheme.handlers.js';
import { ProjectSchemeLayoutService } from './scheme/project-scheme-layout.helpers.js';
import { ProjectSchemeMilestoneService } from './scheme/project-scheme-milestone.service.js';
import { ProjectSchemeService } from './scheme/project-scheme.service.js';
import { ProjectSchemeTriggerService } from './scheme/project-scheme-trigger.service.js';
import { ProjectSchemeUsageService } from './scheme/project-scheme-usage.service.js';
import {
  TaskAssignedProjectHandler,
  TaskCreatedProjectHandler,
  TaskDeletedProjectHandler,
  TaskParticipantsProjectionRunner,
  TaskParticipantsProjectHandler,
  TaskUpdatedProjectHandler,
} from './events/task-participants.handler.js';

/**
 * Модуль «Проекты» (#52, ADR-0030): журнал/карточка/создание, двухрежимное
 * участие, типы, портфели, настройки портала, дерево структуры и формулы
 * ячеек атрибутов проекта/папки (#632, Р10 — мутации у владельца хоста).
 * За фичефлагом `projects` (I10): выключенный модуль отвечает 404, порты
 * остаются живыми и нейтральными. Чужие модули видят только
 * ProjectsPortsModule (I3/I6).
 */
@Module({
  imports: [
    AbsencesPortsModule,
    forwardRef(() => CalendarPortsModule),
    ChatNodePortsModule,
    CrmPortsModule,
    CustomFieldsPortsModule,
    DictionariesPortsModule,
    TasksPortsModule,
    forwardRef(() => RegistriesPortsModule),
    forwardRef(() => ReportsPortsModule),
    forwardRef(() => ViewsPortsModule),
    forwardRef(() => WorkflowsPortsModule),
  ],
  controllers: [
    // Регистрируется до ProjectsController, чтобы статические маршруты
    // (`GET /projects/stages`, `POST /projects/scheme/preview-start`, `/projects/types/:typeId/roles`)
    // не перехватывались параметрическим `GET /projects/:id` (#856, #38).
    ProjectTransitionsController,
    ProjectTypeRolesController,
    ProjectSchemeController,
    ProjectNodePreviewController,
    ProjectsController,
    ProjectPinsController,
    ProjectMembersController,
    ProjectCatalogsController,
    ProjectNodeKindsController,
    ProjectStructureController,
    ProjectFoldersController,
    ProjectNodeActionsController,
  ],
  providers: [
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useClass: UserProfileProvider },
    OrgStructureProvider,
    { provide: ORG_STRUCTURE_READER, useClass: OrgStructureProvider },
    RoleMembershipProvider,
    { provide: ROLE_MEMBERSHIP_READER, useClass: RoleMembershipProvider },
    ProjectsRepository,
    ProjectParticipantsRepository,
    ProjectTypesRepository,
    ProjectGroupsRepository,
    ProjectHistoryRepository,
    ProjectDtoMapper,
    ProjectMembersService,
    ProjectSecretPreviewService,
    ProjectManualMembersService,
    ProjectsService,
    ProjectsQueryService,
    // BI-источник Главной «проекты» (#1201, ADR-0058).
    ProjectsDashboardProvider,
    ProjectLifecycleService,
    NodeKindsRepository,
    NodeKindsService,
    NodeFormPolicy,
    ProjectNodesRepository,
    ProjectCompositionService,
    ProjectStructureService,
    ProjectStructureMoveService,
    // Список папок проекта с расширением (#435).
    ProjectFoldersRepository,
    ProjectFoldersService,
    // Формулы ячеек атрибутов (#632): сервис формул проекта/папки и писатель
    // значений (материализация результата — штатным путём, Р4).
    ProjectValuesWriter,
    // Цели шагов кнопок «Процессов» для проекта и папки (#634): шаг меняет
    // записи через порт, реализации реестр находит по `stepRecordKind`.
    ProjectStepTarget,
    NodeStepTarget,
    ProjectFormulaEvents,
    ProjectFormulaService,
    ProjectFormulaRecalcService,
    // Уборка значений удалённого атрибута (#556, Р11): событие custom-fields.
    ProjectFieldValuesCleanupHandler,
    // Пересчёт формул по зависимостям (#632, Р4/Р8): события хостов и реестра.
    ProjectFormulaRecalcHandler,
    ProjectStageChangedFormulaHandler,
    ProjectNodeFormulaRecalcHandler,
    ProjectNodeCreatedFormulaHandler,
    ProjectStructureFormulaRecalcHandler,
    ProjectNodeDeletedFormulaHandler,
    ProjectNodeKindFormulaHandler,
    ProjectTypeFormulaHandler,
    ProjectFormulaDefinitionHandler,
    ProjectWorkCalendarFormulaHandler,
    // Пересчёт формул проектов/папок по событиям задач (#632): задачи —
    // источник через ссылку (`v:task:*`) и состав выборки папки (I3).
    TaskUpdatedProjectFormulaHandler,
    TaskTypeChangedProjectFormulaHandler,
    ProjectFormulaTaskSystemHandler,
    TaskCreatedProjectFormulaHandler,
    TaskDeletedProjectFormulaHandler,
    // Пересчёт формул проектов/папок по событиям строк реестров (#636): ВПР и ссылки.
    ProjectFormulaRecalcQueue,
    ProjectFormulaRecalcWorker,
    ProjectFormulaRegistryRunner,
    ProjectFormulaRegistryCreatedHandler,
    ProjectFormulaRegistryUpdatedHandler,
    ProjectFormulaRegistryDeletedHandler,
    ProjectFormulaRegistryMetaHandler,
    ProjectFormulaTypeVisibilityHandler,
    // Проекция участия «из задач» (Р2): события task.*.
    TaskParticipantsProjectionRunner,
    TaskCreatedProjectHandler,
    TaskUpdatedProjectHandler,
    TaskAssignedProjectHandler,
    TaskParticipantsProjectHandler,
    TaskDeletedProjectHandler,
    // Умные папки (#865, ADR-0042): показатели, массовый воркер, события и действия папки.
    FolderIndicatorRecalcService,
    FolderIndicatorHydratorService,
    FolderIndicatorsRecalcWorker,
    FolderIndicatorsEventRunner,
    TaskCreatedFolderIndicatorsHandler,
    TaskUpdatedFolderIndicatorsHandler,
    TaskAssignedFolderIndicatorsHandler,
    TaskStageChangedFolderIndicatorsHandler,
    TaskDeletedFolderIndicatorsHandler,
    TaskTimeLoggedFolderIndicatorsHandler,
    RegistryRowCreatedFolderIndicatorsHandler,
    RegistryRowUpdatedFolderIndicatorsHandler,
    RegistryRowDeletedFolderIndicatorsHandler,
    NodeKindChangedFolderIndicatorsHandler,
    WorkflowPublishedFolderIndicatorsHandler,
    ProcessTypeUpdatedFolderIndicatorsHandler,
    FolderActionsService,
    // Маршруты проектов (#856): адаптер категории `project` и кнопки переходов/действий.
    ProjectWorkflowAdapter,
    ProjectTransitionsService,
    // Проекция держателей ручных кнопок, просмотры и счётчики раздела «Проекты» (#1416).
    ProjectHoldersRepository,
    ProjectHoldersService,
    ProjectHoldersHandler,
    ProjectHoldersPublishedHandler,
    ProjectHoldersDirectoryHandler,
    ProjectCountersService,
    // Персональное закрепление проектов вверху журнала («скрепка»).
    ProjectPinsRepository,
    ProjectPinsService,
    // Схема проекта и роли типа проекта (#38, ADR-0065).
    ProjectRoleResolverService,
    ProjectTypeRolesService,
    ProjectSchemeService,
    ProjectSchemeLayoutService,
    ProjectSchemeUsageService,
    ProjectSchemeEngineService,
    ProjectSchemeMilestoneService,
    ProjectSchemeTriggerService,
    ProjectSchemeButtonsProvider,
    { provide: PROJECT_SCHEME_BUTTONS, useExisting: ProjectSchemeButtonsProvider },
    TaskStageChangedProjectSchemeHandler,
    TaskUpdatedProjectSchemeHandler,
    ProjectNodeDeletedProjectSchemeHandler,
    ProjectNodeUpdatedProjectSchemeHandler,
    ProjectUpdatedProjectSchemeHandler,
    ProjectStageChangedProjectSchemeHandler,
  ],
})
export class ProjectsModule {}
