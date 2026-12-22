import { detectOcrFileKind, stripMentionTokens, stripRichTextToPlain } from '@nodus/contracts';

import type { SearchSourceDocument } from '../../../core/ports/search-source.port.js';

/** Виды вложений, которые не проходят OCR-индексацию (стикеры, голосовые и видео). */
const NON_OCR_ATTACHMENT_KINDS = new Set(['sticker', 'voice', 'video']);

/** Белый список типов бесед (совпадает с `resolveChatConversationMeta`, ADR-0050 fail-closed, #1269, #456). */
const ALLOWED_CHAT_CONVERSATION_TYPES = new Set([
  'direct',
  'group',
  'project_channel',
  'project_chat',
  'project_node',
  'task',
  'letter',
]);

/** Минимальная форма строки сообщения Prisma для преобразования в поисковый документ. */
export interface MessageSearchRow {
  id: string;
  conversationId: string;
  seq: bigint;
  authorId: string;
  kind?: string;
  text: string;
  textFormat?: string;
  threadRootId: string | null;
  createdAt: Date;
  editedAt: Date | null;
  deletedAt: Date | null;
  obliterated: boolean;
  conversation: {
    type: string;
    letterId: string | null;
    taskId: string | null;
    projectId?: string | null;
  } | null;
  attachments: readonly {
    fileId: string | null;
    name: string;
    kind: string;
    mime: string;
    transcriptText: string | null;
  }[];
}

/** Множества статусов родительских писем/задач для разделения tombstones и ADR-0050 (#1264). */
export interface ParentPrivacySets {
  confidentialLetters: ReadonlySet<string>;
  deletedLetters: ReadonlySet<string>;
  confidentialTasks: ReadonlySet<string>;
  deletedTasks: ReadonlySet<string>;
  secretProjects?: ReadonlySet<string>;
  deniedFileIds: ReadonlySet<string>;
}

/**
 * Проверяет, должна ли беседа считаться конфиденциальной fail-closed (неизвестный
 * тип, битая связка или проектные типы `project_chat`/`project_node`, чья
 * индексация с учётом секретных проектов вынесена в #1269, ADR-0050, #456).
 */
export function isFailClosedConversation(
  conv:
    | { type: string; letterId: string | null; taskId: string | null; projectId?: string | null }
    | null
    | undefined,
): boolean {
  if (!conv || !ALLOWED_CHAT_CONVERSATION_TYPES.has(conv.type)) return true;
  if (conv.type === 'project_chat' || conv.type === 'project_node') return true;
  if (conv.type === 'project_channel' && !conv.projectId) return true;
  if (conv.type === 'letter' && !conv.letterId) return true;
  if (conv.type === 'task' && !conv.taskId) return true;
  return false;
}

/** Отбирает `fileId` вложений сообщения, поддерживаемых конвейером OCR (PDF/DOCX/изображения). */
export function collectOcrAttachmentFileIds(
  attachments: readonly { fileId?: string | null; name: string; kind?: string; mime?: string }[],
): string[] {
  const result: string[] = [];
  for (const attachment of attachments) {
    if (!attachment.fileId || (attachment.kind && NON_OCR_ATTACHMENT_KINDS.has(attachment.kind))) {
      continue;
    }
    if (!detectOcrFileKind(attachment.name, attachment.mime ?? '')) continue;
    if (!result.includes(attachment.fileId)) result.push(attachment.fileId);
  }
  return result;
}

/** Преобразует строку сообщения Prisma в документ или tombstone поисковой проекции (ADR-0050). */
export function mapMessageRowToSearchDocuments(
  row: MessageSearchRow,
  excerpts: ReadonlyMap<string, string>,
  parents: ParentPrivacySets,
): SearchSourceDocument[] {
  if (row.deletedAt !== null || row.obliterated || row.kind === 'system') {
    const at = row.deletedAt ?? row.editedAt ?? row.createdAt;
    return [{ type: 'message', id: row.id, deleted: true, sourceUpdatedAt: at }];
  }
  const letterId = row.conversation?.type === 'letter' ? row.conversation.letterId : null;
  const taskId = row.conversation?.type === 'task' ? row.conversation.taskId : null;
  const isParentDeleted =
    (letterId !== null && parents.deletedLetters.has(letterId)) ||
    (taskId !== null && parents.deletedTasks.has(taskId));
  if (isParentDeleted) {
    return [
      {
        type: 'message',
        id: row.id,
        deleted: true,
        sourceUpdatedAt: row.editedAt ?? row.createdAt,
      },
    ];
  }
  const projectId = row.conversation?.projectId ?? null;
  const isConfidential =
    isFailClosedConversation(row.conversation) ||
    (letterId !== null && parents.confidentialLetters.has(letterId)) ||
    (taskId !== null && parents.confidentialTasks.has(taskId)) ||
    (projectId !== null && Boolean(parents.secretProjects?.has(projectId)));
  const attachmentFileIds = isConfidential
    ? []
    : collectOcrAttachmentFileIds(row.attachments).filter(
        (fileId) => !parents.deniedFileIds.has(fileId),
      );
  // В конфиденциальных беседах и секретных проектах исключаем и OCR, и расшифровки голосовых (ADR-0050, #1711).
  const transcripts = isConfidential
    ? []
    : row.attachments
        .map((attachment) => attachment.transcriptText)
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const attachmentTexts = attachmentFileIds
    .map((fileId) => excerpts.get(fileId))
    .filter((value): value is string => Boolean(value));
  // Очищаем разметку и токены упоминаний перед записью в FTS/векторный индекс (#720):
  // в сниппетах и эмбеддингах должен жить читаемый текст без `**` и `{c:red}`.
  const cleanMessageText =
    row.textFormat === 'markdown' ? stripRichTextToPlain(row.text) : stripMentionTokens(row.text);
  const primaryText = [cleanMessageText, ...transcripts].filter(Boolean).join('\n');
  const body = [
    cleanMessageText,
    ...transcripts,
    ...row.attachments.map((attachment) => attachment.name),
    ...attachmentTexts,
  ]
    .filter(Boolean)
    .join('\n');
  if (body.trim() === '') {
    return [
      {
        type: 'message',
        id: row.id,
        deleted: true,
        sourceUpdatedAt: row.editedAt ?? row.createdAt,
      },
    ];
  }
  return [
    {
      type: 'message',
      id: row.id,
      title: '',
      body,
      keywords: '',
      projectId,
      conversationId: row.conversationId,
      counterpartyId: null,
      authorId: row.authorId,
      participantIds: [],
      attachmentFileIds,
      chunkPrimaryText: primaryText,
      confidential: isConfidential,
      aiExcluded: isConfidential,
      registered: true,
      aclKind: 'conversation',
      payload: {
        conversationId: row.conversationId,
        seq: Number(row.seq),
        threadRootId: row.threadRootId,
        primaryTextLen: primaryText.trim().length,
        ...(transcripts.length > 0 ? { hasVoiceTranscript: true } : {}),
      },
      sourceCreatedAt: row.createdAt,
      sourceUpdatedAt: row.editedAt ?? row.createdAt,
    },
  ];
}
