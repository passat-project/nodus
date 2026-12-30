import { Module } from '@nestjs/common';

import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { CalendarPortsModule } from '../calendar/calendar-ports.module.js';
import { ChatPortsModule } from '../chat/chat-ports.module.js';
import { CorrespondencePortsModule } from '../correspondence/correspondence-ports.module.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { TasksPortsModule } from '../tasks/tasks-ports.module.js';
import { DispatchBatchWebPushHandler } from './events/dispatch-batch-web-push.handler.js';
import { DispatchHandler } from './events/dispatch.handler.js';
import { ChatConversationDeletedNotifyHandler } from './events/chat-conversation-deleted.handler.js';
import { ChatMemberRemovedNotifyHandler } from './events/chat-member-removed.handler.js';
import { LetterDeletedNotifyHandler } from './events/letter-deleted.handler.js';
import {
  LetterAccessLostWriter,
  LetterParticipantsAccessLostHandler,
  LetterRoleAccessLostHandler,
  LetterStageChangedAccessLostHandler,
  LetterUpdatedAccessLostHandler,
} from './events/letter-access-lost.handler.js';
import { MessageDeletedHandler } from './events/message-deleted.handler.js';
import { TaskDeletedNotifyHandler } from './events/task-deleted.handler.js';
import {
  TaskAccessLostWriter,
  TaskAssigneeAccessLostHandler,
  TaskParticipantsAccessLostHandler,
  TaskStageChangedAccessLostHandler,
  TaskStatusChangedAccessLostHandler,
  TaskUpdatedAccessLostHandler,
} from './events/task-access-lost.handler.js';
import { ProjectStageNotifyHandler } from './events/project-events.handler.js';
import {
  ProjectAccessLostWriter,
  ProjectParticipantsAccessLostHandler,
  ProjectRoleAccessLostHandler,
  ProjectRosterSyncedAccessLostHandler,
  ProjectUpdatedAccessLostHandler,
} from './events/project-access-lost.handler.js';
import { MessageEditedHandler } from './events/message-edited.handler.js';
import { MessageReadHandler } from './events/message-read.handler.js';
import { MessageSentHandler } from './events/message-sent.handler.js';
import { ReactionAddedHandler } from './events/reaction-added.handler.js';
import {
  MentionsReadHandler,
  ReactionRemovedHandler,
  ReactionsReadHandler,
} from './events/reaction-lifecycle.handlers.js';
import {
  LetterLifecycleNotifyHandler,
  LetterNotificationWriter,
} from './events/letter-events.handler.js';
import {
  LetterArrivedNotifyHandler,
  LetterSendFailedNotifyHandler,
  MailNotificationWriter,
  MailSyncFailedNotifyHandler,
} from './events/mail-events.handler.js';
import {
  TaskAssignedNotifyHandler,
  TaskCreatedNotifyHandler,
  TaskDeadlineSoonNotifyHandler,
  TaskDeletedRecordNotifyHandler,
  TaskNotificationWriter,
  TaskOverdueNotifyHandler,
  TaskParticipantsNotifyHandler,
  TaskPressRequestedNotifyHandler,
  TaskPressReturnedNotifyHandler,
  TaskPressBlockedNotifyHandler,
  TaskStageNotifyHandler,
  TaskUpdatedNotifyHandler,
} from './events/task-events.handler.js';
import { CalendarAccessLostHandler } from './events/calendar-access-lost.handler.js';
import { CalendarNotificationsHandler } from './events/calendar-notifications.handler.js';
import { AbsenceNotificationsHandler } from './events/absence-notifications.handler.js';
import { FileStorageNoticeHandler } from './events/file-storage-notice.handler.js';
import { ResourceBookingNotificationsHandler } from './events/resource-booking-notifications.handler.js';
import { WorkflowStepNoticeHandler } from './events/workflow-step-notice.handler.js';
import { WorkflowRuleDisabledHandler } from './events/workflow-rule-disabled.handler.js';
import { CustomSoundService } from './custom-sound.service.js';
import { NotificationsAccessRepository } from './notifications-access.repository.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsDeactivationRepository } from './notifications-deactivation.repository.js';
import { NotificationsReactionsRepository } from './notifications-reactions.repository.js';
import { NotificationsRepository } from './notifications.repository.js';
import { NotificationsService } from './notifications.service.js';
import { BackgroundRetentionJob } from './retention.job.js';
import { UrgentRepeatQueue } from './urgent-repeat.queue.js';
import { UrgentRepeatWorker } from './urgent-repeat.worker.js';
import {
  PushRevokeOnDeactivatedHandler,
  PushRevokeOnEmailChangedHandler,
  PushRevokeOnPasswordChangedHandler,
  PushRevokeOnPasswordResetHandler,
  PushRevokeOnSessionRevokedHandler,
  PushRevokeOnSessionsRevokedHandler,
} from './events/push-revoke.handler.js';
import { UserDeactivatedUrgentRepeatHandler } from './events/user-deactivated-urgent-repeat.handler.js';
import { WebPushController } from './web-push.controller.js';
import { WebPushPrivacyService } from './web-push-privacy.service.js';
import { WebPushQueue } from './web-push.queue.js';
import { WebPushRepository } from './web-push.repository.js';
import { WebPushService } from './web-push.service.js';
import { WebPushWorker } from './web-push.worker.js';

/**
 * Модуль notifications (#100, ADR-0016; приоритеты — ADR-0017): журнал
 * уведомлений — истина; абстрактные приоритеты urgent/high/medium/low
 * (маппинг kind → priority — таблица в priority-resolver); ознакомление для
 * срочного. Связность — только события (I3: подписчики chat.* и task.*, эмиттер
 * notification.*) и read-порты (ADR-0012): членство чата (ChatPortsModule),
 * состав задачи (TasksPortsModule, #311).
 * Флаг `notifications` (I10): off → хендлеры тихие, эндпоинты NOT_FOUND,
 * чат жив.
 */
@Module({
  imports: [
    CalendarPortsModule,
    ChatPortsModule,
    TasksPortsModule,
    CorrespondencePortsModule,
    ProjectsPortsModule,
  ],
  controllers: [NotificationsController, WebPushController],
  providers: [
    // Профили сотрудников: read-порт ADR-0012 (users — core-shared); провайдер
    // объявляется каждым модулем-потребителем (прецедент ChatModule).
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useClass: UserProfileProvider },
    // Держатели correspondence.register — получатели почтовых уведомлений
    // (#56, Р8): биндинг в модуле-потребителе (ADR-0012).
    RoleMembershipProvider,
    { provide: ROLE_MEMBERSHIP_READER, useClass: RoleMembershipProvider },
    NotificationsRepository,
    NotificationsReactionsRepository,
    NotificationsDeactivationRepository,
    NotificationsAccessRepository,
    CustomSoundService,
    NotificationsService,
    WebPushRepository,
    WebPushPrivacyService,
    WebPushService,
    WebPushQueue,
    WebPushWorker,
    PushRevokeOnDeactivatedHandler,
    PushRevokeOnSessionsRevokedHandler,
    PushRevokeOnSessionRevokedHandler,
    PushRevokeOnPasswordResetHandler,
    PushRevokeOnPasswordChangedHandler,
    PushRevokeOnEmailChangedHandler,
    MessageSentHandler,
    MessageEditedHandler,
    MessageDeletedHandler,
    // Беседа удалена администратором (#1688): чистим её уведомления у всех участников.
    ChatConversationDeletedNotifyHandler,
    // Исключён из беседы (AUD-011): её уведомления у выбывшего удаляются.
    ChatMemberRemovedNotifyHandler,
    // Письмо удалено (AUD-011) или потерян доступ к письму: чистим уведомления письма.
    LetterDeletedNotifyHandler,
    LetterAccessLostWriter,
    LetterUpdatedAccessLostHandler,
    LetterStageChangedAccessLostHandler,
    LetterParticipantsAccessLostHandler,
    LetterRoleAccessLostHandler,
    MailNotificationWriter,
    LetterNotificationWriter,
    LetterLifecycleNotifyHandler,
    LetterArrivedNotifyHandler,
    MailSyncFailedNotifyHandler,
    LetterSendFailedNotifyHandler,
    TaskDeletedNotifyHandler,
    MessageReadHandler,
    ReactionAddedHandler,
    ReactionRemovedHandler,
    ReactionsReadHandler,
    MentionsReadHandler,
    DispatchHandler,
    DispatchBatchWebPushHandler,
    // Задачи (#37): назначение/выполнение/возврат/просрочка — по событиям task.*.
    TaskNotificationWriter,
    TaskCreatedNotifyHandler,
    TaskUpdatedNotifyHandler,
    TaskAssignedNotifyHandler,
    TaskParticipantsNotifyHandler,
    TaskStageNotifyHandler,
    TaskDeadlineSoonNotifyHandler,
    TaskOverdueNotifyHandler,
    TaskPressRequestedNotifyHandler,
    TaskPressReturnedNotifyHandler,
    TaskPressBlockedNotifyHandler,
    // Удаление задачи (#1545): после TaskDeletedNotifyHandler (выше) —
    // purge старых строк источника должен идти ДО записи свежих.
    TaskDeletedRecordNotifyHandler,
    // Проекты (#1416): ручная кнопка руководства, автосмена стадии и очистка
    // уведомлений секретного проекта при исключении участника (AUD-011).
    ProjectStageNotifyHandler,
    ProjectAccessLostWriter,
    ProjectParticipantsAccessLostHandler,
    ProjectRosterSyncedAccessLostHandler,
    ProjectUpdatedAccessLostHandler,
    ProjectRoleAccessLostHandler,
    // Шаг «Уведомить» кнопки или правила (#634): workflow.step_notice →
    // журнал уведомлений по записи (kind='step_notice').
    WorkflowStepNoticeHandler,
    // Автоотключение правила (#448): workflow.rule_disabled → уведомление
    // владельцу правила (kind='rule_disabled', источник — маршрут).
    WorkflowRuleDisabledHandler,
    // Уведомление от администратора хранилища (#1238): file.storage_notice.
    FileStorageNoticeHandler,
    // Уведомления о бронировании ресурсов (#470): resource.booking_*.
    ResourceBookingNotificationsHandler,
    // Уведомления о встречах календаря (#471) и их очистка при потере доступа (#1918): calendar.*.
    CalendarNotificationsHandler,
    CalendarAccessLostHandler,
    // Уведомления о заявках и напоминаниях об отсутствиях (#1485): absence.*.
    AbsenceNotificationsHandler,
    // Снят с задачи, задача перенесена в закрытый проект или закрыта (#311, #1710, #1794).
    TaskAccessLostWriter,
    TaskParticipantsAccessLostHandler,
    TaskAssigneeAccessLostHandler,
    TaskUpdatedAccessLostHandler,
    TaskStageChangedAccessLostHandler,
    TaskStatusChangedAccessLostHandler,
    UrgentRepeatQueue,
    UrgentRepeatWorker,
    UserDeactivatedUrgentRepeatHandler,
    BackgroundRetentionJob,
  ],
})
export class NotificationsModule {}
