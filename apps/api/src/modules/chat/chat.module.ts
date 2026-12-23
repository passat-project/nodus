import { Module } from '@nestjs/common';

import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { ConversationDeleteController } from './conversations/conversation-delete.controller.js';
import { ConversationDeleteService } from './conversations/conversation-delete.service.js';
import { ConversationItemMapper } from './conversations/conversation-item.mapper.js';
import { ConversationMembersController } from './conversations/conversation-members.controller.js';
import { ConversationMembersService } from './conversations/conversation-members.service.js';
import { ConversationsController } from './conversations/conversations.controller.js';
import { ConversationsRepository } from './conversations/conversations.repository.js';
import { ConversationsWriteRepository } from './conversations/conversations-write.repository.js';
import { ConversationMembersRepository } from './conversations/conversation-members.repository.js';
import { ConversationDraftsRepository } from './conversations/conversation-drafts.repository.js';
import { ConversationsService } from './conversations/conversations.service.js';
import { AttachmentsController } from './messages/attachments.controller.js';
import { AttachmentsRepository } from './messages/attachments.repository.js';
import { AttachmentsService } from './messages/attachments.service.js';
import { MessageActionsController } from './messages/message-actions.controller.js';
import { MessageActionsService } from './messages/message-actions.service.js';
import { MessagePinsService } from './messages/message-pins.service.js';
import { MessageReactionsService } from './messages/message-reactions.service.js';
import { ThreadWatchService } from './messages/thread-watch.service.js';
import { MessageDtoMapper } from './messages/message-dto.mapper.js';
import { MessagePinsRepository } from './messages/message-pins.repository.js';
import { MessagesController } from './messages/messages.controller.js';
import { MessagesRepository } from './messages/messages.repository.js';
import { MessagesWriteRepository } from './messages/messages-write.repository.js';
import { MessagesLifecycleRepository } from './messages/messages-lifecycle.repository.js';
import { MessagesReadStateRepository } from './messages/messages-read-state.repository.js';
import { MessagesReactionsRepository } from './messages/messages-reactions.repository.js';
import { MessagesDeleteService } from './messages/messages-delete.service.js';
import { MessagesService } from './messages/messages.service.js';
import { MessageSearchSourceProvider } from './search/message-search-source.provider.js';
import { ChatDashboardProvider } from './dashboard/chat-dashboard.provider.js';
import { ThreadParticipantsRepository } from './messages/thread-participants.repository.js';
import { ThreadReadsRepository } from './messages/thread-reads.repository.js';
import { ThumbnailQueue } from './messages/thumbnail.queue.js';
import { ThumbnailService } from './messages/thumbnail.service.js';
import { ThumbnailWorker } from './messages/thumbnail.worker.js';
import { UrgentPolicyController } from './messages/urgent-policy.controller.js';
import { UrgentPolicyReader } from './messages/urgent-policy.reader.js';
import { SttVoiceTranscriber } from './voice/stt-voice-transcriber.js';
import { VoiceListenRepository } from './voice/voice-listen.repository.js';
import { VoiceListenService } from './voice/voice-listen.service.js';
import { VoiceProbeService } from './voice/voice-probe.service.js';
import { VoiceTranscribeOnSentHandler } from './voice/voice-transcribe.handler.js';
import { VoiceTranscribeQueue } from './voice/voice-transcribe.queue.js';
import { VoiceTranscribeRepository } from './voice/voice-transcribe.repository.js';
import { VoiceTranscribeService } from './voice/voice-transcribe.service.js';
import { VoiceTranscribeWorker } from './voice/voice-transcribe.worker.js';
import { VOICE_TRANSCRIBER } from './voice/voice-transcriber.port.js';
import { CHAT_EVENT_HANDLERS } from './events/chat-event-handlers.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { TasksPortsModule } from '../tasks/tasks-ports.module.js';
import { CorrespondencePortsModule } from '../correspondence/correspondence-ports.module.js';
import { WorkflowsPortsModule } from '../workflows/workflows-ports.module.js';
import { CalendarPortsModule } from '../calendar/calendar-ports.module.js';
import { LetterChatController } from './letter-chat/letter-chat.controller.js';
import { LETTER_CHAT_HANDLERS } from './letter-chat/letter-chat.handlers.js';
import { LetterChatRepository } from './letter-chat/letter-chat.repository.js';
import { LetterChatService } from './letter-chat/letter-chat.service.js';
import { LetterTransitionBlockHandler } from './letter-chat/letter-transition-block.handler.js';
import { LetterTransitionBlockService } from './letter-chat/letter-transition-block.service.js';
import { ProjectChatController } from './project-chat/project-chat.controller.js';
import { PROJECT_CHAT_HANDLERS } from './project-chat/project-chat.handlers.js';
import { ProjectChatRepository } from './project-chat/project-chat.repository.js';
import { ProjectChatService } from './project-chat/project-chat.service.js';
import { ProjectNodeChatController } from './project-node-chat/project-node-chat.controller.js';
import { ProjectNodeChatRepository } from './project-node-chat/project-node-chat.repository.js';
import { ProjectNodeChatService } from './project-node-chat/project-node-chat.service.js';
import { ProjectFeedRepository } from './project-space/project-feed.repository.js';
import { ProjectSpaceController } from './project-space/project-space.controller.js';
import { ProjectSpaceEntitiesRepository } from './project-space/project-space-entities.repository.js';
import { ProjectSpaceEntitiesService } from './project-space/project-space-entities.service.js';
import { ProjectSpaceRepository } from './project-space/project-space.repository.js';
import { ProjectSpaceService } from './project-space/project-space.service.js';
import { ProjectVaultRepository } from './project-space/project-vault.repository.js';
import { ProjectVaultService } from './project-space/project-vault.service.js';
import { TaskChatController } from './task-chat/task-chat.controller.js';
import {
  TaskAssignedChatHandler,
  TaskChatSyncRunner,
  TaskCompletedChatHandler,
  TaskCreatedChatHandler,
  TaskDeletedChatHandler,
  TaskParticipantsChatHandler,
  TaskStageChangedChatHandler,
  TaskStatusChangedChatHandler,
  TaskTypeChangedChatHandler,
  TaskUpdatedChatHandler,
} from './task-chat/task-chat.handlers.js';
import { TaskChatRepository } from './task-chat/task-chat.repository.js';
import { TaskChatService } from './task-chat/task-chat.service.js';
import { TaskDeciderFileAccess } from './access/task-decider-file-access.js';
import { TaskDeciderFileAccessRepository } from './file-access/task-decider-file-access.repository.js';
import { LetterChatConfidentialFileAccess } from './access/letter-chat-confidential-file-access.js';
import { ProjectChannelFileAccess } from './access/project-channel-file-access.js';
import { ProjectChatConfidentialFileAccess } from './access/project-chat-confidential-file-access.js';
import { TaskChatConfidentialFileAccess } from './access/task-chat-confidential-file-access.js';
import { LetterChatFileAccessRepository } from './file-access/letter-chat-file-access.repository.js';
import { TaskTransitionBlockHandler } from './task-chat/task-transition-block.handler.js';
import { TaskTransitionBlockService } from './task-chat/task-transition-block.service.js';
import { TaskActionBlockHandler } from './task-chat/task-action-block.handler.js';
import { TaskActionBlockService } from './task-chat/task-action-block.service.js';
import { WorkflowStepMessageHandler } from './task-chat/workflow-step-message.handler.js';
import { WorkflowStepMessageService } from './task-chat/workflow-step-message.service.js';
import {
  TaskPressReturnedBlockHandler,
  TaskPressSubmittedBlockHandler,
} from './task-chat/task-press-block.handler.js';
import { TaskPressBlockService } from './task-chat/task-press-block.service.js';
import { FavoritesController } from './favorites/favorites.controller.js';
import { FavoriteCardMapper } from './favorites/favorite-card.mapper.js';
import { FavoritesRepository } from './favorites/favorites.repository.js';
import { FavoriteSourcesRepository } from './favorites/favorite-sources.repository.js';
import { FavoritesService } from './favorites/favorites.service.js';
import { MEETING_CHAT_PORT } from './ports/meeting-chat.port.js';
import { MeetingChatProvider } from './ports/meeting-chat.provider.js';
import { PollsController } from './polls/polls.controller.js';
import { PollExportService } from './polls/poll-export.service.js';
import { PollOptionsService } from './polls/poll-options.service.js';
import { PollsRepository } from './polls/polls.repository.js';
import { PollsService } from './polls/polls.service.js';
import { StickersController } from './stickers/stickers.controller.js';
import { StickerPackEvents } from './stickers/sticker-pack-events.js';
import { StickersRepository } from './stickers/stickers.repository.js';
import { StickersService } from './stickers/stickers.service.js';
import { VAULT_PROVIDERS, VaultController } from './vault/index.js';
import { BacklinksController } from './backlinks/backlinks.controller.js';
import { BacklinksRepository } from './backlinks/backlinks.repository.js';
import { BacklinksService } from './backlinks/backlinks.service.js';
import { BacklinksWriteRepository } from './backlinks/backlinks-write.repository.js';
import { ChatPortsModule } from './chat-ports.module.js';
import { LinkPreviewRepository } from './link-previews/link-preview.repository.js';
import { LinkPreviewQueue } from './link-previews/link-preview.queue.js';
import { LinkPreviewRateLimiter } from './link-previews/link-preview.rate-limiter.js';
import { LinkPreviewService } from './link-previews/link-preview.service.js';
import { LinkPreviewWorker } from './link-previews/link-preview.worker.js';
import {
  MessageEditedPreviewHandler,
  MessageLinksPreviewHandler,
} from './link-previews/message-links.handler.js';
import { COMPANY_CHAT_PROVIDERS } from './company-chats/company-chats.handlers.js';
import { SYSTEM_MESSAGE_PROVIDERS } from './system/index.js';
import { STORAGE_CHAT_PROVIDERS } from './events/storage-vault-sync.handler.js';
import { ChatStorageUsageContributor } from './storage-usage.provider.js';

/**
 * Модуль chat (M6, #58): беседы (direct/group/каналы), сообщения, треды,
 * реакции, закрепы, прочитанность, пересылка, вложения (#57: загрузка через
 * порт FILE_STORAGE модуля files, отдача по подписанным ссылкам). Изоляция (I3/I6): таблицы
 * чата — только через репозитории модуля; профили сотрудников — read-порт
 * USER_PROFILE_READER (ADR-0012; users — core-shared таблица, реализация в
 * core/ports). Модуль за
 * фичефлагом `chat` (I10) — гварды на контроллерах.
 */
@Module({
  // Read-порты владельцев (ADR-0012): состав, ссылки и видимость чата задачи
  // (#252) и письма (#55); каталог стадий — цвет чипа блока перехода письма.
  imports: [
    ChatPortsModule,
    TasksPortsModule,
    CorrespondencePortsModule,
    WorkflowsPortsModule,
    ProjectsPortsModule,
    CalendarPortsModule,
  ],
  // Вложения (#57): порт FILE_STORAGE — @Global FilesModule (как CryptoModule),
  // без межмодульного импорта (I3/I6); здесь chat знает только интерфейс.
  controllers: [
    // Специфичные маршруты `/by-task`, `/by-letter`, `/by-project` объявлены до `GET :id`.
    TaskChatController,
    LetterChatController,
    ProjectChatController,
    ProjectNodeChatController,
    ProjectSpaceController,
    ConversationsController,
    ConversationDeleteController,
    ConversationMembersController,
    MessagesController,
    MessageActionsController,
    AttachmentsController,
    PollsController,
    StickersController,
    FavoritesController,
    UrgentPolicyController,
    VaultController,
    BacklinksController,
  ],
  providers: [
    // Источник поисковой проекции «сообщение» (#952): маркер searchSourceType.
    MessageSearchSourceProvider,
    // BI-источник Главной «открытые каналы новостей» (#1201, ADR-0058).
    ChatDashboardProvider,
    // Вложения задачи решающему вне задачи (#433): read-only, тот же маркер
    // контекста `chat`; реестр прав файлов объединяет решения по OR.
    TaskDeciderFileAccess,
    TaskDeciderFileAccessRepository,
    // Права правки в проектных каналах (#1711) и защита текста вложений в конфиденциальных беседах (ADR-0050).
    ProjectChannelFileAccess,
    LetterChatConfidentialFileAccess,
    TaskChatConfidentialFileAccess,
    ProjectChatConfidentialFileAccess,
    LetterChatFileAccessRepository,
    ...CHAT_EVENT_HANDLERS,
    // Агрегат Conversation по ответственности (I5): чтение / запись беседы /
    // запись участия / черновики.
    ConversationsRepository,
    ConversationsWriteRepository,
    ConversationMembersRepository,
    ConversationDraftsRepository,
    ConversationsService,
    ConversationDeleteService,
    // Участники беседы (#186): добавление/роли/исключение — права матрицей.
    ConversationMembersService,
    ConversationItemMapper,
    // Агрегат Message по ответственности (I5): чтение / запись отправки /
    // правка-удаление / прочитанность; реакции и закрепы — свои репозитории.
    MessagesRepository,
    MessagesWriteRepository,
    MessagesLifecycleRepository,
    MessagesReadStateRepository,
    MessagesReactionsRepository,
    ThreadParticipantsRepository,
    ThreadReadsRepository,
    MessagesService,
    MessagesDeleteService,
    MessageActionsService,
    MessagePinsService,
    MessageReactionsService,
    ThreadWatchService,
    MessagePinsRepository,
    AttachmentsRepository,
    AttachmentsService,
    // Голосовые сообщения (#1172, #1241): прослушивание, ffprobe-валидация и
    // локальная GPU-транскрибация (SttProvider I13 + BullMQ voice-transcribe).
    VoiceListenRepository,
    VoiceListenService,
    VoiceProbeService,
    { provide: VOICE_TRANSCRIBER, useClass: SttVoiceTranscriber },
    VoiceTranscribeRepository,
    VoiceTranscribeQueue,
    VoiceTranscribeService,
    VoiceTranscribeWorker,
    VoiceTranscribeOnSentHandler,
    MessageDtoMapper,
    // Опросы в чатах (#1121): хранение/голоса/закрытие/правка/список/Excel.
    PollsRepository,
    PollsService,
    PollOptionsService,
    PollExportService,
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useClass: UserProfileProvider },
    RoleMembershipProvider,
    { provide: ROLE_MEMBERSHIP_READER, useExisting: RoleMembershipProvider },
    // Превью вложений (#150, ADR-0015): очередь (продюсер), генератор и
    // in-process воркер — первый потребитель BullMQ (REDIS_URL, core/redis).
    ThumbnailQueue,
    ThumbnailService,
    ThumbnailWorker,
    // Стикер-паки (#143): CRUD/установка/загрузка + чтение для отправки.
    StickersRepository,
    StickerPackEvents,
    StickersService,
    // Избранное (#171): личные закладки-ссылки, витрина «Избранного».
    FavoritesRepository,
    FavoriteSourcesRepository,
    FavoriteCardMapper,
    FavoritesService,
    // Витрина беседы (#211) и сквозная медиа-галерея (#1465).
    ...VAULT_PROVIDERS,
    // Обратные ссылки на сущности портала (#1395): синхронная запись в транзакциях + чтение с двойным замком.
    BacklinksRepository,
    BacklinksWriteRepository,
    BacklinksService,
    // Превью ссылок (#212, ADR-0018): кэш + очередь + воркер (linkpeek за
    // SSRF-гвардами) + слушатель message_sent/edited (ленивый прогрев).
    LinkPreviewRepository,
    LinkPreviewQueue,
    LinkPreviewRateLimiter,
    LinkPreviewService,
    LinkPreviewWorker,
    MessageLinksPreviewHandler,
    MessageEditedPreviewHandler,
    // Политика важных (#177): счётчик дневного лимита для попапа молнии.
    UrgentPolicyReader,
    // Чат задачи (#252): беседа type=task, состав = участники задачи.
    TaskChatRepository,
    TaskChatService,
    TaskChatSyncRunner,
    // Блок перехода задачи в ленте (#380): kind='task_transition'.
    TaskTransitionBlockService,
    TaskTransitionBlockHandler,
    // Блок действия без смены статуса (#633): kind='task_action'.
    TaskActionBlockService,
    TaskActionBlockHandler,
    // Шаг «Написать в чат» кнопки или правила (#634): workflow.step_message →
    // kind='step_message' в чат записи или канал проекта.
    WorkflowStepMessageService,
    WorkflowStepMessageHandler,
    // Блоки отметок сбора (#434): kind='task_press' — сдача/возврат.
    TaskPressBlockService,
    TaskPressSubmittedBlockHandler,
    TaskPressReturnedBlockHandler,
    TaskCreatedChatHandler,
    TaskAssignedChatHandler,
    TaskParticipantsChatHandler,
    TaskDeletedChatHandler,
    TaskStageChangedChatHandler,
    TaskStatusChangedChatHandler,
    TaskCompletedChatHandler,
    TaskTypeChangedChatHandler,
    TaskUpdatedChatHandler,
    // Канал проекта (#52, Р8): беседа type=project_channel, состав =
    // участники проекта, пост — руководство + project.channel.post.
    ProjectChatRepository,
    ProjectChatService,
    ...PROJECT_CHAT_HANDLERS,
    // Пространство проекта и ленивые чаты папок (#456).
    ProjectSpaceRepository,
    ProjectSpaceEntitiesRepository,
    ProjectFeedRepository,
    ProjectSpaceService,
    ProjectSpaceEntitiesService,
    ProjectVaultRepository,
    ProjectVaultService,
    ProjectNodeChatRepository,
    ProjectNodeChatService,
    // Чат письма (#55, Р10): беседа type=letter, состав = адресат + участники.
    LetterChatRepository,
    LetterChatService,
    // Блок перехода письма в ленте: kind='letter_transition'.
    LetterTransitionBlockService,
    LetterTransitionBlockHandler,
    ...LETTER_CHAT_HANDLERS,
    // Единые системные сообщения kind='system' во всех беседах (#733, #313).
    ...SYSTEM_MESSAGE_PROVIDERS,
    // Общекорпоративные чаты с автосоставом всех активных сотрудников (#1590).
    ...COMPANY_CHAT_PROVIDERS,
    // «Хранилище» (#1238): классификация вложений/стикеров/превью + синхронизация чатов при удалении/восстановлении.
    ChatStorageUsageContributor,
    ...STORAGE_CHAT_PROVIDERS,
    // Общий групповой чат серии встреч календаря (#471, ADR-0012).
    MeetingChatProvider,
    { provide: MEETING_CHAT_PORT, useExisting: MeetingChatProvider },
  ],
  exports: [MEETING_CHAT_PORT],
})
export class ChatModule {}
