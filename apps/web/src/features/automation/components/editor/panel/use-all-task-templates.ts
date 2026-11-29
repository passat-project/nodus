import { useQueries } from '@tanstack/react-query';
import type { ProcessType, TaskTemplate } from '@nodus/contracts';

import { taskTemplatesOptions } from '../../../api/task-templates-api.js';

/** Шаблоны всех живых типов задач (#436): выбор шаблона в шаге и имена во
 *  фразах. Включая архивные — имя шаблона в архиве фраза называет. */
export function useAllTaskTemplates(types: readonly ProcessType[]): TaskTemplate[] {
  const taskTypes = types.filter((type) => type.category === 'task' && type.archivedAt === null);
  const results = useQueries({
    queries: taskTypes.map((type) => taskTemplatesOptions(type.id, 'include')),
  });
  return results.flatMap((result) => result.data ?? []);
}
