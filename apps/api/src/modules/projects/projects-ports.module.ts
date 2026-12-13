import { Module, forwardRef } from '@nestjs/common';

import { AbsencesPortsModule } from '../absences/absences-ports.module.js';
import { CustomFieldsPortsModule } from '../custom-fields/custom-fields-ports.module.js';
import { RegistriesPortsModule } from '../registries/registries-ports.module.js';
import { TasksPortsModule } from '../tasks/tasks-ports.module.js';
import { WorkflowsPortsModule } from '../workflows/workflows-ports.module.js';
import { ORG_STRUCTURE_READER } from '../../core/ports/org-structure.port.js';
import { OrgStructureProvider } from '../../core/ports/org-structure.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { FolderIndicatorHydratorService } from './indicators/folder-indicator-hydrator.service.js';
import { ProjectRoleResolverService } from './roles/project-role-resolver.service.js';
import { ProjectSchemeUsageService } from './scheme/project-scheme-usage.service.js';

import { FOLDER_LIST_EXPORT_SOURCE } from '../views/list-export-source.port.js';
import { FolderListExportSource } from './ports/folder-list-export-source.provider.js';
import { ProjectFoldersRepository } from './project-folders.repository.js';
import { NodeKindsRepository } from './project-node-kinds.repository.js';
import { ProjectGroupsRepository } from './project-groups.repository.js';
import { ProjectParticipantsRepository } from './project-participants.repository.js';
import { ProjectNodesRepository } from './project-nodes.repository.js';
import { ProjectTypesRepository } from './project-types.repository.js';
import { ProjectsRepository } from './projects.repository.js';
import { FieldBindingFormCleanerProvider } from './ports/field-binding-form-cleaner.provider.js';
import { FIELD_BINDING_FORM_CLEANER } from './ports/field-binding-form-cleaner.port.js';
import { ProjectFieldUsageProvider } from './ports/project-field-usage.provider.js';
import { PROJECT_FIELD_USAGE_READER } from './ports/project-field-usage.port.js';
import { ProjectReaderProvider } from './ports/project-reader.provider.js';
import { ProjectChatReaderProvider } from './ports/project-chat-reader.provider.js';
import { ProjectSearchSourceProvider } from './ports/project-search-source.provider.js';
import { ProjectNodeSearchSourceProvider } from './ports/project-node-search-source.provider.js';
import { ProjectNumberHostProvider } from './ports/number-host.provider.js';
import { PROJECT_CHAT_READER, PROJECT_READER } from './ports/project-reader.port.js';
import { NodeRefReaderProvider } from './ports/node-ref-reader.provider.js';
import { NODE_REF_READER } from './ports/node-ref-reader.port.js';
import { NodeKindCatalogSeederProvider } from './ports/node-kind-catalog-seeder.provider.js';
import { NODE_KIND_CATALOG_SEEDER } from './ports/node-kind-catalog-seeder.port.js';
import { ProjectTypeCatalogSeederProvider } from './ports/project-type-catalog-seeder.provider.js';
import { PROJECT_TYPE_CATALOG_SEEDER } from './ports/project-type-catalog-seeder.port.js';
import { ProjectFormulaValuesProvider } from './ports/project-formula-values.provider.js';
import { PROJECT_FORMULA_VALUES } from './ports/project-formula-values.port.js';
import { FieldBindingTargetsProvider } from './ports/field-binding-targets.provider.js';
import { FIELD_BINDING_TARGET_READER } from './ports/field-binding-targets.port.js';
import { PROJECT_TYPE_TAB_CLEANER } from '../../core/ports/project-type-tab-cleaner.port.js';
import { ProjectTypeTabCleanerProvider } from './ports/project-type-tab-cleaner.provider.js';
import {
  DirectoryRoleAccessScopeHandler,
  DirectoryUserUpdatedScopeHandler,
  ProjectCreatedScopeHandler,
  ProjectParticipantsScopeHandler,
  ProjectRosterSyncedScopeHandler,
  ProjectUpdatedScopeHandler,
  ProjectScopeInvalidateRunner,
} from './ports/scope-invalidation.handler.js';

/**
 * Порты проектов (ADR-0012): тонкий модуль экспорта read-портов и
 * write-порта уборки формы места (#646) чужим модулям-потребителям (#52 Р11 —
 * задачи, корреспонденция, custom-fields, chat). Единственная допустимая форма межмодульного
 * импорта; доменные сервисы и контроллеры наружу не экспортируются.
 */
@Module({
  // Реестр атрибутов (источники выгрузки папок, #435): цикл с custom-fields
  // разорван forwardRef (там — ProjectsPortsModule).
  imports: [
    AbsencesPortsModule,
    forwardRef(() => CustomFieldsPortsModule),
    forwardRef(() => RegistriesPortsModule),
    forwardRef(() => TasksPortsModule),
    forwardRef(() => WorkflowsPortsModule),
  ],
  providers: [
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useClass: UserProfileProvider },
    OrgStructureProvider,
    { provide: ORG_STRUCTURE_READER, useClass: OrgStructureProvider },
    FolderIndicatorHydratorService,
    ProjectRoleResolverService,
    ProjectSchemeUsageService,
    ProjectsRepository,
    ProjectGroupsRepository,
    ProjectParticipantsRepository,
    ProjectNodesRepository,
    NodeKindsRepository,
    ProjectTypesRepository,
    // Ext-список и выгрузка папок проекта (#435).
    ProjectFoldersRepository,
    FolderListExportSource,
    { provide: FOLDER_LIST_EXPORT_SOURCE, useExisting: FolderListExportSource },
    ProjectReaderProvider,
    { provide: PROJECT_READER, useExisting: ProjectReaderProvider },
    // Источник поисковой проекции «проект» (#952): маркер searchSourceType,
    // шифр — тот же эффективный путь, что журнал (формулы типа).
    ProjectSearchSourceProvider,
    // Источник поисковой проекции «папка структуры проекта» (#1395).
    ProjectNodeSearchSourceProvider,
    // Носители номеров «проект» и «папка» (#630): DiscoveryService.
    ProjectNumberHostProvider,
    ProjectChatReaderProvider,
    { provide: PROJECT_CHAT_READER, useExisting: ProjectChatReaderProvider },
    // Использование атрибутов в проектах и папках (#556, Р11): окно
    // удаления атрибута и виды папок в форме.
    ProjectFieldUsageProvider,
    { provide: PROJECT_FIELD_USAGE_READER, useExisting: ProjectFieldUsageProvider },
    // Ссылки на папки и цели привязок атрибутов (Р3/Р5 #631).
    NodeRefReaderProvider,
    { provide: NODE_REF_READER, useExisting: NodeRefReaderProvider },
    // Засев конфигурации системных видов папок из каталога (ADR-0021, #557).
    NodeKindCatalogSeederProvider,
    { provide: NODE_KIND_CATALOG_SEEDER, useExisting: NodeKindCatalogSeederProvider },
    // Засев конфигурации системных типов проектов из каталога (ADR-0021, #638).
    ProjectTypeCatalogSeederProvider,
    { provide: PROJECT_TYPE_CATALOG_SEEDER, useExisting: ProjectTypeCatalogSeederProvider },
    // Проекты и папки как источники формул (#632, Р6/Р7): значения,
    // системные поля, срез папок — только через порт (I3).
    ProjectFormulaValuesProvider,
    { provide: PROJECT_FORMULA_VALUES, useExisting: ProjectFormulaValuesProvider },
    FieldBindingTargetsProvider,
    { provide: FIELD_BINDING_TARGET_READER, useExisting: FieldBindingTargetsProvider },
    // Снятие слота формы места при unbind атрибута (#646).
    FieldBindingFormCleanerProvider,
    { provide: FIELD_BINDING_FORM_CLEANER, useExisting: FieldBindingFormCleanerProvider },
    // Проверка и чистка закреплённых вкладок отчётов в типах проектов (#1466).
    ProjectTypeTabCleanerProvider,
    { provide: PROJECT_TYPE_TAB_CLEANER, useExisting: ProjectTypeTabCleanerProvider },
    // Сброс кэша множеств видимости по событиям проектов и прав сотрудников (Р3, SEC-18).
    ProjectScopeInvalidateRunner,
    ProjectCreatedScopeHandler,
    ProjectUpdatedScopeHandler,
    ProjectParticipantsScopeHandler,
    ProjectRosterSyncedScopeHandler,
    DirectoryRoleAccessScopeHandler,
    DirectoryUserUpdatedScopeHandler,
  ],
  exports: [
    FOLDER_LIST_EXPORT_SOURCE,
    PROJECT_READER,
    PROJECT_CHAT_READER,
    PROJECT_FIELD_USAGE_READER,
    NODE_REF_READER,
    NODE_KIND_CATALOG_SEEDER,
    PROJECT_TYPE_CATALOG_SEEDER,
    FIELD_BINDING_TARGET_READER,
    FIELD_BINDING_FORM_CLEANER,
    PROJECT_TYPE_TAB_CLEANER,
    PROJECT_FORMULA_VALUES,
  ],
})
export class ProjectsPortsModule {}
