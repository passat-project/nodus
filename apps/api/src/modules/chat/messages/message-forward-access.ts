import type { MessagesRepository } from './messages.repository.js';
import type { MessageRow } from './message-row.js';

/**
 * Предикат доступности источника пересылки для зрителя (#1560): батч-проверка
 * участия в беседах-источниках (один запрос, без N+1). Не-участнику источника
 * указатели скрываются (I8: чужие ID не утекают через DTO) — клиент по
 * null-указателям показывает тост «Исходная беседа недоступна».
 */
export async function forwardSourceAccessor(
  repository: Pick<MessagesRepository, 'accessibleConversationIds'>,
  viewerId: string,
  rows: readonly MessageRow[],
): Promise<(row: MessageRow) => boolean> {
  const sourceIds = new Set<string>();
  for (const row of rows) {
    if (row.fwdConversationId) sourceIds.add(row.fwdConversationId);
  }
  if (sourceIds.size === 0) return () => true;
  const accessible = await repository.accessibleConversationIds(viewerId, [...sourceIds]);
  return (row) => accessible.has(row.fwdConversationId ?? '');
}
