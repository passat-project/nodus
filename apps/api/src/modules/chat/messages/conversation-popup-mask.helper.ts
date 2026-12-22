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
 * Симметричный запрет пересылки сообщений из конфиденциальных бесед и в них (ADR-0050).
 * Проверяется внутри транзакции пересылки, чтобы исключить расхождение при смене флага.
 */
export async function assertForwardConversationsAllowed(params: {
  conversations: Partial<
    Pick<ConversationsRepository, 'findLetterId' | 'findTaskId' | 'findTypeAndPermissions'>
  >;
  letterChat?: Pick<LetterChatReader, 'textDeniedLetterIds'>;
  taskChat?: Pick<TaskChatReader, 'confidentialTaskIds'>;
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
  if (sourceConfidential) {
    throw DomainException.forbidden('Forwarding from confidential conversations is forbidden');
  }
  const targetConfidential = await isConfidentialConversation(
    params.conversations,
    params.letterChat,
    params.taskChat,
    params.targetConversationId,
    params.tx,
    params.projectReader,
  );
  if (targetConfidential) {
    throw DomainException.forbidden('Forwarding into confidential conversations is forbidden');
  }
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
