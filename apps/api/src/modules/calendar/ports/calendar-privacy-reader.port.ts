/**
 * Read-порт приватности встреч календаря для `WebPushPrivacyService` (#471 Р7, ADR-0012).
 * Политика строго fail-closed: при выключенном модуле, отсутствии записи или ошибке возвращает `true`.
 */
export const CALENDAR_PRIVACY_READER = Symbol('CALENDAR_PRIVACY_READER');

export interface CalendarPrivacyReader {
  /** Возвращает `true`, если встреча приватная (`visibility === 'private'`) или статус неизвестен. */
  isPrivateEvent(eventId: string): Promise<boolean>;
  /** Возвращает `true`, если чат привязан хотя бы к одной приватной встрече (или исключению). */
  isPrivateConversation(conversationId: string): Promise<boolean>;
}
