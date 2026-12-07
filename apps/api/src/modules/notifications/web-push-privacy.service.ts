import { Inject, Injectable, Optional } from '@nestjs/common';

import {
  CHAT_MEMBERSHIP_READER,
  type ChatMembershipReader,
} from '../chat/membership-reader.port.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../correspondence/ports/letter-chat-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import {
  TASK_PROJECT_READER,
  type TaskProjectReader,
} from '../tasks/ports/task-project-reader.port.js';
import type { NotificationRow } from './notifications.repository.js';

/**
 * Определяет, нужно ли скрыть текст push-уведомления на экране блокировки (#1283, ADR-0064):
 * - конфиденциальные письма (и их чаты) — через `LETTER_CHAT_READER.textDeniedLetterIds`;
 * - секретные проекты (и их каналы/задачи) — через `PROJECT_READER.visibilityOf`;
 * - конфиденциальные/ограниченные задачи — через сравнение `projectIdOf` и `publicProjectIdOf`.
 * Политика fail-closed: при недоступности или ошибке порта для письма/проекта/связанного чата
 * содержимое маскируется.
 */
@Injectable()
export class WebPushPrivacyService {
  constructor(
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterReader?: LetterChatReader,
    @Optional() @Inject(TASK_PROJECT_READER) private readonly taskProjectReader?: TaskProjectReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
    @Optional() @Inject(CHAT_MEMBERSHIP_READER) private readonly chatReader?: ChatMembershipReader,
  ) {}

  /** Возвращает `true`, если текст уведомления нельзя показывать открыто на экране блокировки. */
  async shouldMask(
    row: Pick<NotificationRow, 'source_type' | 'source_id' | 'conversation_id'>,
  ): Promise<boolean> {
    try {
      if (row.source_type === 'letter') {
        return await this.isConfidentialLetter(row.source_id);
      }
      if (row.source_type === 'project') {
        return await this.isSecretProject(row.source_id);
      }
      if (row.source_type === 'task') {
        return await this.isRestrictedTask(row.source_id);
      }
      if (row.conversation_id) {
        return await this.isRestrictedConversation(row.conversation_id);
      }
      return false;
    } catch {
      // Fail-closed: при сбое порта скрываем содержимое на экране блокировки.
      return true;
    }
  }

  /** Проверяет конфиденциальность письма; при отсутствии порта — fail-closed (`true`). */
  private async isConfidentialLetter(letterId: string): Promise<boolean> {
    if (!this.letterReader) return true;
    const denied = await this.letterReader.textDeniedLetterIds([letterId]);
    return denied.has(letterId);
  }

  /** Проверяет секретность проекта; при отсутствии порта или `null` — fail-closed (`true`). */
  private async isSecretProject(projectId: string): Promise<boolean> {
    if (!this.projectReader) return true;
    const visibility = await this.projectReader.visibilityOf(projectId);
    return visibility !== 'open';
  }

  /** Проверяет принадлежность задачи к секретному проекту или конфиденциальность задачи. */
  private async isRestrictedTask(taskId: string): Promise<boolean> {
    if (!this.taskProjectReader) return false;
    const projectId = await this.taskProjectReader.projectIdOf(taskId);
    if (!projectId) return false;
    if (this.taskProjectReader.publicProjectIdOf) {
      const publicProjectId = await this.taskProjectReader.publicProjectIdOf(taskId);
      if (publicProjectId === null) return true;
    }
    return this.isSecretProject(projectId);
  }

  /** Проверяет, привязана ли беседа к конфиденциальному письму, задаче или каналу проекта. */
  private async isRestrictedConversation(conversationId: string): Promise<boolean> {
    if (!this.chatReader) return false;
    const [ref] = await this.chatReader.conversationRefs([conversationId]);
    if (!ref) return false;
    if (ref.letterId) return this.isConfidentialLetter(ref.letterId);
    if (ref.taskId) return this.isRestrictedTask(ref.taskId);
    // Для канала проекта без projectId в ref применяем fail-closed маскирование.
    if (ref.type === 'project_channel') return true;
    return false;
  }
}
