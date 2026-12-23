import { useMemo } from 'react';
import type { ProcessCategory, WorkflowDraftDocument, WorkflowProblem } from '@nodus/contracts';
import { bindingsOf, checkWorkflowDocument } from '@nodus/contracts';

import { projectsAvailable } from '../../../../shared/api/projects-available.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { ROUTE_GEOMETRY } from '../../../../shared/flow/route-layout.js';
import { SIDE_PANEL_WIDTH } from '../../../../shared/ui/panel/side-panel.js';
import { useStageNames } from '../../api/automation-api.js';
import { useConditionFacts } from '../../api/condition-facts.js';
import { useRouteDocStore, type SelectionRef } from '../../model/route-doc-store.js';

/**
 * Вспомогательный хук и чистые хелперы редактора маршрута (#378 ред. 2):
 * расчёт фактов и ошибок валидации документа, поиск свободного места под новый
 * статус и навигация к источнику проблемы.
 */

/** Минимальные сведения о типе-владельце маршрута для вычисления проверок. */
export interface RouteEditorChecksType {
  id: string;
  category: ProcessCategory;
  isSystem?: boolean;
}

/** Вычисляет факты каталогов, подсказки имён стадий и список проблем документа маршрута. */
export function useRouteEditorChecks({
  type,
  workflowId,
  doc,
  baseline,
  canManage,
}: {
  type: RouteEditorChecksType;
  workflowId: string;
  doc: WorkflowDraftDocument;
  baseline: WorkflowDraftDocument;
  canManage: boolean;
}) {
  // Атрибуты в окне, гейтах и форме создания (#431, #432): неизвестный —
  // ошибка публикации, чужой типу — ошибка; факты — из реестра атрибутов
  // и привязок типа. «Существует» — ВЕСЬ реестр портала, как на сервере
  // (`customFieldFactsOf`): условие «Значение поля» у проекта и папок
  // ссылается на атрибуты проекта и папок, и редактор не должен считать их
  // удалёнными (#1076).
  const { data: customFieldDefinitions } = useCustomFieldDefinitions();
  const customFieldFacts = useMemo(() => {
    if (!customFieldDefinitions) return undefined;
    const active = new Set(customFieldDefinitions.map((d) => d.id));
    const inType = new Set(
      customFieldDefinitions
        .filter((d) =>
          type.category === 'project'
            ? bindingsOf(d).projectTypeIds.includes(type.id)
            : bindingsOf(d).processTypeIds.includes(type.id),
        )
        .map((d) => d.id),
    );
    return { active, inType };
  }, [customFieldDefinitions, type.category, type.id]);

  const definitions = useMemo(
    () => customFieldDefinitions?.map(({ id, type: t, settings }) => ({ id, type: t, settings })),
    [customFieldDefinitions],
  );

  // Мягкий каталог имён статусов (#430): подсказки и warning-и имён.
  const { data: stageNames = [], isLoading: stageNamesLoading } = useStageNames(
    type.category,
    workflowId,
    canManage,
  );
  const stageNameFacts = useMemo(
    () => (type.isSystem ? [] : stageNames.map(({ systemState, name }) => ({ systemState, name }))),
    [stageNames, type.isSystem],
  );

  // Warning-и имён — только для новых и переименованных статусов (#430):
  // копия каталога и неизменённые статусы не шумят.
  const stageNameStageIds = useMemo(() => {
    if (type.isSystem) return new Set<string>();
    const before = new Map(baseline.stages.map((s) => [s.id, s.name.trim()]));
    return new Set(doc.stages.filter((s) => before.get(s.id) !== s.name.trim()).map((s) => s.id));
  }, [baseline, doc.stages, type.isSystem]);

  // Живые типы/стадии/виды папок для проверок общей выборки (#635): мёртвая
  // ссылка ловится в редакторе теми же кодами, что и на публикации.
  // Временный черновик создаваемого действия исключён до нажатия «Создать»,
  // чтобы на фоне не мигали ошибки пустого окна и красная рамка статуса.
  const creatingActionId = useRouteDocStore((s) => s.creatingAction?.id ?? null);
  const checkedDoc = useMemo(
    () =>
      creatingActionId
        ? { ...doc, actions: (doc.actions ?? []).filter((a) => a.id !== creatingActionId) }
        : doc,
    [doc, creatingActionId],
  );
  const conditionFacts = useConditionFacts(checkedDoc, type.id);
  const problems = useMemo(
    () =>
      checkWorkflowDocument(checkedDoc, {
        customFields: customFieldFacts,
        category: type.category,
        definitions,
        projectsAvailable: projectsAvailable(),
        stageNameFacts,
        stageNameStageIds,
        ...conditionFacts,
      }),
    [
      checkedDoc,
      customFieldFacts,
      definitions,
      type.category,
      stageNameFacts,
      stageNameStageIds,
      conditionFacts,
    ],
  );
  const problemStageIds = useMemo(
    () => new Set(problems.filter((p) => p.stageId).map((p) => p.stageId as string)),
    [problems],
  );

  return { stageNames, stageNamesLoading, problems, problemStageIds };
}

/** Вычисляет свободную позицию на холсте для добавления нового статуса. */
export function computeNewStagePosition({
  rect,
  panelOpen,
  taken,
  screenToFlowPosition,
}: {
  rect: DOMRect;
  panelOpen: boolean;
  taken: readonly { x: number; y: number }[];
  screenToFlowPosition: (point: { x: number; y: number }) => { x: number; y: number };
}): { x: number; y: number } {
  const visible = panelOpen ? rect.width : Math.max(rect.width - SIDE_PANEL_WIDTH, rect.width / 2);
  const center = screenToFlowPosition({
    x: rect.left + visible / 2,
    y: rect.top + rect.height / 2,
  });
  const { stageWidth: w, stageHeight: h, rowGap } = ROUTE_GEOMETRY;
  const position = { x: center.x - w / 2, y: center.y - h / 2 };
  while (taken.some((p) => Math.abs(p.x - position.x) < w && Math.abs(p.y - position.y) < h)) {
    position.y += h + rowGap / 2;
  }
  return position;
}

/** Навигация к элементу маршрута, формы или правила при клике по проблеме валидации. */
export function navigateToRouteProblem({
  problem,
  hasForm,
  onOpenForm,
  onOpenRoute,
  onOpenRule,
  onSelect,
  onClearOverlaySelection,
}: {
  problem: WorkflowProblem;
  hasForm: boolean;
  onOpenForm?: (field?: string, branchId?: string | null) => void;
  onOpenRoute?: () => void;
  onOpenRule?: (ruleId: string) => void;
  onSelect: (selection: SelectionRef) => void;
  onClearOverlaySelection?: () => void;
}): void {
  onClearOverlaySelection?.();
  if (problem.creationField) {
    if (problem.branchId) onOpenForm?.(problem.creationField, problem.branchId);
    else onOpenForm?.(problem.creationField);
    return;
  }
  if (problem.branchId && problem.code === 'start_branch_form_missing') {
    onOpenForm?.(undefined, problem.branchId);
    return;
  }
  if (problem.ruleId) {
    onOpenRule?.(problem.ruleId);
    return;
  }
  if (hasForm) onOpenRoute?.();
  if (problem.branchId) onSelect({ kind: 'start_branch', id: problem.branchId });
  else if (problem.actionId) onSelect({ kind: 'action', id: problem.actionId });
  else if (problem.transitionId) onSelect({ kind: 'transition', id: problem.transitionId });
  else if (problem.stageId) onSelect({ kind: 'stage', id: problem.stageId });
}
