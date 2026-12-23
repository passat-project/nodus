import {
  DEFAULT_GATE_OVERRIDE,
  workflowRuleSchema,
  workflowStartBranchSchema,
  type WorkflowDocument,
  type WorkflowDraftAction,
  type WorkflowRule,
  type WorkflowStartBranch,
} from '@nodus/contracts';
import { z } from 'zod';

import { maskCreationForm } from '../../types/process-type.mapper.js';
import { liveLayout } from './layout.js';
import type { LoadedWorkflow } from '../workflow.repository.js';

/** Опубликованные правила (#448) разбираются общей схемой: битая строка в
 *  базе не должна ломать чтение документа (публикация пишет только
 *  проверенный документ). */
function publishedRulesOf(raw: unknown): WorkflowRule[] {
  const parsed = z.array(workflowRuleSchema).safeParse(raw ?? []);
  return parsed.success ? parsed.data : [];
}

/** Опубликованные условные ветки старта (#1808): толерантный разбор JSONB. */
export function publishedStartBranchesOf(raw: unknown): WorkflowStartBranch[] {
  const parsed = z.array(workflowStartBranchSchema).safeParse(raw ?? []);
  return parsed.success ? parsed.data : [];
}

/** Маскировка скрытых пресетов в custom-формах веток старта без `workflow.manage` (#1808 Р5). */
function maskStartBranches(
  branches: readonly WorkflowStartBranch[],
  maskPresets?: boolean,
): WorkflowStartBranch[] {
  if (!maskPresets) return [...branches];
  return branches.map((branch) =>
    branch.formMode === 'custom' && branch.form
      ? { ...branch, form: maskCreationForm(branch.form) }
      : branch,
  );
}

/** Документ живого маршрута → документ контракта (+ раскладка холста).
 *  `maskPresets` — читателю без `workflow.manage`: значения скрытых полей
 *  формы не отдаются (признак «поле скрыто» сохраняется, #432 security).
 *  `maskOverride` — там же: настройка обхода проверок (#635) заменяется
 *  умолчанием — список допущенных к обходу сотрудников видят только
 *  настройщики процессов (security-ревью #635). */
export function documentOf(
  row: LoadedWorkflow,
  layout?: unknown,
  creation?: unknown,
  opts: { maskPresets?: boolean; maskOverride?: boolean } = {},
  rules?: unknown,
  startBranchesRaw?: unknown,
): WorkflowDocument {
  const form = creation as WorkflowDocument['creation'];
  const startBranches = maskStartBranches(
    publishedStartBranchesOf(startBranchesRaw),
    opts.maskPresets,
  );
  const rulesOf = <
    R extends { validators: WorkflowDocument['transitions'][number]['rules']['validators'] },
  >(
    rules: R,
  ): R =>
    opts.maskOverride
      ? {
          ...rules,
          validators: rules.validators.map((v) =>
            v.kind === 'records' || v.kind === 'formula'
              ? { ...v, override: { ...DEFAULT_GATE_OVERRIDE } }
              : v,
          ) as R['validators'],
        }
      : rules;
  return {
    ...(creation === null || creation === undefined
      ? {}
      : { creation: opts.maskPresets && form ? maskCreationForm(form) : form }),
    ...(startBranches.length > 0 ? { startBranches } : {}),
    stages: row.stages.map((s) => ({
      id: s.id,
      code: s.code,
      name: s.name,
      color: s.color as WorkflowDocument['stages'][number]['color'],
      systemState: s.systemState as WorkflowDocument['stages'][number]['systemState'],
      outcome: (s.outcome as WorkflowDocument['stages'][number]['outcome']) ?? null,
      resultIssued: s.resultIssued,
      ...(s.readOnlyFields?.length ? { readOnlyFields: s.readOnlyFields } : {}),
      isInitial: s.isInitial,
      sortOrder: s.sortOrder,
    })),
    transitions: row.transitions.map((t) => ({
      id: t.id,
      code: null,
      name: t.name,
      fromStageId: t.fromStageId,
      toStageId: t.toStageId,
      display: t.display,
      intent: t.intent,
      sortOrder: t.sortOrder,
      rules: rulesOf(t.rules),
      form: t.form ?? { enabled: false, sections: [] },
      press: t.press ?? null,
    })),
    actions: (row.actions ?? []).map((a) => ({
      id: a.id,
      code: null,
      name: a.name,
      stageId: a.stageId,
      display: a.display,
      intent: a.intent ?? 'service',
      sortOrder: a.sortOrder,
      rules: rulesOf(a.rules),
      form: (a.form as WorkflowDraftAction['form']) ?? {
        enabled: false,
        sections: [],
      },
    })),
    layout: liveLayout(layout, {
      stageIds: new Set(row.stages.map((s) => s.id)),
      transitionIds: new Set(row.transitions.map((t) => t.id)),
      branchIds: new Set(startBranches.map((b) => b.id)),
    }),
    // Правила процесса (#448) — часть документа: редактор видит их и
    // публикует вместе с маршрутом (пустой раздел — явное «правил нет»).
    rules: publishedRulesOf(rules),
  };
}
