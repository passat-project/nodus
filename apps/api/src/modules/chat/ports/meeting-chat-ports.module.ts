import { Module, forwardRef } from '@nestjs/common';

import { ChatModule } from '../chat.module.js';

/**
 * Экспортный порт-модуль чата встреч (`MEETING_CHAT_PORT`, #471, ADR-0012).
 * Единственная разрешённая граница импорта `calendar → chat` без нарушения I3/I6;
 * реэкспортирует `ChatModule`, который экспортирует исключительно `MEETING_CHAT_PORT`.
 */
@Module({
  imports: [forwardRef(() => ChatModule)],
  exports: [forwardRef(() => ChatModule)],
})
export class ChatMeetingPortsModule {}
