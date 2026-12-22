import { Inject, Injectable, Optional } from '@nestjs/common';

import {
  CALENDAR_PRIVACY_READER,
  type CalendarPrivacyReader,
} from '../calendar/ports/calendar-privacy-reader.port.js';
import {
  CHAT_MEMBERSHIP_READER,
  type ChatMembershipReader,
} from '../chat/membership-reader.port.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../correspondence/ports/letter-chat-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../tasks/ports/task-chat-reader.port.js';
import {
  TASK_PROJECT_READER,
  type TaskProjectReader,
} from '../tasks/ports/task-project-reader.port.js';
import type { NotificationRow } from './notifications.repository.js';

/**
 * Определяет, нужно ли скрыть текст push-уведомления на экране блокировки (#1283, ADR-0064):
 * - конфиденциальные письма (и их чаты) — через `LETTER_CHAT_READER.textDeniedLetterIds`;
 * - конфиденциальные задачи (в т.ч. без проекта) — через `TASK_CHAT_READER.confidentialTaskIds`;
 * - задачи ограниченных типов и секретные проекты (и их каналы) — через `TASK_PROJECT_READER` + `PROJECT_READER`.
 * Политика строго fail-closed: при отсутствии или ошибке любого порта содержимое маскируется.
 */
@Injectable()
export class WebPushPrivacyService {
  constructor(
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterReader?: LetterChatReader,
    @Optional() @Inject(TASK_PROJECT_READER) private readonly taskProjectReader?: TaskProjectReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
    @Optional() @Inject(CHAT_MEMBERSHIP_READER) private readonly chatReader?: ChatMembershipReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChatReader?: TaskChatReader,
    @Optional()
    @Inject(CALENDAR_PRIVACY_READER)
    private readonly calendarPrivacyReader?: CalendarPrivacyReader,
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
      if (row.source_type === 'calendar_event') {
        return await this.isPrivateCalendarEvent(row.source_id);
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

  /**
   * Проверяет конфиденциальность задачи (включая задачи без проекта, `projectId = null`),
   * принадлежность к ограниченному типу и секретность проекта. При отсутствии портов — fail-closed.
   */
  private async isRestrictedTask(taskId: string): Promise<boolean> {
    if (
      !this.taskChatReader?.confidentialTaskIds ||
      !this.taskChatReader?.isPublicToProject ||
      !this.taskProjectReader
    ) {
      return true;
    }
    const confidential = await this.taskChatReader.confidentialTaskIds([taskId]);
    if (confidential.has(taskId)) return true;

    // Проверяем ограниченный тип задачи и конфиденциальность независимо от наличия проекта (fail-closed).
    const isPublic = await this.taskChatReader.isPublicToProject(taskId);
    if (!isPublic) return true;

    const projectId = await this.taskProjectReader.projectIdOf(taskId);
    if (!projectId) return false;
    if (this.taskProjectReader.publicProjectIdOf) {
      const publicProjectId = await this.taskProjectReader.publicProjectIdOf(taskId);
      if (publicProjectId === null) return true;
    }
    return this.isSecretProject(projectId);
  }

  /** Проверяет приватность встречи календаря; при отсутствии порта — fail-closed (`true`). */
  private async isPrivateCalendarEvent(eventId: string): Promise<boolean> {
    if (!this.calendarPrivacyReader) return true;
    return this.calendarPrivacyReader.isPrivateEvent(eventId);
  }

  /**
   * Проверяет, привязана ли беседа к конфиденциальному письму, задаче или каналу проекта.
   * При отсутствии порта или метаданных беседы — fail-closed (`true`).
   */
  private async isRestrictedConversation(conversationId: string): Promise<boolean> {
    if (!this.chatReader) return true;
    const [ref] = await this.chatReader.conversationRefs([conversationId]);
    if (!ref) return true;
    if (ref.letterId) return this.isConfidentialLetter(ref.letterId);
    if (ref.taskId) return this.isRestrictedTask(ref.taskId);
    // Для бесед проекта без projectId в ref применяем fail-closed маскирование (I8, #456).
    if (
      ref.type === 'project_channel' ||
      ref.type === 'project_chat' ||
      ref.type === 'project_node'
    ) {
      return true;
    }
    if (this.calendarPrivacyReader?.isPrivateConversation) {
      return this.calendarPrivacyReader.isPrivateConversation(conversationId);
    }
    return false;
  }
}
