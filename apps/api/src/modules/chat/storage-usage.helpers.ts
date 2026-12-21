import type { StorageSource } from '@nodus/contracts';

import type { StoragePrivacyDomain } from '../../core/ports/storage-usage.port.js';

/** Строка вложения сообщения чата для классификации в «Хранилище» (#1238, #1709). */
export interface ChatAttachmentUsageRow {
  fileId: string;
  conversationId: string;
  type: string;
  title: string | null;
  letterId: string | null;
  taskId: string | null;
  projectId: string | null;
  userMin: string | null;
  userMax: string | null;
  deletedMessage: boolean;
}

/** Строка аватара беседы чата для классификации в «Хранилище» (#1238, #1709). */
export interface ChatAvatarUsageRow {
  fileId: string;
  id: string;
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

/** Классифицирует беседу сообщения в источник хранилища и безопасную подпись контекста. */
export function classifyConversation(row: ChatAttachmentUsageRow): {
  source: StorageSource;
  contextLabel: string;
} {
  if (row.type === 'direct') {
    const isNotes = row.userMin !== null && row.userMin === row.userMax;
    return { source: 'direct_chat', contextLabel: isNotes ? 'Избранное' : 'Личный чат' };
  }
  if (row.type === 'task') return { source: 'task', contextLabel: row.title ?? 'Чат задачи' };
  if (row.type === 'letter') {
    return { source: 'letter_chat', contextLabel: row.title ?? 'Чат письма' };
  }
  if (row.projectId !== null) {
    return { source: 'project', contextLabel: row.title ?? 'Проект' };
  }
  return { source: 'group_chat', contextLabel: row.title ?? 'Групповой чат' };
}

/** Определяет домены приватности вложения или аватара беседы (#1709). */
export function resolveRowPrivacyDomains(
  row: { letterId: string | null; taskId: string | null; projectId: string | null },
  conf: ConfidentialSets,
): StoragePrivacyDomain[] {
  const domains: StoragePrivacyDomain[] = [];
  if (row.letterId && conf.letters.has(row.letterId)) domains.push('letter_confidential');
  if (row.taskId && conf.tasks.has(row.taskId)) domains.push('private_task');
  if (
    (row.projectId && conf.projects.has(row.projectId)) ||
    (row.letterId && conf.letterSecretProjects.has(row.letterId))
  ) {
    domains.push('secret_project');
  }
  return domains;
}
