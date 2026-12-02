import type { TaskListItem } from '@nodus/contracts';
import { lockFieldFilled } from '@nodus/contracts';

import { demoMessages } from '../../../../shared/mocks/data/chat.js';
import { taskDetailOf } from '../../../../shared/mocks/data/tasks.js';

/** Живые вложения сообщений (файлы итога — вложения чата задачи, #252).
 *  #965: выбранные вложения уточняют набор; пусто — все файлы сообщений. */
export function fileCount(
  messageIds: readonly string[],
  attachmentIds: readonly string[] = [],
): number {
  const ids = new Set(messageIds);
  const files = demoMessages
    .filter((m) => ids.has(m.id) && !m.deletedAt)
    .flatMap((m) =>
      m.attachments.filter((a) => a.kind === 'image' || a.kind === 'video' || a.kind === 'file'),
    );
  if (attachmentIds.length === 0) return files.length;
  const selected = new Set(attachmentIds);
  return files.filter((attachment) => selected.has(attachment.id)).length;
}

/** Заполненность поля карточки — грамматика общая с сервером (#496, Р4, В10). */
export function fieldFilled(task: TaskListItem, field: string): boolean {
  const detail = taskDetailOf(task);
  return lockFieldFilled(field, {
    description: detail.description,
    deadline: task.deadline,
    assigneeId: task.assignee?.id ?? null,
    plannedMinutes: detail.plannedMinutes,
    hasResult: Boolean(detail.result?.text.trim()),
    customFields: task.customFields,
  });
}
