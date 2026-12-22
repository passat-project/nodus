/** Проверки тела отправки сообщения (#1121): общий контент и опрос-корень. */
export interface MessageBodyLike {
  text: string;
  attachmentIds?: string[];
  stickerId?: string;
  poll?: unknown;
  urgent?: boolean;
  threadRootId?: string | null;
  replyToId?: string | null;
}

/** Текст/вложения/стикер/опрос — хотя бы что-то одно (канон Telegram). */
export function hasMessageContent(body: MessageBodyLike): boolean {
  return (
    body.text.length > 0 ||
    (body.attachmentIds?.length ?? 0) > 0 ||
    body.stickerId !== undefined ||
    body.poll !== undefined
  );
}

/** Опрос — корневой пост: не смешивается с вложениями/стикером/ответом (v1). */
export function isPollStandaloneRoot(body: MessageBodyLike): boolean {
  if (body.poll === undefined) return true;
  return (
    !body.attachmentIds?.length &&
    body.stickerId === undefined &&
    !body.urgent &&
    body.threadRootId == null &&
    body.replyToId == null
  );
}

/** Проверка переименований вложений: только уникальные id из `attachmentIds` (#146). */
export function hasValidAttachmentRenames(body: {
  attachmentIds?: string[];
  attachmentRenames?: Array<{ id: string }>;
}): boolean {
  const renames = body.attachmentRenames ?? [];
  return (
    renames.length === 0 ||
    (body.attachmentIds !== undefined &&
      new Set(renames.map((r) => r.id)).size === renames.length &&
      renames.every((r) => body.attachmentIds!.includes(r.id)))
  );
}
