import { Module, forwardRef } from '@nestjs/common';

import { ORG_STRUCTURE_READER } from '../../core/ports/org-structure.port.js';
import { OrgStructureProvider } from '../../core/ports/org-structure.provider.js';
import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { CustomFieldsPortsModule } from '../custom-fields/custom-fields-ports.module.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { ViewsPortsModule } from '../views/views-ports.module.js';
import { DepartmentsController } from './departments.controller.js';
import { DepartmentsRepository } from './departments.repository.js';
import { DepartmentsService } from './departments.service.js';
import { EmployeeFieldValuesCleanupHandler } from './events/employee-field-values-cleanup.handler.js';
import { PasswordResetTokensRevocationHandler } from './events/password-reset-tokens-revocation.handler.js';
import { InvitationExpiryJob } from './invitation-expiry.job.js';
import { InvitationAcceptService } from './invitation-accept.service.js';
import { InvitationThrottleService } from './invitation-throttle.service.js';
import { InvitationsController } from './invitations.controller.js';
import { InvitationsRepository } from './invitations.repository.js';
import { InvitationsService } from './invitations.service.js';
import { PasswordResetRequestService } from './password-reset-request.service.js';
import { PasswordResetThrottleService } from './password-reset-throttle.service.js';
import { ManagerDerivationRepository } from './manager-derivation.repository.js';
import { ManagerDerivationService } from './manager-derivation.service.js';
import { PositionsController } from './positions.controller.js';
import { PositionsRepository } from './positions.repository.js';
import { PositionsService } from './positions.service.js';
import { PublicInvitationsController } from './public-invitations.controller.js';
import { ReferenceGuard } from './reference-guard.service.js';
import { RoleAssignmentGuard } from './role-assignment-guard.service.js';
import { RoleAudienceRepository } from './role-audience.repository.js';
import { RoleMembersService } from './role-members.service.js';
import { RolesController } from './roles.controller.js';
import { RolesRepository } from './roles.repository.js';
import { RolesService } from './roles.service.js';
import { UsersController } from './users.controller.js';
import { UsersRepository } from './users.repository.js';
import { EmployeeSearchSourceProvider } from './users-search-source.provider.js';
import { DirectoryDashboardProvider } from './dashboard/directory-dashboard.provider.js';
import { DirectoryStorageUsageContributor } from './storage-usage.provider.js';
import { UsersService } from './users.service.js';

/**
 * Модуль directory (ядро): пользователи, отделы (дерево, оба kind),
 * должности, роли. Провайдеры не экспортируются — другие модули
 * интегрируются событиями `directory.user.*` и `@nodus/contracts` (I3/I6).
 */
@Module({
  imports: [
    CustomFieldsPortsModule,
    forwardRef(() => ProjectsPortsModule),
    forwardRef(() => ViewsPortsModule),
  ],
  controllers: [
    UsersController,
    DepartmentsController,
    PositionsController,
    RolesController,
    InvitationsController,
    PublicInvitationsController,
  ],
  providers: [
    UsersService,
    UsersRepository,
    InvitationsService,
    InvitationsRepository,
    InvitationAcceptService,
    InvitationThrottleService,
    PasswordResetRequestService,
    PasswordResetThrottleService,
    InvitationExpiryJob,
    // Источник поисковой проекции «сотрудник» (#952): маркер
    // searchSourceType, сбор — DiscoveryService ядра search.
    EmployeeSearchSourceProvider,
    // BI-источник Главной «сотрудники и дни рождения» (#1201, ADR-0058).
    DirectoryDashboardProvider,
    // Контрибьютор принадлежности аватаров сотрудников для «Хранилища» (#1238).
    DirectoryStorageUsageContributor,
    // Уборка значений атрибутов сотрудников (#814): событие удаления
    // определения от custom-fields, колонка users.custom_fields — здесь (I3).
    EmployeeFieldValuesCleanupHandler,
    PasswordResetTokensRevocationHandler,
    DepartmentsService,
    DepartmentsRepository,
    ManagerDerivationService,
    ManagerDerivationRepository,
    PositionsService,
    PositionsRepository,
    RolesService,
    RoleMembersService,
    RoleAssignmentGuard,
    ReferenceGuard,
    RolesRepository,
    RoleAudienceRepository,
    // bind-правило #490 считает добавленные роли портом; биндинг токена —
    // в модуле-потребителе (ADR-0012, как в workflows-ports.module).
    { provide: ROLE_MEMBERSHIP_READER, useClass: RoleMembershipProvider },
    // «Кто я» (#919): подчинённые и руководитель — тот же порт оргструктуры,
    // что у видимости задач; directory — владелец данных, биндинг здесь.
    { provide: ORG_STRUCTURE_READER, useClass: OrgStructureProvider },
  ],
})
export class DirectoryModule {}
