import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { WorkflowActor } from '../../../core/ports/workflow-entity.port.js';
import type { NumberTarget } from '../../custom-fields/ports/number-host.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { taskNumberTarget, type TaskNumberContext } from '../ports/number-host.provider.js';
import { isParentTaskVisibleForNumbering } from '../tasks/task-number-target.js';
import type { TasksQueryRepository } from '../tasks/tasks-query.repository.js';
import type { TasksRepository } from '../tasks/tasks.repository.js';

/** Цель нумерации задачи (#55): проект/узел/родитель и видимость родителя.
 *  Вынесено из адаптера (I5), чтобы файл движка не разрастался. */
export async function numberTaskTarget(
  deps: {
    tasks: TasksRepository;
    projects: ProjectReader;
    query: TasksQueryRepository;
  },
  tx: TransactionClient,
  taskId: string,
  actor: WorkflowActor,
): Promise<NumberTarget> {
  const task = await deps.tasks.findWithParticipants(taskId, tx);
  const [contexts, parentValues, parent] = await Promise.all([
    deps.projects.numberContext(
      task.projectId ? [task.projectId] : [],
      task.nodeId ? [task.nodeId] : [],
      tx,
    ),
    task.parentId ? deps.query.customFieldsOf([task.parentId], tx) : Promise.resolve(new Map()),
    task.parentId ? deps.tasks.findWithParticipants(task.parentId, tx) : Promise.resolve(null),
  ]);
  // Скрытый от актора секретный проект и конфиденциальный родитель не раскрывают
  // свои атрибуты вставками номера и в `details.example` (#630, #1794).
  const scope =
    typeof deps.projects.viewScopeFor === 'function'
      ? await deps.projects.viewScopeFor(actor, tx)
      : null;
  const hiddenProjects = new Set(scope?.hiddenProjectIds ?? []);
  const parentVisible = isParentTaskVisibleForNumbering(parent, actor, hiddenProjects);
  const context: TaskNumberContext = {
    projects: new Map(
      contexts.projects.map((project) => [
        project.id,
        hiddenProjects.has(project.id) ? { ...project, values: {} } : project,
      ]),
    ),
    nodes: new Map(
      contexts.nodes.map((node) => [
        node.id,
        hiddenProjects.has(node.projectId) ? { ...node, values: {} } : node,
      ]),
    ),
    parents: parentVisible
      ? new Map(
          [...parentValues].map(([id, values]) => [
            id,
            values !== null && typeof values === 'object'
              ? (values as Record<string, unknown>)
              : {},
          ]),
        )
      : new Map(),
  };
  return taskNumberTarget(
    {
      typeId: task.typeId,
      nodeId: task.nodeId,
      projectId: task.projectId,
      parentId: task.parentId,
      customFields: task.customFields,
    },
    context,
  );
}
