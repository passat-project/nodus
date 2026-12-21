import { Module } from '@nestjs/common';

import { ORG_STRUCTURE_READER } from '../../core/ports/org-structure.port.js';
import { OrgStructureProvider } from '../../core/ports/org-structure.provider.js';
import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { KbAccessRepository } from './kb-access.repository.js';
import { KbAccessService } from './kb-access.service.js';

/**
 * Лёгкое ядро расчёта прав модуля «База знаний» без HTTP-контроллеров (#1208).
 * Используется в `KbModule`, `KbPortsModule` (для `SearchModule`) и `@Global KbFileAccessModule`
 * без создания циклических зависимостей DI.
 */
@Module({
  imports: [ProjectsPortsModule],
  providers: [
    { provide: ROLE_MEMBERSHIP_READER, useClass: RoleMembershipProvider },
    { provide: ORG_STRUCTURE_READER, useClass: OrgStructureProvider },
    KbAccessRepository,
    KbAccessService,
  ],
  exports: [
    ProjectsPortsModule,
    ROLE_MEMBERSHIP_READER,
    ORG_STRUCTURE_READER,
    KbAccessRepository,
    KbAccessService,
  ],
})
export class KbAccessCoreModule {}
