import { Permission, type ProjectRole } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  WorkflowActor,
  WorkflowActorSubject,
} from '../../../core/ports/workflow-entity.port.js';
import type { ChatMessageAccess } from '../../chat/message-access.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type {
  OpenRoundBatchState,
  WorkflowPress,
} from '../../workflows/press/workflow-press.port.js';
import { actorRoles, buildTaskAccessOptions, taskAccess } from '../access/task-access.js';
import type { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
import type { TaskDeciders } from '../access/task-deciders.service.js';
import type { TaskFactsRepository } from '../tasks/task-facts.repository.js';
import type { TasksRepository } from '../tasks/tasks.repository.js';

/** Зависимости батч-сборки субъектов задач для движка маршрутов (PERF-01). */
export interface TaskSubjectBatchDeps {
  tasks: TasksRepository;
  facts: TaskFactsRepository;
  customFields: CustomFieldRegistry;
  deciders: TaskDeciders;
  projects: ProjectReader;
  press: WorkflowPress;
  messages: ChatMessageAccess;
  attachments?: TaskAttachmentsRepository;
}

/**
 * Собирает `WorkflowActorSubject` для всей страницы задач за фиксированное число
 * батч-запросов (вместо N×10 SQL в цикле, аудит PERF-01).
 */
export async function buildTaskSubjectsBatch(
  deps: TaskSubjectBatchDeps,
  tx: TransactionClient,
  taskIds: readonly string[],
  actor: WorkflowActor,
): Promise<Map<string, WorkflowActorSubject>> {
  const result = new Map<string, WorkflowActorSubject>();
  if (taskIds.length === 0) return result;

  const taskRows = await deps.tasks.findManyWithParticipants(taskIds, tx);
  if (taskRows.length === 0) return result;

  const loadedIds = taskRows.map((t) => t.id);
  const projectIds = [
    ...new Set(taskRows.map((t) => t.projectId).filter((id): id is string => Boolean(id))),
  ];
  const typeIds = [...new Set(taskRows.map((t) => t.typeId))];

  // Параллельные батч-запросы на всю страницу: факты гейтов, роли проектов,
  // открытые раунды сбора и определения кастомных полей по уникальным типам.
  const [factsByTask, rolesByProject, pressStatesByTask, defsEntries] = await Promise.all([
    deps.facts.gateFactsBatch(taskRows, tx),
    projectIds.length > 0
      ? deps.projects.rolesIn(actor.id, projectIds, tx)
      : Promise.resolve<Record<string, ProjectRole[]>>({}),
    deps.press.openRoundStatesBatch
      ? deps.press.openRoundStatesBatch(tx, 'task', loadedIds, actor.id)
      : Promise.resolve<Map<string, OpenRoundBatchState> | null>(null),
    Promise.all(
      typeIds.map(async (typeId) => {
        const defs = await deps.customFields.definitions(
          { target: { kind: 'process_type', id: typeId } },
          tx,
        );
        return [typeId, new Set(defs.map((d) => d.id))] as const;
      }),
    ),
  ]);

  const activeFieldsByType = new Map(defsEntries);
  const bypassConditions = actor.permissions.includes(Permission.TASK_MANAGE_ANY);
  const canOverrideGates = actor.permissions.includes(Permission.TASK_OVERRIDE_GATE);

  // Один батч-запрос живых прямых файлов результатов на всю страницу задач (0 N+1, #1848).
  const directTasksWithFiles: string[] = [];
  const allResultFileIds = new Set<string>();
  for (const [tId, f] of factsByTask) {
    if (f.resultFileIds && f.resultFileIds.length > 0) {
      directTasksWithFiles.push(tId);
      for (const fid of f.resultFileIds) allResultFileIds.add(fid);
    }
  }
  const liveDirectByTask = new Map<string, Set<string>>();
  if (directTasksWithFiles.length > 0 && deps.attachments) {
    if (typeof deps.attachments.findLiveByTasksAndFileIds === 'function') {
      const liveRows = await deps.attachments.findLiveByTasksAndFileIds(
        directTasksWithFiles,
        [...allResultFileIds],
        tx,
      );
      for (const row of liveRows) {
        const set = liveDirectByTask.get(row.taskId) ?? new Set<string>();
        set.add(row.fileId);
        liveDirectByTask.set(row.taskId, set);
      }
    } else {
      await Promise.all(
        directTasksWithFiles.map(async (tId) => {
          const ids = factsByTask.get(tId)?.resultFileIds ?? [];
          const rows = await deps.attachments!.findLiveByTaskAndFileIds(tId, ids, tx);
          liveDirectByTask.set(tId, new Set(rows.map((r) => r.fileId)));
        }),
      );
    }
  }

  for (const task of taskRows) {
    const roles = actorRoles(task, actor.id);
    const projectRoleList = task.projectId ? (rolesByProject[task.projectId] ?? []) : [];
    const projectRoles = new Set<ProjectRole>(projectRoleList);
    // Руководитель и помощник проекта получают уровень постановщика (как TaskProjectRights).
    if (projectRoles.has('manager') || projectRoles.has('assistant')) {
      roles.add('creator');
    }

    const facts = factsByTask.get(task.id);
    if (!facts) continue;
    const { resultMessageIds, resultAttachmentIds, resultFileIds = [], ...gateFacts } = facts;

    // Считаем вложения итога только если у задачи вообще есть ревизия с сообщениями/файлами.
    const chatResultFileCount =
      resultMessageIds.length > 0 || resultAttachmentIds.length > 0
        ? await deps.messages.countResultAttachments(
            task.id,
            resultMessageIds,
            resultAttachmentIds,
            tx,
          )
        : 0;
    const liveDirectSet = liveDirectByTask.get(task.id);
    const directResultFileCount =
      resultFileIds.length > 0
        ? deps.attachments
          ? resultFileIds.filter((fid) => liveDirectSet?.has(fid)).length
          : resultFileIds.length
        : 0;
    const resultFileCount = chatResultFileCount + directResultFileCount;

    const deciderContext = await deps.deciders.contextFor(
      tx,
      {
        id: task.id,
        workflowId: task.workflowId,
        stageId: task.stageId,
        systemState: task.systemState,
        creatorId: task.creatorId,
        assigneeId: task.assigneeId,
        projectId: task.projectId,
        confidential: task.confidential,
        customFields: task.customFields as Record<string, unknown>,
      },
      actor.id,
    );

    const pressState: OpenRoundBatchState = pressStatesByTask
      ? (pressStatesByTask.get(task.id) ?? {
          hasOpenRound: false,
          submittableTransitionIds: new Set<string>(),
          openRound: null,
          inOpenPress: false,
        })
      : {
          hasOpenRound: await deps.press.hasOpenRound(tx, 'task', task.id),
          submittableTransitionIds: await deps.press.submittableTransitionIds(
            tx,
            'task',
            task.id,
            actor.id,
          ),
          openRound: null,
          inOpenPress: deps.press.isParticipantInOpenRound
            ? await deps.press.isParticipantInOpenRound(tx, 'task', task.id, actor.id, task.stageId)
            : false,
        };
    // Раунд на паузе («Отложена») сохранён в БД для возврата, но к текущей стадии не относится (#1360).
    const activePress =
      pressState.openRound && pressState.openRound.stageId === task.stageId
        ? {
            transitionId: pressState.openRound.transitionId,
            transitionName: pressState.openRound.transitionName,
            pressed: pressState.openRound.pressed,
            total: pressState.openRound.total,
            canSubmit: pressState.openRound.canSubmit,
            myState: pressState.openRound.myState,
          }
        : undefined;
    const stagePressIds =
      pressState.openRound && pressState.openRound.stageId !== task.stageId
        ? new Set<string>()
        : pressState.submittableTransitionIds;

    // Условие `press_participant` (#1440): открытый раунд или завершённый раунд текущей стадии.
    const inOpenPress = pressState.hasOpenRound
      ? Boolean(pressState.inOpenPress)
      : Boolean(
          pressState.completedStageId === task.stageId && pressState.completedStageActorParticipant,
        ) || Boolean(pressState.inOpenPress);

    const access = taskAccess(roles, actor.permissions, buildTaskAccessOptions(task));
    result.set(task.id, {
      workflowId: task.workflowId,
      typeId: task.typeId,
      stageId: task.stageId,
      roles: new Set<string>(roles),
      bypassConditions,
      canOverrideGates,
      actsWithoutConditions: roles.has('creator') || roles.has('assignee'),
      windowAccess: {
        canEdit: access.canEdit,
        canEditCustomFields: access.canEditCustomFields,
        canDelegate: access.canDelegate,
        canLogTime: access.canLogTime,
        canCheck: access.canCheck,
      },
      ...(deciderContext
        ? {
            deciderFacts: deciderContext.facts,
            vacantDeciderTransitionIds: deciderContext.vacantTransitionIds,
          }
        : {}),
      ...(stagePressIds.size > 0 ? { pressTransitionIds: stagePressIds } : {}),
      ...(activePress ? { activePress } : {}),
      ...(pressState.completedStageId
        ? { completedPressStageId: pressState.completedStageId }
        : {}),
      pressRoundExists: pressState.hasOpenRound,
      inOpenPress,
      projectRoles,
      facts: {
        ...gateFacts,
        activeCustomFieldIds: activeFieldsByType.get(task.typeId) ?? new Set(),
        resultFileCount,
      },
    });
  }

  return result;
}
