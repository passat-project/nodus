import { Module, forwardRef } from '@nestjs/common';

import { ORG_STRUCTURE_READER } from '../../core/ports/org-structure.port.js';
import { OrgStructureProvider } from '../../core/ports/org-structure.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { ViewsPortsModule } from '../views/views-ports.module.js';
import { AbsenceAccessService } from './absence-access.service.js';
import { AbsencesQueryService } from './absences-query.service.js';
import { AbsencesController } from './absences.controller.js';
import { AbsenceHistoryRepository } from './absence-history.repository.js';
import { AbsencesRepository } from './absences.repository.js';
import { AbsencesService } from './absences.service.js';
import { AbsencesDashboardProvider } from './dashboard/absences-dashboard.provider.js';

/**
 * Модуль «Отсутствия» (#1097, ADR-0057): график отсутствий сотрудников и
 * статусы «кого сейчас нет» для всего портала. За фичефлагом `absences`
 * (I10): выключенный модуль отвечает 404 как несуществующий. Сотрудников и
 * оргструктуру читает через порты core (ADR-0012), чужих таблиц не трогает.
 */
@Module({
  imports: [forwardRef(() => ViewsPortsModule)],
  controllers: [AbsencesController],
  providers: [
    AbsencesRepository,
    AbsenceHistoryRepository,
    AbsenceAccessService,
    AbsencesQueryService,
    AbsencesService,
    // BI-источник Главной «отсутствия сегодня» (#1201, ADR-0058).
    AbsencesDashboardProvider,
    { provide: USER_PROFILE_READER, useClass: UserProfileProvider },
    { provide: ORG_STRUCTURE_READER, useClass: OrgStructureProvider },
  ],
})
export class AbsencesModule {}
