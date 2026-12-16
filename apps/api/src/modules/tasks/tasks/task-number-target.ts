import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { NumberTarget } from '../../custom-fields/ports/number-host.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { TasksRepository } from './tasks.repository.js';

/**
 * Место счётчика новой/меняемой задачи (#630): папки снаружи, проект,
 * родитель, значения источников. Одна реализация на создание, смену типа
 * и шаг «Создать задачи по шаблону».
 */
export async function taskNumberTarget(
  deps: { projects: ProjectReader; repo: TasksRepository },
  tx: TransactionClient,
  input: {
    typeId: string;
    nodeId: string | null;
    projectId: string | null;
    parentId: string | null;
    customFields: Record<string, unknown>;
  },
): Promise<NumberTarget> {
  const [contexts, parent] = await Promise.all([
    deps.projects.numberContext(
      input.projectId ? [input.projectId] : [],
      input.nodeId ? [input.nodeId] : [],
      tx,
    ),
    input.parentId ? deps.repo.findWithParticipants(input.parentId, tx) : Promise.resolve(null),
  ]);
  const project = contexts.projects[0];
  const byId = new Map(contexts.nodes.map((node) => [node.id, node]));
  const chain: typeof contexts.nodes = [];
  let current = input.nodeId ? byId.get(input.nodeId) : undefined;
  while (current) {
    chain.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return {
    host: 'task',
    typeId: input.typeId,
    folders: chain.map((node) => ({ id: node.id, kindId: node.kindId })),
    projectId: project?.id ?? null,
    portfolioId: project?.portfolioId ?? null,
    projectTypeId: project?.typeId ?? null,
    parentTaskId: input.parentId,
    sources: {
      self: input.customFields,
      project: project?.values ?? null,
      parentTask: (parent?.customFields ?? null) as Record<string, unknown> | null,
      folders: chain.map((node) => ({ kindId: node.kindId, values: node.values })),
    },
  };
}
