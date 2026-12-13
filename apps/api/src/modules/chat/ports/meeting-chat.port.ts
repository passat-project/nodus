import type { ConversationListItem } from '@nodus/contracts';

/**
 * Порт создания и открытия общего группового чата серии встреч (#471, I3, ADR-0012).
 * Реализуется внутри `ChatModule` и экспортируется через `ChatMeetingPortsModule`.
 */
export const MEETING_CHAT_PORT = Symbol('MEETING_CHAT_PORT');

export interface OpenMeetingChatInput {
  /** Существующий ID беседы серии (если чат уже создавался ранее). */
  existingConversationId: string | null;
  /** Инициатор открытия чата (обязательно актуальный неотказавшийся участник встречи). */
  actorId: string;
  /** Разрешено ли авто-добавление инициатора в существующий чат серии (участник мастер-серии). */
  allowAutoJoinActor?: boolean;
  /** Название встречи (внутри обрезается до 128 символов под лимит чата). */
  title: string;
  /** Все участники встречи (организатор + приглашённые). */
  memberIds: readonly string[];
  /** Первое сообщение со ссылкой на вхождение встречи (отправляется только при создании). */
  introText: string;
  /**
   * Атомарная привязка свежесозданного `conversationId` к серии ДО отправки `introText`
   * (сериализует параллельные клики через `FOR UPDATE` и гарантирует маскировку Web Push).
   */
  claimSeriesConversation?: (
    createdId: string,
  ) => Promise<{ conversationId: string; claimed: boolean }>;
}

export interface MeetingChatPort {
  /** Возвращает существующий чат серии (добавляя новых участников) или создаёт новый. */
  openOrCreateMeetingGroup(input: OpenMeetingChatInput): Promise<ConversationListItem>;
}
