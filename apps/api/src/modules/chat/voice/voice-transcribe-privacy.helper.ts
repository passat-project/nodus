import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { VoiceAttachmentCandidateRow } from './voice-transcribe.repository.js';

/** Зависимости батчевой проверки приватности копий голосовых вложений (ADR-0050, #1711). */
export interface VoicePrivacyPorts {
  letterChat?: Pick<LetterChatReader, 'textDeniedLetterIds'>;
  taskChat?: Pick<TaskChatReader, 'confidentialTaskIds'>;
  projectReader?: Pick<ProjectReader, 'knowledgeStates'>;
}

/**
 * Батчево разделяет кандидатов по `file_id` на разрешённых и конфиденциальных
 * в рамках одной транзакции без N+1 (ADR-0050, #1711).
 */
export async function partitionVoiceCandidatesByPrivacy(
  candidates: readonly VoiceAttachmentCandidateRow[],
  ports: VoicePrivacyPorts,
  tx: TransactionClient,
): Promise<{ allowedIds: string[]; blockedIds: string[] }> {
  const letterIds = [
    ...new Set(candidates.map((r) => r.letterId).filter((v): v is string => Boolean(v))),
  ];
  const taskIds = [
    ...new Set(candidates.map((r) => r.taskId).filter((v): v is string => Boolean(v))),
  ];
  const projectIds = [
    ...new Set(candidates.map((r) => r.projectId).filter((v): v is string => Boolean(v))),
  ];

  const [deniedLetters, deniedTasks, projectStates] = await Promise.all([
    letterIds.length === 0
      ? Promise.resolve(new Set<string>())
      : ports.letterChat
        ? ports.letterChat.textDeniedLetterIds(letterIds, tx)
        : Promise.resolve(new Set(letterIds)),
    taskIds.length === 0
      ? Promise.resolve(new Set<string>())
      : ports.taskChat?.confidentialTaskIds
        ? ports.taskChat.confidentialTaskIds(taskIds, tx)
        : Promise.resolve(new Set(taskIds)),
    projectIds.length === 0
      ? Promise.resolve(new Map<string, { visibility: string }>())
      : ports.projectReader
        ? ports.projectReader.knowledgeStates(projectIds, tx)
        : Promise.resolve(new Map<string, { visibility: string }>()),
  ]);

  const allowedIds: string[] = [];
  const blockedIds: string[] = [];
  for (const row of candidates) {
    const brokenLink =
      (row.conversationType === 'letter' && !row.letterId) ||
      (row.conversationType === 'task' && !row.taskId) ||
      ((row.conversationType === 'project_chat' || row.conversationType === 'project_node') &&
        !row.projectId);
    const confidential =
      brokenLink ||
      (row.letterId !== null && deniedLetters.has(row.letterId)) ||
      (row.taskId !== null && deniedTasks.has(row.taskId)) ||
      (row.projectId !== null && projectStates.get(row.projectId)?.visibility !== 'open');
    if (confidential) blockedIds.push(row.attachmentId);
    else allowedIds.push(row.attachmentId);
  }
  return { allowedIds, blockedIds };
}
