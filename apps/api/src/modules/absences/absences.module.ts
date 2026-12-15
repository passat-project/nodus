import { Module, forwardRef } from '@nestjs/common';

import { ORG_STRUCTURE_READER } from '../../core/ports/org-structure.port.js';
import { OrgStructureProvider } from '../../core/ports/org-structure.provider.js';
import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { PortalSettingsPortsModule } from '../portal-settings/portal-settings-ports.module.js';
import { ViewsPortsModule } from '../views/views-ports.module.js';
import { AbsenceAccessService } from './absence-access.service.js';
import { AbsenceHistoryRepository } from './absence-history.repository.js';
import { AbsenceRequestsRepository } from './absence-requests.repository.js';
import { AbsencesApprovalService } from './absences-approval.service.js';
import { AbsencesQueryService } from './absences-query.service.js';
import { AbsencesRequestsService } from './absences-requests.service.js';
import { AbsencesSettingsService } from './absences-settings.service.js';
import { AbsencesController } from './absences.controller.js';
import { AbsencesRepository } from './absences.repository.js';
import { AbsencesService } from './absences.service.js';
import { AbsencesDashboardProvider } from './dashboard/absences-dashboard.provider.js';
import { AbsenceRemindersJob } from './reminders/absence-reminders.job.js';
import { AbsenceRemindersService } from './reminders/absence-reminders.service.js';

/**
 * Модуль «Отсутствия» (#1097, #1485, ADR-0057): график отсутствий, статусы
 * «кого сейчас нет», контур согласования заявок (роль «Кадровик», приоритетные
 * счётчики, настройки ТК РБ) и утренний BullMQ-планировщик напоминаний.
 * За фичефлагом `absences` (I10): выключенный модуль отвечает 404.
 * Сотрудников, оргструктуру, роли и настройки читает через порты (ADR-0012).
 */
@Module({
  imports: [forwardRef(() => ViewsPortsModule), PortalSettingsPortsModule],
  controllers: [AbsencesController],
  providers: [
    AbsencesRepository,
    AbsenceRequestsRepository,
    AbsenceHistoryRepository,
    AbsenceAccessService,
    AbsencesSettingsService,
    AbsencesQueryService,
    AbsencesApprovalService,
    AbsencesRequestsService,
    AbsencesService,
    AbsenceRemindersService,
    AbsenceRemindersJob,
    // BI-источник Главной «отсутствия сегодня» (#1201, ADR-0058).
    AbsencesDashboardProvider,
    { provide: USER_PROFILE_READER, useClass: UserProfileProvider },
    { provide: ORG_STRUCTURE_READER, useClass: OrgStructureProvider },
    { provide: ROLE_MEMBERSHIP_READER, useClass: RoleMembershipProvider },
  ],
})
export class AbsencesModule {}
