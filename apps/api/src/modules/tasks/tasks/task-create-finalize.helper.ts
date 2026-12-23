import type { CreationForm, ProcessType } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { FormulaTitleEvaluator } from '../../custom-fields/ports/formula-title.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { CatalogStage } from '../../workflows/ports/process-catalog-reader.port.js';
import {
  invalidateAllTaskDecidersCaches,
  type TaskDeciders,
} from '../access/task-deciders.service.js';
import type { CreatedTaskRow } from './task-create.mapper.js';
import type { TasksRepository } from './tasks.repository.js';

/** Хелперы финализации созданной задачи: выдача номеров, формулы привязки, авто-заголовок и решающие. */

/** Вычисляет скрытый заголовок созданной задачи по `titleFormula` или фолбэку «Тип №номер» (#437, #1808). */
export async function resolveAutoCreatedTitle(params: {
  tx: TransactionClient;
  activeForm: CreationForm;
  titleEvaluator?: FormulaTitleEvaluator;
  type: ProcessType;
  created: CreatedTaskRow;
  values: Record<string, unknown>;
  startStageName: string;
  assigneeId: string;
  authorId: string;
  actor: ProjectActor;
}): Promise<string> {
  const {
    tx,
    activeForm,
    titleEvaluator,
    type,
    created,
    values,
    startStageName,
    assigneeId,
    authorId,
    actor,
  } = params;
  const evaluated =
    activeForm.titleFormula && titleEvaluator
      ? await titleEvaluator.evaluateTitle(
          {
            ast: activeForm.titleFormula,
            hostKind: 'task',
            hostData: {
              kind: 'task',
              id: created.id,
              values: values as never,
              system: {
                title: type.name,
                number: created.number,
                deadline: created.deadline?.toISOString() ?? null,
                createdAt: created.createdAt.toISOString(),
                stage: startStageName,
                assignee: assigneeId,
                creator: authorId,
              },
              projectId: created.projectId,
              parentId: created.parentId,
              nodeId: created.nodeId,
              placeId: type.id,
              confidential: created.confidential,
            },
            actor,
          },
          tx,
        )
      : null;
  return (evaluated ?? `${type.name} №${created.number}`).slice(0, 200);
}

/** Вычисляет решающих и ролевых держателей кнопок стартового статуса с инвалидацией кэша (#1616, #1808). */
export async function resolveStartStageDeciders(params: {
  tx: TransactionClient;
  targetIsInitial: boolean;
  finalSystemState: string;
  startStage: Pick<CatalogStage, 'id' | 'systemState'>;
  task: CreatedTaskRow;
  authorId: string;
  assigneeId: string;
  deciders?: Pick<TaskDeciders, 'idsForStage'>;
  holdersAdded?: readonly string[] | null;
}): Promise<{ deciderIds: string[]; roleActionUserIds: string[] }> {
  const {
    tx,
    targetIsInitial,
    finalSystemState,
    startStage,
    task,
    authorId,
    assigneeId,
    deciders,
    holdersAdded,
  } = params;
  const deciderIds =
    targetIsInitial && finalSystemState !== 'closed' && deciders
      ? (
          await deciders.idsForStage(
            tx,
            {
              id: task.id,
              workflowId: task.workflowId,
              stageId: startStage.id,
              systemState: startStage.systemState,
              creatorId: authorId,
              assigneeId,
              projectId: task.projectId,
              confidential: task.confidential,
              customFields: (task.customFields ?? {}) as Record<string, unknown>,
            },
            { id: startStage.id, systemState: startStage.systemState },
          )
        ).slice(0, 200)
      : [];
  const deciderSet = new Set(deciderIds);
  const roleActionUserIds =
    targetIsInitial && finalSystemState !== 'closed' && holdersAdded
      ? holdersAdded.filter((uid) => !deciderSet.has(uid)).slice(0, 200)
      : [];
  // Новая задача может сразу появиться у решающих — post-commit сброс TTL-кэша (#1616).
  if (deciderIds.length > 0) invalidateAllTaskDecidersCaches(deciderIds);
  return { deciderIds, roleActionUserIds };
}

/** Выдаёт кастомные номера, материализует формулы привязки и вычисляет скрытый заголовок задачи (#437, #630, BIZ-08). */
export async function finalizeCreatedNumbersAndTitle(params: {
  tx: TransactionClient;
  repo: Pick<TasksRepository, 'updateFields'>;
  formulas?: Pick<FormulaCells, 'computeBindingValues'>;
  titleEvaluator?: FormulaTitleEvaluator;
  type: ProcessType;
  created: CreatedTaskRow;
  customFields: Record<string, unknown>;
  issueNumbers: (tx: TransactionClient, id: string) => Promise<Record<string, unknown>>;
  needsAutoTitle: boolean;
  activeForm: CreationForm;
  startStageName: string;
  assigneeId: string;
  authorId: string;
  actor: ProjectActor;
}): Promise<CreatedTaskRow> {
  const {
    tx,
    repo,
    formulas,
    titleEvaluator,
    type,
    created,
    customFields,
    issueNumbers,
    needsAutoTitle,
    activeForm,
    startStageName,
    assigneeId,
    authorId,
    actor,
  } = params;
  const numbers = await issueNumbers(tx, created.id);
  let withNumbers: Record<string, unknown> =
    Object.keys(numbers).length > 0 ? { ...customFields, ...numbers } : { ...customFields };
  let fieldsUpdated = Object.keys(numbers).length > 0;
  if (fieldsUpdated) {
    // Записываем выданные номера до вычисления формул привязки, чтобы формулы их видели.
    await repo.updateFields(tx, created.id, { customFields: withNumbers as never });
  }
  // BIZ-08: материализуем формулы привязки типа в `custom_fields` при создании задачи.
  if (formulas?.computeBindingValues) {
    const bound = await formulas.computeBindingValues(tx, 'task', created.id, {
      placeId: type.id,
    });
    if (bound.changedFields.length > 0) {
      withNumbers = { ...withNumbers };
      for (const fieldId of bound.changedFields) {
        const val = bound.values[fieldId];
        if (val !== null && val !== undefined) withNumbers[fieldId] = val;
        else delete withNumbers[fieldId];
      }
      fieldsUpdated = true;
    }
  }
  let resolvedTitle = created.title;
  if (needsAutoTitle) {
    // Скрытое название (#437, #1808): вычисляем формулу активной формы уже после
    // сохранения полей и выдачи системного/кастомных номеров; при пустоте/ошибке — «Тип №номер».
    resolvedTitle = await resolveAutoCreatedTitle({
      tx,
      activeForm,
      titleEvaluator,
      type,
      created,
      values: withNumbers,
      startStageName,
      assigneeId,
      authorId,
      actor,
    });
  }
  if (fieldsUpdated || needsAutoTitle) {
    await repo.updateFields(tx, created.id, {
      ...(fieldsUpdated ? { customFields: withNumbers as never } : {}),
      ...(needsAutoTitle ? { title: resolvedTitle } : {}),
    });
  }
  return {
    ...created,
    ...(fieldsUpdated ? { customFields: withNumbers as never } : {}),
    ...(needsAutoTitle ? { title: resolvedTitle } : {}),
  };
}
