import { Module } from '@nestjs/common';

import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { CorrespondencePortsModule } from '../correspondence/correspondence-ports.module.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { TasksPortsModule } from '../tasks/tasks-ports.module.js';
import { CHAT_EPISODE_READER } from './chat-episode-reader.port.js';
import { ChatEpisodeReaderProvider } from './chat-episode-reader.provider.js';
import { MembershipReaderProvider } from './membership-reader.provider.js';
import { CHAT_MEMBERSHIP_READER } from './membership-reader.port.js';
import { MessageLivenessProvider } from './message-liveness.provider.js';
import { CHAT_MESSAGE_LIVENESS } from './message-liveness.port.js';
import { MessageAccessProvider } from './message-access.provider.js';
import { CHAT_MESSAGE_ACCESS } from './message-access.port.js';

/**
 * Порты чтения чата (ADR-0012): тонкий модуль экспорта read-портов чужим
 * модулям-потребителям (notifications, search, #100, #1269) — единственная допустимая форма
 * межмодульного импорта; доменные сервисы/репозитории чата не экспортируются.
 */
@Module({
  // Читаемые беседы решающего (#952) и проверка ADR-0050 для эпизодов чата (#1269, #1709).
  // Направление chat → tasks-ports / correspondence-ports / projects-ports, обратного импорта нет — цикла нет.
  imports: [TasksPortsModule, CorrespondencePortsModule, ProjectsPortsModule],
  providers: [
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useExisting: UserProfileProvider },
    MembershipReaderProvider,
    { provide: CHAT_MEMBERSHIP_READER, useClass: MembershipReaderProvider },
    MessageLivenessProvider,
    { provide: CHAT_MESSAGE_LIVENESS, useClass: MessageLivenessProvider },
    // Доступ к сообщению для «В задачу» и результата задачи (#37).
    MessageAccessProvider,
    { provide: CHAT_MESSAGE_ACCESS, useClass: MessageAccessProvider },
    // Эпизоды и треды чата для векторной индексации `search_chunks` (#1269).
    ChatEpisodeReaderProvider,
    { provide: CHAT_EPISODE_READER, useExisting: ChatEpisodeReaderProvider },
  ],
  exports: [
    CHAT_MEMBERSHIP_READER,
    CHAT_MESSAGE_LIVENESS,
    CHAT_MESSAGE_ACCESS,
    CHAT_EPISODE_READER,
  ],
})
export class ChatPortsModule {}
