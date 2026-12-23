import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { WorkflowActor } from '../../../core/ports/workflow-entity.port.js';
import type { NumberTarget } from '../../custom-fields/ports/number-host.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { TasksRepository } from './tasks.repository.js';

/** Проверяет, видима ли родительская задача актору для подстановки её атрибутов в номер
 *  с учётом как `confidential`, так и принадлежности скрытому секретному проекту (#1794). */
export function isParentTaskVisibleForNumbering(
  parent: {
    confidential?: boolean;
    projectId?: string | null;
    systemState?: string;
    creatorId: string;
    assigneeId: string;
    participants?: readonly { userId: string }[];
  } | null,
  actor: WorkflowActor | undefined,
  hiddenProjects: ReadonlySet<string>,
): boolean {
  if (!parent || !actor) return true;
  const isParticipant =
    parent.creatorId === actor.id ||
    parent.assigneeId === actor.id ||
    (parent.participants ?? []).some((person) => person.userId === actor.id);
  const inHiddenProject = Boolean(parent.projectId && hiddenProjects.has(parent.projectId));
  if (inHiddenProject) {
    return isParticipant && parent.systemState !== 'closed';
  }
  if (parent.confidential) {
    return isParticipant;
  }
  return true;
}

/**
 * Место счётчика новой/меняемой задачи (#630): папки снаружи, проект,
 * родитель, значения источников. Одна реализация на создание, смену типа
 * и шаг «Создать задачи по шаблону». При переданном `actor` фильтрует
 * значения конфиденциального родителя и скрытого секретного проекта.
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
    /** Актор для фильтрации скрытых источников (секретный проект, конфиденциальный родитель). */
    actor?: WorkflowActor;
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
  const scope =
    input.actor && typeof deps.projects.viewScopeFor === 'function'
      ? await deps.projects.viewScopeFor(input.actor, tx)
      : null;
  const hiddenProjects = new Set(scope?.hiddenProjectIds ?? []);
  const project = contexts.projects[0];
  const projectHidden = project ? hiddenProjects.has(project.id) : false;
  const parentVisible = isParentTaskVisibleForNumbering(parent, input.actor, hiddenProjects);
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
      project: project && !projectHidden ? project.values : null,
      parentTask: parentVisible
        ? ((parent?.customFields ?? null) as Record<string, unknown> | null)
        : null,
      folders: chain.map((node) => ({
        kindId: node.kindId,
        values: hiddenProjects.has(node.projectId) ? {} : node.values,
      })),
    },
  };
}
