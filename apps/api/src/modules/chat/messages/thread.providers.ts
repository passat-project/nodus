import { ChannelThreadsRepository } from './channel-threads.repository.js';
import { ChannelThreadsService } from './channel-threads.service.js';
import { ThreadParticipantsRepository } from './thread-participants.repository.js';
import { ThreadReadsRepository } from './thread-reads.repository.js';
import { ThreadWatchService } from './thread-watch.service.js';

/** Группа DI-провайдеров тредов и панели «Обсуждения» для `ChatModule` (I5). */
export const CHAT_THREAD_PROVIDERS = [
  ThreadParticipantsRepository,
  ThreadReadsRepository,
  ThreadWatchService,
  ChannelThreadsRepository,
  ChannelThreadsService,
];
