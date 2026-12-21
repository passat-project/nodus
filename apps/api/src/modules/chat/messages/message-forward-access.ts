import type { MessagesRepository } from './messages.repository.js';
import type { MessageRow } from './message-row.js';

/**
 * Доступность источников пересылки для зрителя (#1560): батч-проверка
 * участия в беседах-источниках (один запрос, без N+1). null — в диффе нет
 * пересылок; Set — ID бесед, к оригиналам в которых зритель допущен
 * (не-участнику источника указатели скрываются, I8).
 */
export async function resolveAccessibleForwardSources(
  repository: Pick<MessagesRepository, 'accessibleConversationIds'>,
  viewerId: string,
  rows: readonly MessageRow[],
): Promise<Set<string> | null> {
  const sourceIds = new Set<string>();
  for (const row of rows) {
    if (row.fwdConversationId) sourceIds.add(row.fwdConversationId);
  }
  if (sourceIds.size === 0) return null;
  return repository.accessibleConversationIds(viewerId, [...sourceIds]);
}
