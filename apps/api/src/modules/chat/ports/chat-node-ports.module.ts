import { Module } from '@nestjs/common';

import { CHAT_NODE_READER } from './chat-node-reader.port.js';
import { ChatNodeReaderProvider } from './chat-node-reader.provider.js';

/**
 * Изолированный порт-модуль чата папок (`CHAT_NODE_READER`, #456):
 * намеренно НЕ импортирует `ProjectsPortsModule`/`TasksPortsModule`/
 * `CorrespondencePortsModule`, чтобы не создавать цикл DI при импорте
 * в `ProjectsModule`.
 */
@Module({
  providers: [
    ChatNodeReaderProvider,
    { provide: CHAT_NODE_READER, useExisting: ChatNodeReaderProvider },
  ],
  exports: [CHAT_NODE_READER],
})
export class ChatNodePortsModule {}
