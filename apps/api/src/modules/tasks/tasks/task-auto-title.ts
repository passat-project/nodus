import {
  effectiveCreationForm,
  effectiveTaskCreationForm,
  isTitleHidden,
  type CreationForm,
  type CustomFieldValues,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FormulaTitleEvaluator } from '../../custom-fields/ports/formula-title.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { TasksRepository } from './tasks.repository.js';

/** Проверяет, настроена ли у формы скрытая формула автоназвания. */
function hasHiddenTitleFormula(form: CreationForm | null | undefined): boolean {
  return Boolean(form && isTitleHidden(form) && form.titleFormula);
}

/**
 * Пересчитывает скрытое автоназвание задачи (`hideTitle: true` + `titleFormula`)
 * после изменения полей, формул или типа задачи (BIZ-16, с учётом ветки старта #1808 Р6).
 * При отсутствии скрытого заголовка или формулы — no-op.
 */
export async function recomputeHiddenTaskTitle(args: {
  tx: TransactionClient;
  repo: TasksRepository;
  catalog: ProcessCatalogReader;
  titleEvaluator?: FormulaTitleEvaluator;
  taskId: string;
  typeId: string;
  actor: ProjectActor;
}): Promise<void> {
  const { tx, repo, catalog, titleEvaluator, taskId, typeId, actor } = args;
  if (!titleEvaluator) return;
  const type = await catalog.typeById(typeId);
  if (!type) return;
  const baseForm = effectiveCreationForm(type.creationForm, type.category);
  const anyBranchHasFormula = (type.startBranches ?? []).some(
    (branch) => branch.formMode === 'custom' && hasHiddenTitleFormula(branch.form),
  );
  if (!hasHiddenTitleFormula(baseForm) && !anyBranchHasFormula) return;

  const fresh = await repo.findWithParticipants(taskId, tx);
  const form = effectiveTaskCreationForm(type, fresh.creationBranchId);
  if (!isTitleHidden(form) || !form.titleFormula) return;
  const stage = await catalog.findLiveStage(fresh.stageId, tx);
  const evaluated = await titleEvaluator.evaluateTitle(
    {
      ast: form.titleFormula,
      hostKind: 'task',
      hostData: {
        kind: 'task',
        id: fresh.id,
        values: (fresh.customFields ?? {}) as CustomFieldValues,
        system: {
          title: fresh.title,
          number: fresh.number,
          deadline: fresh.deadline?.toISOString() ?? null,
          createdAt: fresh.createdAt.toISOString(),
          stage: stage?.name ?? '',
          assignee: fresh.assigneeId,
          creator: fresh.creatorId,
        },
        projectId: fresh.projectId,
        parentId: fresh.parentId,
        nodeId: fresh.nodeId,
        placeId: type.id,
        confidential: fresh.confidential,
      },
      actor,
    },
    tx,
  );
  const nextTitle = (evaluated ?? `${type.name} №${fresh.number}`).slice(0, 200);
  if (nextTitle !== fresh.title) {
    await repo.updateFields(tx, taskId, { title: nextTitle });
  }
}
