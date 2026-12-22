import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { isConfidentialConversation } from '../messages/messages-send-prepare.js';

/**
 * Скрывает конфиденциальные беседы (конфиденциальные письма/задачи, секретные проекты)
 * при чтении из облачного прогона ИИ-ассистента (fail-closed 404).
 */
export async function assertConversationVisibleForAi(
  repo: Parameters<typeof isConfidentialConversation>[0],
  conversationId: string,
  readers: {
    letterChat?: LetterChatReader;
    taskChat?: TaskChatReader;
    projectReader?: ProjectReader;
  },
  tx?: TransactionClient,
): Promise<void> {
  if (!AiPrivacyContext.shouldExcludeConfidential()) return;
  const confidential = await isConfidentialConversation(
    repo,
    readers.letterChat,
    readers.taskChat,
    conversationId,
    tx,
    readers.projectReader,
  );
  if (confidential) throw DomainException.notFound('Conversation not found');
}
