import {
  ErrorCode,
  PROJECT_EVENTS,
  type AuthUser,
  type ProjectSchemeDocument,
  type UpdateProjectInstanceSchemeBody,
  type WorkflowDocument,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { TaskOriginReader } from '../../tasks/ports/task-origin-reader.port.js';
import type { ProjectWorkflowBridge } from '../../workflows/ports/project-workflow-bridge.port.js';
import { projectAudience } from '../project-audience.js';
import type { ProjectNodesRepository } from '../project-nodes.repository.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectRow, ProjectsRepository } from '../projects.repository.js';
import { computeSchemeCardProgress } from './scheme-graph.helpers.js';
import { mergeFiredEdgeIds } from './scheme-instance.helpers.js';
import { remapProjectSchemeIds } from './scheme-remap.js';

/** Загружает пройденные стадии, сработавшие/завершённые карточки и связи схемы проекта. */
export async function loadProjectSchemeProgress(
  deps: {
    nodes: ProjectNodesRepository;
    taskOrigins: TaskOriginReader;
    workflowBridge: ProjectWorkflowBridge;
    txRunner: TransactionRunner;
  },
  project: { id: string; workflowId: string; stageId: string },
  scheme: ProjectSchemeDocument,
  tx?: Prisma.TransactionClient,
) {
  const passed = (t: Prisma.TransactionClient) =>
    deps.workflowBridge.passedStageIdsOfProject?.(t, project.id, project.stageId) ??
    Promise.resolve([]);
  const [projectNodes, projectTasks, rawFiredEdges, passedStageIds] = await Promise.all([
    deps.nodes.listByProject(project.id, tx),
    deps.taskOrigins.projectSchemeTasks?.(project.id, tx) ?? Promise.resolve([]),
    deps.workflowBridge.firedSchemeEdgeIds?.(project.workflowId, tx) ?? Promise.resolve([]),
    tx ? passed(tx) : deps.txRunner.run(passed),
  ]);
  const progress = computeSchemeCardProgress(scheme, projectTasks, projectNodes);
  return {
    projectNodes,
    passedStageIds,
    ...progress,
    firedEdgeIds: mergeFiredEdgeIds(rawFiredEdges, projectTasks, scheme),
  };
}

/** Сохраняет экземплярный маршрут (или инкрементирует его версию) и возвращает обновлённую схему и документ маршрута. */
export async function saveSchemeWorkflowAndReadCurrent(params: {
  workflowBridge: ProjectWorkflowBridge;
  tx: Prisma.TransactionClient;
  projectId: string;
  workflowId: string;
  currentStageId: string;
  passedStageIds: readonly string[];
  canManageProject: boolean;
  user: AuthUser;
  body: UpdateProjectInstanceSchemeBody;
}): Promise<{ effectiveScheme: ProjectSchemeDocument; workflowDoc: WorkflowDocument }> {
  const {
    workflowBridge,
    tx,
    projectId,
    workflowId,
    currentStageId,
    passedStageIds,
    canManageProject,
    user,
    body,
  } = params;
  let effectiveScheme: ProjectSchemeDocument = body.scheme;
  if (body.workflow && workflowBridge.saveProjectInstanceWorkflow) {
    const saved = await workflowBridge.saveProjectInstanceWorkflow(
      tx,
      workflowId,
      body.workflow,
      user,
      {
        projectId,
        baseVersion: body.baseVersion!,
        passedStageIds,
        currentStageId,
        canManageProject,
      },
    );
    effectiveScheme = remapProjectSchemeIds(
      body.scheme,
      saved.stageIdMap,
      saved.transitionIdMap,
      saved.actionIdMap,
    );
  } else if (workflowBridge.bumpProjectInstanceWorkflowVersion) {
    // Optimistic concurrency на каждом сохранении схемы, даже без изменения документа маршрута.
    await workflowBridge.bumpProjectInstanceWorkflowVersion(
      tx,
      workflowId,
      projectId,
      body.baseVersion,
    );
  }
  const currentWorkflow = await workflowBridge.getProjectInstanceWorkflow?.(workflowId, false, tx);
  if (!currentWorkflow) throw DomainException.notFound('Project workflow not found');
  return { effectiveScheme, workflowDoc: currentWorkflow.document };
}

/** Проверяет корректность очистки дерева папок при `folderTree === null`. */
export function assertFolderTreeClearAllowed(
  projectId: string,
  folderTree: UpdateProjectInstanceSchemeBody['folderTree'],
  projectNodes: readonly { treeNodeId?: string | null }[],
): void {
  if (folderTree === null && projectNodes.some((n) => n.treeNodeId !== null)) {
    throw new DomainException(
      ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
      'Cannot clear folder tree while project folders bound to tree nodes exist',
      { projectId },
      409,
    );
  }
}

/** Записывает схему/дерево в проект и эмитит `project.scheme_updated` в историю. */
export async function persistSchemeAndEmitUpdate(params: {
  projects: ProjectsRepository;
  participants: ProjectParticipantsRepository;
  eventBus: EventBus;
  tx: Prisma.TransactionClient;
  userId: string;
  project: ProjectRow;
  body: UpdateProjectInstanceSchemeBody;
  effectiveScheme: ProjectSchemeDocument;
}): Promise<void> {
  const { projects, participants, eventBus, tx, userId, project, body, effectiveScheme } = params;
  await projects.update(tx, project.id, {
    schemeJson: effectiveScheme as unknown as Prisma.InputJsonValue,
    ...(body.folderTree !== undefined
      ? {
          folderTreeJson:
            body.folderTree === null
              ? Prisma.JsonNull
              : (body.folderTree as unknown as Prisma.InputJsonValue),
        }
      : {}),
  });
  const audience = [...new Set([...(await projectAudience(participants, project, tx)), userId])];
  await eventBus.emit(
    tx,
    PROJECT_EVENTS.SCHEME_UPDATED,
    {
      projectId: project.id,
      reason: body.reason,
      cardsCount: effectiveScheme.cards.length,
      edgesCount: effectiveScheme.edges.length,
      audience,
    },
    { actorId: userId, aggregateType: 'project', aggregateId: project.id },
  );
}
