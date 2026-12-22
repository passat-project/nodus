import { Inject, Injectable } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  FileAccessContributor,
  FileAccessDecision,
} from '../../../core/ports/file-access.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { LetterChatFileAccessRepository } from '../file-access/letter-chat-file-access.repository.js';

/**
 * Контрибьютор приватности текста вложений проектных бесед секретных проектов (#1709, ADR-0050):
 * - живёт в `ChatModule`, где подключён `ProjectsPortsModule` (`PROJECT_READER` гарантированно доступен);
 * - не блокирует просмотр файла участникам беседы (`deny` не выставляется), но поднимает
 *   вето `textDenied: true` для ИИ и `GET /files/:id/text`, а в `isTextDenied` запрещает OCR at rest
 *   для любых проектных чатов, чей проект не имеет `visibility = 'open'` (fail-closed).
 */
@Injectable()
export class ProjectChatConfidentialFileAccess implements FileAccessContributor {
  /** Маркер контекста для `FileAccessRegistry` (DiscoveryService). */
  static readonly fileAccessContext = 'chat_project_confidential';
  readonly fileAccessContext = ProjectChatConfidentialFileAccess.fileAccessContext;

  constructor(
    private readonly repository: LetterChatFileAccessRepository,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
  ) {}

  async check(fileId: string): Promise<FileAccessDecision | null> {
    if (!(await this.isTextDenied(fileId))) return null;
    // Только вето `textDenied` поверх прав чата — просмотр файла участникам сохраняется.
    return { canView: false, canEdit: false, textDenied: true };
  }

  async isTextDenied(fileId: string, tx?: TransactionClient): Promise<boolean> {
    if (
      typeof this.repository.hasOrphanEntityConversation === 'function' &&
      (await this.repository.hasOrphanEntityConversation(fileId, tx))
    ) {
      return true;
    }
    const projectIds = await this.repository.projectIdsByFileId(fileId, tx);
    if (projectIds.length === 0) return false;
    const states = await this.projects.knowledgeStates(projectIds, tx);
    return projectIds.some((id) => states.get(id)?.visibility !== 'open');
  }

  /** Батчевая проверка ADR-0050 без N+1 при массовой переиндексации поиска (#1709). */
  async textDeniedFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    if (fileIds.length === 0) return new Set();
    const denied =
      typeof this.repository.orphanEntityConversationFileIds === 'function'
        ? await this.repository.orphanEntityConversationFileIds(fileIds, tx)
        : new Set<string>();
    const byFile = await this.repository.projectIdsByFileIds(fileIds, tx);
    if (byFile.size === 0) return denied;
    const allProjectIds = [...new Set([...byFile.values()].flat())];
    const states = await this.projects.knowledgeStates(allProjectIds, tx);
    for (const [fileId, projectIds] of byFile) {
      if (projectIds.some((id) => states.get(id)?.visibility !== 'open')) {
        denied.add(fileId);
      }
    }
    return denied;
  }
}
