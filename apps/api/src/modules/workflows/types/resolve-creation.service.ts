import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  effectiveCreationForm,
  isPreOpenBranchCondition,
  Permission,
  type AuthUser,
  type CreationForm,
  type ProcessType,
  type ResolveCreationBody,
  type ResolveCreationResponse,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  NIL_SYNTHETIC_HOST_ID,
  selectMatchingStartBranch,
} from '../../../core/workflows/start-branch-select.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../ports/process-catalog-reader.port.js';
import { maskCreationForm } from './process-type.mapper.js';

/**
 * Пре-резолв ветки старта и формы создания (#1808 Р7):
 * вычисляет pre-open ветки старта (`isPreOpenBranchCondition`) одним пакетным вызовом
 * `FORMULA_CELLS.evaluateBatch` по `(actor, projectId, nodeId, parentId)`.
 * Размещён в `WorkflowsPortsModule`, чтобы единый экземпляр обслуживал и HTTP
 * (`POST /workflows/types/:id/resolve-creation`), и окно/выполнение шага `create_tasks`.
 */
@Injectable()
export class ResolveCreationService {
  constructor(
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(FORMULA_CELLS) private readonly formulas: FormulaCells,
    @Optional() private readonly logger?: PinoLogger,
  ) {
    this.logger?.setContext(ResolveCreationService.name);
  }

  /**
   * HTTP-точка `POST /api/v1/workflows/types/:id/resolve-creation`:
   * проверяет видимость и право создания типа (403), видимость места (404 без оракула),
   * выбирает первую подходящую pre-open ветку и маскирует скрытые пресеты без `workflow.manage`.
   */
  async resolve(
    user: AuthUser,
    typeId: string,
    body: ResolveCreationBody,
  ): Promise<ResolveCreationResponse> {
    const type = await this.catalog.resolveType(typeId, {
      category: 'task',
      requireCreatable: true,
      actorId: user.id,
    });
    const stages = await this.catalog.liveStages(type.workflowId);
    const initial = stages.find((s) => s.isInitial) ?? stages[0];
    if (!initial) {
      throw new Error(`Workflow ${type.workflowId} has no live stages`);
    }
    const liveStageIds = new Set(stages.map((s) => s.id));
    const canManage = user.permissions.includes(Permission.WORKFLOW_MANAGE);
    const formatForm = (form: CreationForm): CreationForm =>
      canManage ? form : maskCreationForm(form);

    const hasContextPlace =
      body.projectId !== undefined || body.nodeId !== undefined || body.parentId !== undefined;
    const preOpenBranches = (type.startBranches ?? []).filter((branch) =>
      isPreOpenBranchCondition(branch.condition),
    );

    if (preOpenBranches.length === 0) {
      // Даже при 0 веток проверяем видимость переданного места, чтобы не было расхождения по 404.
      if (hasContextPlace && this.formulas.evaluateBatch) {
        await this.formulas.evaluateBatch('task', NIL_SYNTHETIC_HOST_ID, [], {
          actor: user,
          creation: {
            projectId: body.projectId ?? null,
            nodeId: body.nodeId ?? null,
            parentId: body.parentId ?? null,
          },
        });
      }
      return {
        branchId: null,
        branchName: null,
        targetStageId: initial.id,
        form: formatForm(effectiveCreationForm(type.creationForm, type.category)),
      };
    }

    const outcomes = this.formulas.evaluateBatch
      ? await this.formulas.evaluateBatch(
          'task',
          NIL_SYNTHETIC_HOST_ID,
          preOpenBranches.map((branch) => branch.condition),
          {
            actor: user,
            creation: {
              projectId: body.projectId ?? null,
              nodeId: body.nodeId ?? null,
              parentId: body.parentId ?? null,
            },
          },
        )
      : [];

    const matched = selectMatchingStartBranch(preOpenBranches, outcomes, {
      workflowId: type.workflowId,
      logger: this.logger,
    });
    if (!matched) {
      return {
        branchId: null,
        branchName: null,
        targetStageId: initial.id,
        form: formatForm(effectiveCreationForm(type.creationForm, type.category)),
      };
    }
    const targetStageId = liveStageIds.has(matched.toStageId) ? matched.toStageId : initial.id;
    const activeForm =
      matched.formMode === 'custom' && matched.form
        ? matched.form
        : effectiveCreationForm(type.creationForm, type.category);
    return {
      branchId: matched.id,
      branchName: matched.name,
      targetStageId,
      form: formatForm(activeForm),
    };
  }

  /**
   * Внутренний подбор эффективной формы для шага `create_tasks` (`StepInputs.formOf` и `formOverrides`, #1808 Р7):
   * при отсутствии pre-open веток с `custom`-формой возвращает базовую форму без обращений к формулам.
   */
  async resolveFormForContext(
    type: ProcessType,
    ctx: {
      actor?: ProjectActor;
      trustHost?: boolean;
      projectId?: string | null;
      nodeId?: string | null;
      parentId?: string | null;
      tx?: TransactionClient;
    },
  ): Promise<CreationForm> {
    const fallback = effectiveCreationForm(type.creationForm, type.category);
    const preOpenBranches = (type.startBranches ?? []).filter((branch) =>
      isPreOpenBranchCondition(branch.condition),
    );
    if (
      preOpenBranches.length === 0 ||
      !preOpenBranches.some((branch) => branch.formMode === 'custom' && branch.form) ||
      !this.formulas.evaluateBatch
    ) {
      return fallback;
    }
    try {
      const outcomes = await this.formulas.evaluateBatch(
        'task',
        NIL_SYNTHETIC_HOST_ID,
        preOpenBranches.map((branch) => branch.condition),
        {
          actor: ctx.actor,
          trustHost: ctx.trustHost,
          tx: ctx.tx,
          creation: {
            projectId: ctx.projectId ?? null,
            nodeId: ctx.nodeId ?? null,
            parentId: ctx.parentId ?? null,
          },
        },
      );
      const matched = selectMatchingStartBranch(preOpenBranches, outcomes, {
        workflowId: type.workflowId,
        logger: this.logger,
      });
      return matched && matched.formMode === 'custom' && matched.form ? matched.form : fallback;
    } catch {
      return fallback;
    }
  }
}
