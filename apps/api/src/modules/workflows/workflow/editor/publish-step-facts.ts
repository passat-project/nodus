import type { WorkflowDocument, WorkflowStep } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { FieldBindingTargetReader } from '../../../projects/ports/field-binding-targets.port.js';
import { TaskTemplatesRepository } from '../../templates/task-templates.repository.js';
import { ProcessTypesRepository } from '../../types/process-types.repository.js';
import { WorkflowRepository } from '../workflow.repository.js';

/** Факт шаблона задачи (#436) — форма `WorkflowStepFacts['templates']`. */
export interface StepTemplateFact {
  typeId: string;
  archived: boolean;
  assigneeKind: 'people' | 'picked' | 'picked_head' | 'ask' | null;
}

/**
 * Факты шагов (#634): для каждого типа из цели «Перевести по кнопке» — id
 * живых переходов его опубликованного маршрута и отдельно id коллективных
 * кнопок (#434): отметки ставит человек, шаг такую кнопку не нажимает (#448).
 */
export async function stepTransitionFactsOf(
  deps: {
    types: ProcessTypesRepository;
    workflows: WorkflowRepository;
    nodeKinds: FieldBindingTargetReader;
  },
  document: WorkflowDocument,
  tx: TransactionClient,
  opts?: { projectTypesOnly?: boolean },
): Promise<
  | {
      byType: ReadonlyMap<string, ReadonlySet<string>>;
      collective: ReadonlySet<string>;
    }
  | undefined
> {
  const typeIds = buttonTypeIdsOf(document);
  if (typeIds.length === 0) return undefined;
  const projectTypes = (await deps.nodeKinds.projectTypes?.()) ?? [];
  const projectWorkflowByType = new Map(
    projectTypes
      .filter((type): type is typeof type & { workflowId: string } => Boolean(type.workflowId))
      .map((type) => [type.id, type.workflowId] as const),
  );
  const byType = new Map<string, ReadonlySet<string>>();
  const collective = new Set<string>();
  const projectTypesOnly = opts?.projectTypesOnly === true;
  for (const typeId of typeIds) {
    // Типы проектов живут в `projectWorkflowByType`; `workflowIdOf` бросает
    // 404 для отсутствующего типа процесса, поэтому обязательно `.catch(() => null)`.
    const workflowId = projectTypesOnly
      ? (projectWorkflowByType.get(typeId) ?? null)
      : (projectWorkflowByType.get(typeId) ??
        (await deps.types.workflowIdOf(typeId).catch(() => null)));
    const workflow = workflowId ? await deps.workflows.load(workflowId, tx) : null;
    byType.set(typeId, new Set((workflow?.transitions ?? []).map((transition) => transition.id)));
    for (const transition of workflow?.transitions ?? []) {
      if (transition.press) collective.add(transition.id);
    }
  }
  return { byType, collective };
}

/**
 * Факты шаблонов задач (#436): id шаблона → его тип, архив и вид исполнителя.
 * Удалённый шаблон в карту не попадает — проверка ловит `step_template_unknown`.
 */
export async function stepTemplateFactsOf(
  deps: { templates: TaskTemplatesRepository },
  document: WorkflowDocument,
  tx: TransactionClient,
): Promise<ReadonlyMap<string, StepTemplateFact> | undefined> {
  const ids = templateIdsOf(document);
  if (ids.length === 0) return undefined;
  const facts = new Map<string, StepTemplateFact>();
  for (const id of ids) {
    const template = await deps.templates.findById(id, tx);
    if (!template) continue;
    facts.set(id, {
      typeId: template.typeId,
      archived: template.archivedAt !== null,
      assigneeKind: template.assignee?.kind ?? null,
    });
  }
  return facts;
}

/** typeId кнопок-целей шагов `transition` документа (вложенные — тоже). */
function buttonTypeIdsOf(document: WorkflowDocument): string[] {
  const ids = new Set<string>();
  const collect = (steps: readonly WorkflowStep[]): void => {
    for (const step of steps) {
      if (step.kind === 'for_each') {
        collect(step.steps);
      } else if (step.kind === 'transition' && step.to.kind === 'button' && step.to.typeId) {
        ids.add(step.to.typeId);
      }
    }
  };
  for (const steps of stepListsOf(document)) {
    collect(steps);
  }
  return [...ids];
}

/** id шаблонов шагов `create_tasks` документа (вложенные — тоже). */
function templateIdsOf(document: WorkflowDocument): string[] {
  const ids = new Set<string>();
  const collect = (steps: readonly WorkflowStep[]): void => {
    for (const step of steps) {
      if (step.kind === 'for_each') {
        collect(step.steps);
      } else if (step.kind === 'create_tasks' && step.templateId) {
        ids.add(step.templateId);
      }
    }
  };
  for (const steps of stepListsOf(document)) {
    collect(steps);
  }
  return [...ids];
}

/** Шаги всех владельцев документа: кнопки-переходы, действия (#633) и правила (#448). */
function stepListsOf(document: WorkflowDocument): readonly (readonly WorkflowStep[])[] {
  return [
    ...document.transitions.map((transition) => transition.rules.steps),
    ...(document.actions ?? []).map((action) => action.rules.steps),
    ...(document.rules ?? []).map((rule) => rule.steps),
  ];
}
