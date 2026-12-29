import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { CalendarPrivacyReader } from '../../calendar/ports/calendar-privacy-reader.port.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { ConversationsRepository } from '../conversations/conversations.repository.js';
import { canBroadcastProjectActivity } from '../conversations/project-feed-access.helper.js';
import { isConfidentialConversation } from './messages-send-prepare.js';

/** Вычисляет флаги приватности отправки сообщения (ADR-0050 OCR, #456 Лента, W15-12 попапы). */
export async function resolveSendPrivacyState(params: {
  conversations: Partial<
    Pick<ConversationsRepository, 'findLetterId' | 'findTaskId' | 'findTypeAndPermissions'>
  >;
  letterChat?: Pick<LetterChatReader, 'textDeniedLetterIds' | 'isPublicToProject'>;
  taskChat?: Pick<TaskChatReader, 'confidentialTaskIds' | 'isPublicToProject'>;
  projectReader?: Pick<ProjectReader, 'knowledgeStates'>;
  calendarPrivacy?: Pick<CalendarPrivacyReader, 'isPrivateConversation'>;
  conversationId: string;
}): Promise<{ confidential: boolean; broadcastProjectActivity: boolean; masked: boolean }> {
  const meta =
    typeof params.conversations.findTypeAndPermissions === 'function'
      ? await params.conversations.findTypeAndPermissions(params.conversationId)
      : null;
  const confidential = await isConfidentialConversation(
    params.conversations,
    params.letterChat,
    params.taskChat,
    params.conversationId,
    undefined,
    params.projectReader,
  );
  const broadcastProjectActivity = await canBroadcastProjectActivity(
    params.conversations,
    params.letterChat,
    params.taskChat,
    params.conversationId,
    confidential,
  );
  const masked = await resolveChatPopupMasked({
    ...params,
    ...(meta?.type ? { conversationType: meta.type } : {}),
    confidential,
    broadcastProjectActivity,
  });
  return { confidential, broadcastProjectActivity, masked };
}

/**
 * Возвращает актуальный `projectId` живой беседы внутри транзакции `tx` (fail-closed, #2006).
 * Для бесед задач и писем сверяется напрямую с модулями-владельцами (без рассинхрона outbox)
 * и возвращает `null`, если сущность удалена, отсутствует или не привязана к проекту.
 */
async function resolveLiveConversationProjectId(
  params: {
    conversations: Partial<
      Pick<ConversationsRepository, 'findLetterId' | 'findTaskId' | 'findTypeAndPermissions'>
    >;
    letterChat?: Pick<
      LetterChatReader,
      'textDeniedLetterIds' | 'letterPrivacyStates' | 'projectIdAndClosed'
    >;
    taskChat?: Pick<TaskChatReader, 'confidentialTaskIds' | 'projectIdAndClosed'>;
    tx: TransactionClient;
  },
  conversationId: string,
): Promise<string | null> {
  if (typeof params.conversations.findTypeAndPermissions !== 'function') return null;
  const meta = await params.conversations.findTypeAndPermissions(conversationId, params.tx);
  if (!meta) return null;

  if (meta.type === 'task') {
    const taskId =
      meta.taskId !== undefined
        ? meta.taskId
        : typeof params.conversations.findTaskId === 'function'
          ? await params.conversations.findTaskId(conversationId, params.tx)
          : null;
    if (!taskId || typeof params.taskChat?.projectIdAndClosed !== 'function') return null;
    const state = await params.taskChat.projectIdAndClosed(taskId, params.tx);
    if (!state || state.deleted === true) return null;
    return state.projectId;
  }

  if (meta.type === 'letter') {
    const letterId =
      meta.letterId !== undefined
        ? meta.letterId
        : typeof params.conversations.findLetterId === 'function'
          ? await params.conversations.findLetterId(conversationId, params.tx)
          : null;
    if (!letterId) return null;
    if (typeof params.letterChat?.letterPrivacyStates === 'function') {
      const states = await params.letterChat.letterPrivacyStates([letterId], params.tx);
      const state = states.get(letterId);
      if (!state || state.deletedAt !== null) return null;
      return state.projectId;
    }
    if (typeof params.letterChat?.projectIdAndClosed === 'function') {
      const state = await params.letterChat.projectIdAndClosed(letterId, params.tx);
      if (!state || state.deleted === true) return null;
      return state.projectId;
    }
    return null;
  }

  if (
    meta.type === 'project_chat' ||
    meta.type === 'project_channel' ||
    meta.type === 'project_node'
  ) {
    return meta.projectId;
  }

  return null;
}

/**
 * Проверяет допустимость пересылки сообщений между беседами по политике приватности (#2006, ADR-0050):
 * - в ту же беседу (включая треды) — разрешено;
 * - из открытой/личной/групповой беседы в любую беседу (включая секретный проект и
 *   конфиденциальные чаты) — разрешено;
 * - из беседы секретного проекта (включая подключённые к нему задачи и письма, в т.ч.
 *   конфиденциальные) в другую живую беседу того же секретного проекта — разрешено;
 * - из секретного проекта или конфиденциальной беседы наружу (в личный/групповой чат,
 *   открытый проект, другой секретный проект, вне проекта либо при удалённой сущности) —
 *   запрещено с кодом `CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN` (403).
 *
 * Проверяется внутри транзакции `tx` после проверки членства (без оракула и без TOCTOU).
 */
export async function assertForwardConversationsAllowed(params: {
  conversations: Partial<
    Pick<ConversationsRepository, 'findLetterId' | 'findTaskId' | 'findTypeAndPermissions'>
  >;
  letterChat?: Pick<
    LetterChatReader,
    'textDeniedLetterIds' | 'letterPrivacyStates' | 'projectIdAndClosed'
  >;
  taskChat?: Pick<TaskChatReader, 'confidentialTaskIds' | 'projectIdAndClosed'>;
  projectReader?: Pick<ProjectReader, 'knowledgeStates'>;
  sourceConversationId: string;
  targetConversationId: string;
  tx: TransactionClient;
}): Promise<void> {
  if (params.targetConversationId === params.sourceConversationId) return;
  const sourceConfidential = await isConfidentialConversation(
    params.conversations,
    params.letterChat,
    params.taskChat,
    params.sourceConversationId,
    params.tx,
    params.projectReader,
  );
  if (!sourceConfidential) return;

  const sourceProjectId = await resolveLiveConversationProjectId(
    params,
    params.sourceConversationId,
  );
  if (sourceProjectId && params.projectReader) {
    const targetProjectId = await resolveLiveConversationProjectId(
      params,
      params.targetConversationId,
    );
    if (targetProjectId === sourceProjectId) {
      const states = await params.projectReader.knowledgeStates([sourceProjectId], params.tx);
      if (states.get(sourceProjectId)?.visibility === 'secret') {
        return;
      }
    }
  }

  throw new DomainException(
    ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN,
    'Forwarding from confidential conversations is forbidden',
  );
}

/**
 * Вычисляет, нужно ли обезличивать живой десктоп-попап для беседы по политике ADR-0064 (W15-12):
 * - конфиденциальные письма/задачи, удалённые сущности и секретные проекты (`isConfidentialConversation`);
 * - задачи ограниченных типов (`taskChat.isPublicToProject(taskId) === false`);
 * - чаты приватных встреч календаря (`calendarPrivacy.isPrivateConversation(conversationId)`).
 *
 * ВАЖНО: вызывать строго ДО `txRunner.run(...)` — порты `taskChat.isPublicToProject` и
 * `calendarPrivacy.isPrivateConversation` читают через основной пул Prisma (без `tx`).
 */
export async function resolveChatPopupMasked(params: {
  conversations: Partial<
    Pick<ConversationsRepository, 'findLetterId' | 'findTaskId' | 'findTypeAndPermissions'>
  >;
  letterChat?: Pick<LetterChatReader, 'textDeniedLetterIds'>;
  taskChat?: Pick<TaskChatReader, 'confidentialTaskIds' | 'isPublicToProject'>;
  projectReader?: Pick<ProjectReader, 'knowledgeStates'>;
  calendarPrivacy?: Pick<CalendarPrivacyReader, 'isPrivateConversation'>;
  conversationId: string;
  conversationType?: string;
  confidential?: boolean;
  broadcastProjectActivity?: boolean;
}): Promise<boolean> {
  if (params.confidential === true) return true;
  if (params.broadcastProjectActivity === false) return true;

  const isConf =
    params.confidential ??
    (await isConfidentialConversation(
      params.conversations,
      params.letterChat,
      params.taskChat,
      params.conversationId,
      undefined,
      params.projectReader,
    ));
  if (isConf) return true;

  let convType = params.conversationType;
  if (!convType && typeof params.conversations.findTypeAndPermissions === 'function') {
    const meta = await params.conversations.findTypeAndPermissions(params.conversationId);
    convType = meta?.type;
  }

  // Задачи ограниченных типов маскируются так же, как в `WebPushPrivacyService` (ADR-0064).
  // При `broadcastProjectActivity === true` публичность задачи уже подтверждена без лишнего SQL.
  if (
    convType === 'task' &&
    params.broadcastProjectActivity !== true &&
    typeof params.conversations.findTaskId === 'function'
  ) {
    const taskId = await params.conversations.findTaskId(params.conversationId);
    if (taskId && typeof params.taskChat?.isPublicToProject === 'function') {
      const isPublic = await params.taskChat.isPublicToProject(taskId);
      if (!isPublic) return true;
    }
  }

  // Приватные встречи календаря привязаны к беседам типа `group` (#471 Р7).
  if (convType === 'group' && params.calendarPrivacy) {
    try {
      if (await params.calendarPrivacy.isPrivateConversation(params.conversationId)) {
        return true;
      }
    } catch {
      return true;
    }
  }

  return false;
}
