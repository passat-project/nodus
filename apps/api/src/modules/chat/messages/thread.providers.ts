import { ChannelThreadsRepository } from './channel-threads.repository.js';
import { ChannelThreadsService } from './channel-threads.service.js';
import { ThreadParticipantsRepository } from './thread-participants.repository.js';
import { ThreadReadsRepository } from './thread-reads.repository.js';
import { ThreadWatchService } from './thread-watch.service.js';
import { UnreadAnchorsRepository } from './unread-anchors.repository.js';
import { UnreadAnchorsService } from './unread-anchors.service.js';

/** Группа DI-провайдеров тредов, панели «Обсуждения» и якорей реакций/упоминаний для `ChatModule` (I5, #1845). */
export const CHAT_THREAD_PROVIDERS = [
  ThreadParticipantsRepository,
  ThreadReadsRepository,
  ThreadWatchService,
  ChannelThreadsRepository,
  ChannelThreadsService,
  UnreadAnchorsRepository,
  UnreadAnchorsService,
];
