import {
  TASK_ATTACHMENT_LIMITS,
  ui,
  type MessageAttachment,
  type TaskAttachment,
  type VaultCounts,
} from '@nodus/contracts';

import type { VaultDisplayItem } from '../../../shared/chat/vault-list.js';

/**
 * Преобразование вложений карточки задачи (`TaskAttachment`) в элементы и
 * счётчики объединённой витрины «О задаче» (#495):
 * - категория определяется по MIME (зеркало серверного `vaultKindOf`);
 * - `messageId: null` и `conversationId: null` скрывают кнопку «Показать в чате»;
 * - `sourceLabel` подписывает источник «Файлы задачи».
 */

/** Определяет категорию витрины по MIME файла задачи. */
export function taskAttachmentVaultType(
  attachment: Pick<TaskAttachment, 'mime' | 'previewKind'>,
): 'image' | 'video' | 'audio' | 'document' {
  if (attachment.mime.startsWith('image/') || attachment.previewKind === 'image') return 'image';
  if (attachment.mime.startsWith('video/') || attachment.previewKind === 'video') return 'video';
  if (attachment.mime.startsWith('audio/')) return 'audio';
  return 'document';
}

/** Адаптирует `TaskAttachment` в форму `MessageAttachment` для рендереров витрины и лайтбокса. */
function toMessageAttachment(
  attachment: TaskAttachment,
  vaultType: 'image' | 'video' | 'audio' | 'document',
): MessageAttachment {
  return {
    id: attachment.id,
    fileId: attachment.fileId,
    kind: vaultType === 'image' ? 'image' : vaultType === 'video' ? 'video' : 'file',
    name: attachment.name,
    mime: attachment.mime,
    size: attachment.size,
    url: attachment.url,
    thumbnailUrl:
      vaultType === 'image' && attachment.size <= TASK_ATTACHMENT_LIMITS.imageThumbMaxBytes
        ? attachment.url
        : null,
    pdfUrl: attachment.pdfUrl,
    previewKind: attachment.previewKind,
    width: null,
    height: null,
    durationMs: null,
  };
}

/** Собирает дополнительные счётчики и элементы витрины «О задаче» из `task.attachments`. */
export function taskAttachmentsToVault(attachments: readonly TaskAttachment[]): {
  extraCounts: Partial<VaultCounts>;
  extraItems: VaultDisplayItem[];
} {
  const counts: VaultCounts = { image: 0, video: 0, audio: 0, document: 0, link: 0 };
  const extraItems: VaultDisplayItem[] = [];

  for (const attachment of attachments) {
    const type = taskAttachmentVaultType(attachment);
    counts[type] += 1;
    extraItems.push({
      type,
      messageId: null,
      conversationId: null,
      threadRootId: null,
      author: attachment.uploadedBy,
      createdAt: attachment.createdAt,
      sourceLabel: ui.tasks.files.sourceLabel,
      attachment: toMessageAttachment(attachment, type),
    });
  }

  return { extraCounts: counts, extraItems };
}
