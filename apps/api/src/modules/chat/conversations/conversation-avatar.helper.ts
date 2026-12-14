import type { Readable } from 'node:stream';
import type { ConversationListItem } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { AvatarProcessor } from '../../../core/ports/avatar-processor.port.js';
import type { FileStorage } from '../../../core/ports/file-storage.port.js';
import { requireConversationAction } from './conversation-guards.js';
import type { ConversationsRepository } from './conversations.repository.js';
import type { ConversationsWriteRepository } from './conversations-write.repository.js';

/** Зависимости мутаций аватара беседы (#186, #1238 F2), вынесено из `conversations.service.ts` (I5). */
export interface ConversationAvatarDeps {
  repo: ConversationsRepository;
  writes: ConversationsWriteRepository;
  avatars: AvatarProcessor;
  storage?: FileStorage;
  mutateInfo: (
    userId: string,
    conversationId: string,
    apply: (tx: TransactionClient) => Promise<boolean>,
    changes: { title?: string; avatarChanged?: boolean; avatarAction?: 'set' | 'removed' },
    checked?: boolean,
  ) => Promise<ConversationListItem>;
}

/** Установка/смена аватара беседы: обработка sharp ДО tx, фиксация + outbox в tx, уборка старого. */
export async function executeSetConversationAvatar(
  deps: ConversationAvatarDeps,
  userId: string,
  conversationId: string,
  input: { name: string; size: number },
  content: Readable,
): Promise<ConversationListItem> {
  await requireConversationAction(deps.repo, conversationId, userId, 'changeInfo', [
    'group',
    'project_channel',
  ]);
  const prevAvatarFileId = await deps.writes.findAvatarFileId?.(conversationId);
  const { fileId } = await deps.avatars.process(
    { ownerId: userId, name: input.name, size: input.size },
    content,
  );
  const updated = await deps.mutateInfo(
    userId,
    conversationId,
    (tx) => deps.writes.updateAvatar(conversationId, fileId, tx),
    { avatarChanged: true, avatarAction: 'set' },
    true,
  );
  if (prevAvatarFileId && prevAvatarFileId !== fileId) {
    await deps.storage?.trashAvatar?.(prevAvatarFileId, userId).catch(() => undefined);
  }
  return updated;
}

/** Удаление аватара беседы (возврат к заглушке из инициалов) с уборкой файла в корзину. */
export async function executeRemoveConversationAvatar(
  deps: ConversationAvatarDeps,
  userId: string,
  conversationId: string,
): Promise<ConversationListItem> {
  const prevAvatarFileId = await deps.writes.findAvatarFileId?.(conversationId);
  const updated = await deps.mutateInfo(
    userId,
    conversationId,
    (tx) => deps.writes.updateAvatar(conversationId, null, tx),
    { avatarChanged: true, avatarAction: 'removed' },
  );
  if (prevAvatarFileId) {
    await deps.storage?.trashAvatar?.(prevAvatarFileId, userId).catch(() => undefined);
  }
  return updated;
}
