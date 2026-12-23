import { randomUUID } from 'node:crypto';
import {
  Permission,
  type AuthUser,
  type WorkflowDraftDocument,
  type WorkflowStartBranch,
} from '@nodus/contracts';

import { DomainException } from '../../../../core/errors/domain-exception.js';
import { publishedStartBranchesOf } from './document-of.js';
import { liveLayout, resolveLayout } from './layout.js';

/**
 * Хелперы публикации маршрута (`WorkflowEditorService`, I5): проверки прав,
 * перемаппинг `new:*` веток старта и раскладки, переписывание ссылок правил.
 */

/**
 * Ранняя проверка до транзакции и запросов в БД (#856): без хотя бы одного
 * права настройки процессов (`workflow.manage` или `project.setup.manage`)
 * немедленно возвращаем 403 без захвата `FOR UPDATE` и без 403/404-оракула.
 */
export function assertHasAnyWorkflowManagePermission(user: Pick<AuthUser, 'permissions'>): void {
  if (
    !user.permissions.includes(Permission.WORKFLOW_MANAGE) &&
    !user.permissions.includes(Permission.PROJECT_SETUP_MANAGE)
  ) {
    throw DomainException.forbidden('Missing workflow management permission');
  }
}

/** Проверяет право редактирования маршрута по его категории (#856): для скрытых
 *  маршрутов задач/писем без `workflow.manage` отвечает 404 (без 403/404-оракула). */
export function assertCanEditWorkflow(
  category: 'task' | 'letter' | 'project',
  user: Pick<AuthUser, 'permissions'>,
): void {
  if (category === 'project') {
    if (!user.permissions.includes(Permission.PROJECT_SETUP_MANAGE)) {
      throw DomainException.forbidden(
        `Missing required permission: ${Permission.PROJECT_SETUP_MANAGE}`,
      );
    }
    return;
  }
  if (!user.permissions.includes(Permission.WORKFLOW_MANAGE)) {
    throw DomainException.notFound('Workflow not found');
  }
}

/** Ссылки правил на новые статусы черновика (`new:*`) → созданные id (#448). */
export function resolveRuleRefs(
  rules: NonNullable<WorkflowDraftDocument['rules']>,
  resolve: (docId: string) => string | undefined,
): NonNullable<WorkflowDraftDocument['rules']> {
  return rules.map((rule) =>
    rule.event.kind === 'stage_reached'
      ? {
          ...rule,
          event: { ...rule.event, stageId: resolve(rule.event.stageId) ?? rule.event.stageId },
        }
      : rule,
  );
}

/**
 * Резолв `new:*` веток старта и слияние раскладки холста (сохранённые позиции
 * стоящих элементов + новые из документа, #378, #1808 Р5).
 */
export function resolveBranchesAndLayout(args: {
  document: WorkflowDraftDocument;
  savedLayout: unknown;
  savedStartBranches: unknown;
  created: {
    stages: ReadonlyMap<string, string>;
    transitions: ReadonlyMap<string, string>;
    resolve: (docId: string) => string | undefined;
  };
}) {
  const { document, savedLayout, savedStartBranches, created } = args;
  const startBranchIds = new Map<string, string>();
  const resolvedBranches: WorkflowStartBranch[] | undefined =
    document.startBranches === undefined
      ? undefined
      : document.startBranches.map((branch) => {
          const id = branch.id.startsWith('new:') ? randomUUID() : branch.id;
          if (branch.id.startsWith('new:')) startBranchIds.set(branch.id, id);
          // При `formMode: 'shared'` принудительно очищаем `form`, чтобы в БД не попадали
          // непроверенные пресеты и «мёртвые» `cf.<id>` (#1808 AppSec).
          return {
            ...branch,
            id,
            toStageId: created.resolve(branch.toStageId)!,
            form: branch.formMode === 'custom' ? (branch.form ?? null) : null,
          };
        });
  const liveBranches = resolvedBranches ?? publishedStartBranchesOf(savedStartBranches);
  const live = {
    stageIds: new Set(document.stages.map((s) => created.resolve(s.id)!)),
    transitionIds: new Set(document.transitions.map((t) => created.transitions.get(t.id) ?? t.id)),
    branchIds: new Set(liveBranches.map((b) => b.id)),
  };
  const fromDocument = resolveLayout(
    document.layout,
    { ...created, startBranches: startBranchIds },
    live,
  );
  const saved = liveLayout(savedLayout, live);
  const mergedStartBranches = {
    ...(fromDocument.startBranches ?? {}),
    ...(saved.startBranches ?? {}),
  };
  const layout = {
    stages: { ...fromDocument.stages, ...saved.stages },
    transitions: { ...fromDocument.transitions, ...saved.transitions },
    ...((saved.start ?? fromDocument.start) ? { start: saved.start ?? fromDocument.start } : {}),
    ...(Object.keys(mergedStartBranches).length > 0 ? { startBranches: mergedStartBranches } : {}),
  };
  return { startBranchIds, resolvedBranches, layout };
}
