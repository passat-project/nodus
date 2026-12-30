import { Module, forwardRef } from '@nestjs/common';

import { ORG_STRUCTURE_READER } from '../../core/ports/org-structure.port.js';
import { OrgStructureProvider } from '../../core/ports/org-structure.provider.js';
import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { AbsencesPortsModule } from '../absences/absences-ports.module.js';
import { ChatMeetingPortsModule } from '../chat/ports/meeting-chat-ports.module.js';
import { CustomFieldsPortsModule } from '../custom-fields/custom-fields-ports.module.js';
import { TasksPortsModule } from '../tasks/tasks-ports.module.js';
import { ViewsPortsModule } from '../views/views-ports.module.js';
import { BookingAvailabilityService } from './bookings/booking-availability.service.js';
import { BookingPresenterService } from './bookings/booking-presenter.service.js';
import { ResourceBookingActionsService } from './bookings/resource-booking-actions.service.js';
import { ResourceBookingUpdateService } from './bookings/resource-booking-update.service.js';
import { ResourceBookingsController } from './bookings/resource-bookings.controller.js';
import { ResourceBookingsRepository } from './bookings/resource-bookings.repository.js';
import { ResourceBookingsService } from './bookings/resource-bookings.service.js';
import { CalendarAccessService } from './calendar-access.service.js';
import { CalendarPortsModule } from './calendar-ports.module.js';
import { CalendarCountersRepository } from './counters/calendar-counters.repository.js';
import { CalendarCountersService } from './counters/calendar-counters.service.js';
import { CalendarDashboardProvider } from './dashboard/calendar-dashboard.provider.js';
import { MeetingConversationDeletedHandler } from './events/meeting-conversation-deleted.handler.js';
import { ResourceBookingFieldDeletedHandler } from './events/resource-booking-field-deleted.handler.js';
import { AvailabilityService } from './meetings/availability.service.js';
import { MeetingResourcesSyncService } from './meetings/meeting-resources-sync.service.js';
import { MeetingUpdateService } from './meetings/meeting-update.service.js';
import { MeetingsController } from './meetings/meetings.controller.js';
import { MeetingsQueryService } from './meetings/meetings-query.service.js';
import { MeetingsRepository } from './meetings/meetings.repository.js';
import { MeetingsService } from './meetings/meetings.service.js';
import { CalendarRemindersQueue } from './reminders/calendar-reminders.queue.js';
import { CalendarRemindersRepository } from './reminders/calendar-reminders.repository.js';
import { CalendarRemindersService } from './reminders/calendar-reminders.service.js';
import { CalendarRemindersWorker } from './reminders/calendar-reminders.worker.js';
import { ResourceTypesController } from './resource-types/resource-types.controller.js';
import { ResourceTypesService } from './resource-types/resource-types.service.js';
import { ResourcesController } from './resources/resources.controller.js';
import { ResourcesRepository } from './resources/resources.repository.js';
import { ResourcesService } from './resources/resources.service.js';
import { WorkCalendarController } from './work-calendar/work-calendar.controller.js';
import { WorkCalendarService } from './work-calendar/work-calendar.service.js';

/**
 * Модуль «Календарь и ресурсы компании» (#470, эпик #475, ADR-0067).
 * Порядок контроллеров критичен: `ResourceTypesController` (`resources/types`)
 * и `ResourceBookingsController` (`resources/availability`, `resources/bookings*`)
 * регистрируются до `ResourcesController` (`resources/:id`), чтобы статические
 * сегменты маршрутизатора Fastify матчились первыми.
 */
@Module({
  imports: [
    CalendarPortsModule,
    AbsencesPortsModule,
    TasksPortsModule,
    ChatMeetingPortsModule,
    forwardRef(() => CustomFieldsPortsModule),
    forwardRef(() => ViewsPortsModule),
  ],
  controllers: [
    WorkCalendarController,
    MeetingsController,
    ResourceTypesController,
    ResourceBookingsController,
    ResourcesController,
  ],
  providers: [
    RoleMembershipProvider,
    { provide: ROLE_MEMBERSHIP_READER, useExisting: RoleMembershipProvider },
    OrgStructureProvider,
    { provide: ORG_STRUCTURE_READER, useExisting: OrgStructureProvider },
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useExisting: UserProfileProvider },
    CalendarAccessService,
    ResourceTypesService,
    ResourcesRepository,
    ResourcesService,
    ResourceBookingsRepository,
    BookingPresenterService,
    BookingAvailabilityService,
    ResourceBookingsService,
    ResourceBookingUpdateService,
    ResourceBookingActionsService,
    MeetingConversationDeletedHandler,
    ResourceBookingFieldDeletedHandler,
    CalendarRemindersRepository,
    CalendarRemindersService,
    CalendarRemindersQueue,
    CalendarRemindersWorker,
    MeetingsRepository,
    MeetingResourcesSyncService,
    MeetingsQueryService,
    AvailabilityService,
    MeetingUpdateService,
    MeetingsService,
    CalendarCountersRepository,
    CalendarCountersService,
    CalendarDashboardProvider,
    WorkCalendarService,
  ],
  exports: [CalendarPortsModule],
})
export class CalendarModule {}
