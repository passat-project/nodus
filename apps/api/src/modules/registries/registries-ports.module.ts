import { Module, forwardRef } from '@nestjs/common';

import { ORG_STRUCTURE_READER } from '../../core/ports/org-structure.port.js';
import { OrgStructureProvider } from '../../core/ports/org-structure.provider.js';
import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { CorrespondencePortsModule } from '../correspondence/correspondence-ports.module.js';
import { CustomFieldsPortsModule } from '../custom-fields/custom-fields-ports.module.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { TasksPortsModule } from '../tasks/tasks-ports.module.js';
import { REGISTRY_LIST_EXPORT_SOURCE } from '../views/list-export-source.port.js';
import { REGISTRY_FORMULA_VALUES } from './ports/registry-formula-values.port.js';
import { REGISTRY_READER } from './ports/registry-reader.port.js';
import { REGISTRY_STEP_WRITER } from './ports/registry-step-writer.port.js';
import { RegistryFormulaValuesProvider } from './providers/registry-formula-values.provider.js';
import { RegistryListExportSourceProvider } from './providers/registry-list-export-source.provider.js';
import { RegistryReaderProvider } from './providers/registry-reader.provider.js';
import { RegistryStepWriterProvider } from './providers/registry-step-writer.provider.js';
import { RegistriesRepository } from './registries.repository.js';
import { RegistryAccessService } from './registry-access.service.js';
import { RegistryRowsHydrator } from './registry-rows-hydrator.js';
import { RegistryRowsRepository } from './registry-rows.repository.js';

/**
 * Порты модуля `registries` для чужих модулей (ADR-0012, #636):
 * `REGISTRY_READER`, `REGISTRY_FORMULA_VALUES`, `REGISTRY_STEP_WRITER`,
 * `REGISTRY_LIST_EXPORT_SOURCE`.
 */
@Module({
  imports: [
    forwardRef(() => CorrespondencePortsModule),
    forwardRef(() => CustomFieldsPortsModule),
    forwardRef(() => ProjectsPortsModule),
    forwardRef(() => TasksPortsModule),
  ],
  providers: [
    RoleMembershipProvider,
    { provide: ROLE_MEMBERSHIP_READER, useExisting: RoleMembershipProvider },
    OrgStructureProvider,
    { provide: ORG_STRUCTURE_READER, useExisting: OrgStructureProvider },
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useExisting: UserProfileProvider },
    RegistriesRepository,
    RegistryRowsRepository,
    RegistryAccessService,
    RegistryRowsHydrator,
    RegistryReaderProvider,
    { provide: REGISTRY_READER, useExisting: RegistryReaderProvider },
    RegistryFormulaValuesProvider,
    { provide: REGISTRY_FORMULA_VALUES, useExisting: RegistryFormulaValuesProvider },
    RegistryStepWriterProvider,
    { provide: REGISTRY_STEP_WRITER, useExisting: RegistryStepWriterProvider },
    RegistryListExportSourceProvider,
    { provide: REGISTRY_LIST_EXPORT_SOURCE, useExisting: RegistryListExportSourceProvider },
  ],
  exports: [
    REGISTRY_READER,
    REGISTRY_FORMULA_VALUES,
    REGISTRY_STEP_WRITER,
    REGISTRY_LIST_EXPORT_SOURCE,
    RegistriesRepository,
    RegistryRowsRepository,
    RegistryAccessService,
    RegistryRowsHydrator,
  ],
})
export class RegistriesPortsModule {}
