import { stripMentionTokens, stripRichTextToPlain } from '@nodus/contracts';

import type { LetterChatReader } from '../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../tasks/ports/task-chat-reader.port.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  CHAT_EPISODE_SUB_BUCKET_MS,
  isChatEpisodeBoundary,
  type ChatConversationMeta,
  type ChatEpisodeMessage,
  type ChatEpisodeScopeSnapshot,
} from './chat-episode-reader.port.js';

/** Общий Prisma `select` сообщения с детерминированным порядком вложений (#1269). */
export const EPISODE_MESSAGE_SELECT = {
  id: true,
  conversationId: true,
  seq: true,
  authorId: true,
  kind: true,
  text: true,
  textFormat: true,
  threadRootId: true,
  createdAt: true,
  editedAt: true,
  deletedAt: true,
  obliterated: true,
  attachments: {
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    select: { name: true, kind: true, transcriptText: true },
  },
} satisfies Prisma.MessageSelect;

export type RawEpisodeMessage = Prisma.MessageGetPayload<{ select: typeof EPISODE_MESSAGE_SELECT }>;

/** Очищает разметку markdown (#720) и токены упоминаний перед проверкой и записью в эпизод (#1269). */
function extractPlainEpisodeText(
  row: Pick<RawEpisodeMessage, 'text'> & { textFormat?: string },
): string {
  return row.textFormat === 'markdown'
    ? stripRichTextToPlain(row.text)
    : stripMentionTokens(row.text);
}

/** Проверяет, имеет ли строка сообщения индексируемый контент (ДО расчёта временных границ, #1269). */
export function isIndexableRawMessage(row: RawEpisodeMessage): boolean {
  // Системные логи (`kind='system'`) не индексируются в векторных эпизодах ИИ (#733).
  if (row.kind === 'system') return false;
  if (extractPlainEpisodeText(row).trim().length > 0) return true;
  for (const attachment of row.attachments) {
    if (
      typeof attachment.transcriptText === 'string' &&
      attachment.transcriptText.trim().length > 0
    ) {
      return true;
    }
    if (
      attachment.kind !== 'sticker' &&
      attachment.kind !== 'voice' &&
      attachment.name.trim().length > 0
    ) {
      return true;
    }
  }
  return false;
}

/** Собирает пустой снимок для удалённой или конфиденциальной беседы. */
export function buildEmptyChatScopeSnapshot(
  conversationId: string,
  threadRootId: string | null,
  meta: ChatConversationMeta,
  coveredMessageIds: string[],
): ChatEpisodeScopeSnapshot {
  return {
    conversationId,
    threadRootId,
    conversationType: meta.type,
    conversationLabel: meta.label,
    confidential: meta.confidential,
    deleted: meta.deleted,
    threadRootMessage: null,
    messages: [],
    coveredMessageIds,
  };
}

/**
 * Отбрасывает обрезанный на левой границе выборки префикс до первого естественного разрыва
 * `isChatEpisodeBoundary` (пауза `> gapMs` или смена часового UTC-бакета).
 * Если передан `priorRow`, проверяет разрыв сразу перед `indexableRows[0]` (убирает ложное усечение).
 */
export function trimLeadingPartialEpisode(
  indexableRows: readonly RawEpisodeMessage[],
  gapMs: number,
  priorRow?: RawEpisodeMessage | null,
): { rows: RawEpisodeMessage[]; foundBoundary: boolean } {
  if (
    priorRow &&
    indexableRows.length > 0 &&
    isChatEpisodeBoundary(priorRow.createdAt, indexableRows[0]!.createdAt, gapMs)
  ) {
    return { rows: [...indexableRows], foundBoundary: true };
  }
  for (let i = 1; i < indexableRows.length; i++) {
    if (
      isChatEpisodeBoundary(indexableRows[i - 1]!.createdAt, indexableRows[i]!.createdAt, gapMs)
    ) {
      return { rows: indexableRows.slice(i), foundBoundary: true };
    }
  }
  return { rows: [...indexableRows], foundBoundary: false };
}

/**
 * Выравнивает левый край усечённого ультра-марафона (> 600/час) или длинного треда (> 400 ответов)
 * по фиксированному UTC-подбакету (10 мин), чтобы левый край НЕ дрейфовал по одному сообщению
 * и не запускал лавинный пересчёт GPU на каждый новый ответ (#1269).
 */
export function trimLeadingByFixedBucket(
  rows: readonly RawEpisodeMessage[],
  bucketMs = CHAT_EPISODE_SUB_BUCKET_MS,
): RawEpisodeMessage[] {
  if (rows.length <= 1) return [...rows];
  const firstBucket = Math.floor(rows[0]!.createdAt.getTime() / bucketMs);
  for (let i = 1; i < rows.length; i++) {
    if (Math.floor(rows[i]!.createdAt.getTime() / bucketMs) !== firstBucket) {
      return rows.slice(i);
    }
  }
  return [...rows];
}

/**
 * Вырезает замкнутый кластер вокруг `pivotAt` по `isChatEpisodeBoundary` влево и вправо
 * строго по индексируемым сообщениям (стикеры не склеивают соседние эпизоды).
 */
export function collectPivotCluster(
  leftIndexableDesc: readonly RawEpisodeMessage[],
  rightIndexableAsc: readonly RawEpisodeMessage[],
  pivotAt: Date,
  gapMs: number,
  bucketMs?: number,
): RawEpisodeMessage[] {
  const leftCluster: RawEpisodeMessage[] = [];
  let prevLeft = pivotAt;
  for (const row of leftIndexableDesc) {
    if (isChatEpisodeBoundary(row.createdAt, prevLeft, gapMs, bucketMs)) break;
    leftCluster.push(row);
    prevLeft = row.createdAt;
  }
  leftCluster.reverse();

  const rightCluster: RawEpisodeMessage[] = [];
  let prevRight = pivotAt;
  for (const row of rightIndexableAsc) {
    if (isChatEpisodeBoundary(prevRight, row.createdAt, gapMs, bucketMs)) break;
    rightCluster.push(row);
    prevRight = row.createdAt;
  }
  return [...leftCluster, ...rightCluster];
}

/** Преобразует строку БД в `ChatEpisodeMessage` (исключает `kind='system'`, чистит markdown/mention-токены и не включает `voice.ogg`). */
export function mapRawEpisodeMessage(
  row: RawEpisodeMessage,
  authorNames: ReadonlyMap<string, string>,
): ChatEpisodeMessage | null {
  // Системные логи (`kind='system'`) исключены из `search_documents` (#733, #1654):
  // отсекаем их и при прямом маппинге батчей, чтобы бэкфилл не откатывался по `Search projection lag`.
  if (row.kind === 'system') return null;
  const cleanText = extractPlainEpisodeText(row).trim();
  const transcripts = row.attachments
    .map((attachment) => attachment.transcriptText)
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const attachmentNames = row.attachments
    .filter((attachment) => attachment.kind !== 'sticker' && attachment.kind !== 'voice')
    .map((attachment) => attachment.name.trim())
    .filter((name) => name.length > 0);
  const primaryText = [cleanText, ...transcripts.map((t) => t.trim())]
    .filter(Boolean)
    .join('\n')
    .trim();
  if (primaryText === '' && attachmentNames.length === 0) return null;

  return {
    id: row.id,
    conversationId: row.conversationId,
    seq: Number(row.seq),
    threadRootId: row.threadRootId,
    authorId: row.authorId,
    authorName: authorNames.get(row.authorId) ?? '',
    primaryText,
    attachmentNames,
    createdAt: row.createdAt,
    updatedAt: row.editedAt ?? row.createdAt,
  };
}

/** Белый список известных типов бесед для fail-closed проверки ADR-0050 (#1269, #456). */
const ALLOWED_CHAT_CONVERSATION_TYPES = new Set<ChatConversationMeta['type']>([
  'direct',
  'group',
  'project_channel',
  'project_chat',
  'project_node',
  'task',
  'letter',
]);

/** Определяет тип, подпись и статус конфиденциальности/удаления беседы (ADR-0050, строгий fail-closed). */
export async function resolveChatConversationMeta(
  conv: {
    type: string;
    title: string | null;
    taskId: string | null;
    letterId: string | null;
    projectId?: string | null;
  } | null,
  deps: { taskChat?: TaskChatReader; letterChat?: LetterChatReader; projects?: ProjectReader },
): Promise<ChatConversationMeta> {
  if (!conv) return { type: 'group', label: '', confidential: false, deleted: true };
  if (!ALLOWED_CHAT_CONVERSATION_TYPES.has(conv.type as ChatConversationMeta['type'])) {
    return { type: 'group', label: '', confidential: true, deleted: false };
  }
  const type = conv.type as ChatConversationMeta['type'];
  // #1833, ADR-0050: `project_chat` и `project_node` без `projectId` — битая связка (fail-closed);
  // при наличии `projectId` видимость проверяется по реальному состоянию проекта (`open` vs `secret`).
  if (type === 'project_chat' || type === 'project_node') {
    if (!conv.projectId || !deps.projects) {
      return { type, label: conv.title?.trim() || '', confidential: true, deleted: false };
    }
    const states = await deps.projects.knowledgeStates([conv.projectId]);
    if (states.get(conv.projectId)?.visibility !== 'open') {
      return { type, label: conv.title?.trim() || '', confidential: true, deleted: false };
    }
  }
  // #1709, #1833: `project_channel` с проектом проверяется по видимости проекта (`open` vs `secret`);
  // самостоятельный `project_channel` без `projectId` (напр. «Замечания Нодуса») открыт для
  // векторизации и умного поиска — доступ к сообщениям в выдаче ограничен членством в беседе.
  if (type === 'project_channel' && conv.projectId) {
    if (!deps.projects) {
      return { type, label: conv.title?.trim() || '', confidential: true, deleted: false };
    }
    const states = await deps.projects.knowledgeStates([conv.projectId]);
    const state = states.get(conv.projectId);
    if (!state || state.visibility !== 'open') {
      return { type, label: conv.title?.trim() || '', confidential: true, deleted: false };
    }
  }

  if (type === 'letter') {
    if (!conv.letterId || !deps.letterChat) {
      return { type, label: '', confidential: true, deleted: false };
    }
    const [denied, deleted] = await Promise.all([
      deps.letterChat.textDeniedLetterIds([conv.letterId]),
      deps.letterChat.deletedLetterIds
        ? deps.letterChat.deletedLetterIds([conv.letterId])
        : Promise.resolve(new Set<string>()),
    ]);
    if (deleted.has(conv.letterId)) return { type, label: '', confidential: false, deleted: true };
    if (denied.has(conv.letterId)) return { type, label: '', confidential: true, deleted: false };
  }

  if (type === 'task') {
    if (!conv.taskId || !deps.taskChat?.confidentialTaskIds) {
      return { type, label: '', confidential: true, deleted: false };
    }
    const [confidential, deleted] = await Promise.all([
      deps.taskChat.confidentialTaskIds([conv.taskId]),
      deps.taskChat.deletedTaskIds
        ? deps.taskChat.deletedTaskIds([conv.taskId])
        : Promise.resolve(new Set<string>()),
    ]);
    if (deleted.has(conv.taskId)) return { type, label: '', confidential: false, deleted: true };
    if (confidential.has(conv.taskId)) {
      return { type, label: '', confidential: true, deleted: false };
    }
  }

  // Defense-in-depth (#1711): для любой не-проектной беседы с привязанным `projectId` (в т.ч. task/letter)
  // проверяем видимость проекта fail-closed (для project_chat/project_node/project_channel уже проверено выше).
  if (
    conv.projectId &&
    type !== 'project_channel' &&
    type !== 'project_chat' &&
    type !== 'project_node'
  ) {
    if (!deps.projects) {
      return { type, label: '', confidential: true, deleted: false };
    }
    const states = await deps.projects.knowledgeStates([conv.projectId]);
    if (states.get(conv.projectId)?.visibility !== 'open') {
      return { type, label: '', confidential: true, deleted: false };
    }
  }

  const label =
    type === 'direct'
      ? ''
      : conv.title?.trim() || (type === 'task' ? 'Задача' : type === 'letter' ? 'Письмо' : '');
  return { type, label, confidential: false, deleted: false };
}

/** Собирает непустой снимок скоупа (основная лента или тред) из строк БД и карты имён авторов. */
export function buildLoadedChatScopeSnapshot(params: {
  conversationId: string;
  threadRootId: string | null;
  meta: ChatConversationMeta;
  rootRow?: RawEpisodeMessage | null;
  rows: readonly RawEpisodeMessage[];
  authorNames: ReadonlyMap<string, string>;
  coveredMessageIds: string[];
  truncated: boolean;
  splitBySubBucket?: boolean;
  subBucketBeforeMs?: number;
  isThreadHead?: boolean;
}): ChatEpisodeScopeSnapshot {
  return {
    conversationId: params.conversationId,
    threadRootId: params.threadRootId,
    conversationType: params.meta.type,
    conversationLabel: params.meta.label,
    confidential: false,
    deleted: false,
    threadRootMessage: params.rootRow
      ? mapRawEpisodeMessage(params.rootRow, params.authorNames)
      : null,
    messages: params.rows
      .map((row) => mapRawEpisodeMessage(row, params.authorNames))
      .filter((msg): msg is ChatEpisodeMessage => msg !== null),
    coveredMessageIds: params.coveredMessageIds,
    truncated: params.truncated,
    ...(params.splitBySubBucket ? { splitBySubBucket: true } : {}),
    ...(params.subBucketBeforeMs !== undefined
      ? { subBucketBeforeMs: params.subBucketBeforeMs }
      : {}),
    ...(params.isThreadHead ? { isThreadHead: true } : {}),
  };
}
