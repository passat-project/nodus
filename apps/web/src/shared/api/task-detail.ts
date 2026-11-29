import type { TaskDetail } from '@nodus/contracts';

import { api } from '../api-client.js';

/**
 * Деталь задачи для общих потребителей вне фичи задач (#863): чату нужен
 * проект задачи, чтобы подставить его в окно «Создать задачу». Кэш — по
 * каноническому ключу `tasksKeys.detail(id)`, поэтому карточка задачи и чат
 * не дублируют запрос; проект в детали уже замаскирован правами зрителя.
 */
export function fetchTaskDetail(id: string): Promise<TaskDetail> {
  return api<TaskDetail>(`/tasks/${id}`);
}
