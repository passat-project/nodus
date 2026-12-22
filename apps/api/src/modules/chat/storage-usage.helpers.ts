import type { StorageSource } from '@nodus/contracts';

import type { StoragePrivacyDomain } from '../../core/ports/storage-usage.port.js';

/** Строка вложения сообщения чата для классификации в «Хранилище» (#1238, #1709, #1711). */
export interface ChatAttachmentUsageRow {
  fileId: string;
  conversationId: string;
  type: string;
  visibility?: string | null;
  title: string | null;
  letterId: string | null;
  taskId: string | null;
  projectId: string | null;
  userMin: string | null;
  userMax: string | null;
  deletedMessage: boolean;
}

/** Строка аватара беседы чата для классификации в «Хранилище» (#1238, #1709, #1711). */
export interface ChatAvatarUsageRow {
  fileId: string;
  id: string;
  type?: string | null;
  visibility?: string | null;
  title: string | null;
  projectId: string | null;
  letterId: string | null;
  taskId: string | null;
}

/** Сводка множеств приватных сущностей (писем, задач, секретных проектов) для батча чата. */
export interface ConfidentialSets {
  letters: Set<string>;
  letterSecretProjects: Set<string>;
  tasks: Set<string>;
  projects: Set<string>;
}

/**
 * Классифицирует беседу сообщения в источник хранилища и безопасную подпись контекста (#1711).
 * Для конфиденциальных бесед и закрытых групповых чатов/каналов сырой `title`
 * не раскрывается (используется нейтральная метка категории).
 */
export function classifyConversation(
  row: ChatAttachmentUsageRow,
  confidential = false,
): {
  source: StorageSource;
  contextLabel: string;
} {
  if (row.type === 'direct') {
    const isNotes = row.userMin !== null && row.userMin === row.userMax;
    return { source: 'direct_chat', contextLabel: isNotes ? 'Избранное' : 'Личный чат' };
  }
  if (row.type === 'task') {
    return {
      source: 'task',
      contextLabel: confidential ? 'Чат задачи' : (row.title ?? 'Чат задачи'),
    };
  }
  if (row.type === 'letter') {
    return {
      source: 'letter_chat',
      contextLabel: confidential ? 'Чат письма' : (row.title ?? 'Чат письма'),
    };
  }
  if (row.projectId !== null) {
    return { source: 'project', contextLabel: confidential ? 'Проект' : (row.title ?? 'Проект') };
  }
  const hideClosedGroupTitle = confidential || row.visibility === 'closed';
  return {
    source: 'group_chat',
    contextLabel: hideClosedGroupTitle ? 'Закрытый групповой чат' : (row.title ?? 'Групповой чат'),
  };
}

/** Определяет домены приватности вложения или аватара беседы (fail-closed для битых ссылок, #1709, #1711). */
export function resolveRowPrivacyDomains(
  row: {
    type?: string | null;
    letterId: string | null;
    taskId: string | null;
    projectId: string | null;
  },
  conf: ConfidentialSets,
): StoragePrivacyDomain[] {
  const domains: StoragePrivacyDomain[] = [];
  if (
    (row.letterId && conf.letters.has(row.letterId)) ||
    (row.type === 'letter' && !row.letterId)
  ) {
    domains.push('letter_confidential');
  }
  if ((row.taskId && conf.tasks.has(row.taskId)) || (row.type === 'task' && !row.taskId)) {
    domains.push('private_task');
  }
  if (
    (row.projectId && conf.projects.has(row.projectId)) ||
    (row.letterId && conf.letterSecretProjects.has(row.letterId)) ||
    ((row.type === 'project_chat' || row.type === 'project_node') && !row.projectId)
  ) {
    domains.push('secret_project');
  }
  return domains;
}
