import type { ChatMessage, MessageAttachment } from '@nodus/contracts';

import type { WindowDraft } from './use-window-draft.js';

/** Выбранный файл итога в терминах вложения (#965). */
export interface DraftAttachment {
  messageId: string;
  attachment: MessageAttachment;
}

function isFileAttachment(attachment: MessageAttachment): boolean {
  return attachment.kind === 'image' || attachment.kind === 'video' || attachment.kind === 'file';
}

/**
 * Выбранные файлы итога: явный выбор — точное вложение; перенесённая
 * ревизия без списка вложений — все файлы её сообщения (старые ревизии).
 */
export function selectedDraftAttachments(
  draft: WindowDraft,
  messages: readonly ChatMessage[],
): DraftAttachment[] {
  const explicit = new Set(draft.files.map((file) => `${file.messageId}:${file.attachmentId}`));
  const carried = new Set(draft.carried);
  const carriedAttachments = new Set(draft.carriedAttachments);
  return messages.flatMap((message) => {
    const files = message.attachments.filter(isFileAttachment);
    // Смешанный случай: у сообщения есть и явный перенос вложений, и
    // старый перенос без списка — старый показывает все файлы (#965).
    const hasCarriedExplicit = files.some((attachment) => carriedAttachments.has(attachment.id));
    return files
      .filter(
        (attachment) =>
          explicit.has(`${message.id}:${attachment.id}`) ||
          carriedAttachments.has(attachment.id) ||
          (carried.has(message.id) && !hasCarriedExplicit),
      )
      .map((attachment) => ({ messageId: message.id, attachment }));
  });
}
