import { useCallback, useEffect, useState } from 'react';
import type { CustomFieldModule, WorkflowDetail, WorkflowStageName } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import type { RouteEditorTypeRef } from '../route-editor.js';

import { START_NODE_ID } from '../../../../../shared/flow/route-graph.js';
import { useRouteDocStore, type SelectionRef } from '../../../model/route-doc-store.js';
import { SidePanel } from '../../../../../shared/ui/panel/side-panel.js';
import { ElementSettingsDialog, type SettingsTarget } from './element-settings-dialog.js';
import type { SettingsSection } from './element-settings-sections.js';
import { StagePanel } from './stage-panel.js';
import { StartBranchPanel } from './start-branch-panel.js';
import { StartPanel } from './start-panel.js';
import { TransitionPanel } from './transition-panel.js';

const keyOf = (ref: SelectionRef) => (ref ? `${ref.kind}:${ref.id}` : null);

/**
 * Правая панель редактора (#378 ред. 2; #1076 — «панель = навигация», #856):
 * - в правой панели показываются только элементы на холсте (статус и переход);
 * - действия без смены статуса настраиваются и создаются строго в большом
 *   центральном окне (`ElementSettingsDialog`), не уводя пользователя со
 *   статуса; при создании работают явные «Создать» и «Отмена»;
 * - при переходе к действию из «Проблем схемы» (`selection.kind === 'action'`)
 *   также открывается центральное окно, а закрытие возвращает к его статусу.
 */
export function EditorPanel({
  workflow,
  type,
  scope,
  readOnly,
  stageNameSuggestions = [],
  stageNameLoading = false,
  renderTransitionExtra,
  onOpenForm,
}: {
  workflow: WorkflowDetail;
  /** Тип процесса/проекта: категория полей, названия ролей (#432, #856). */
  type: RouteEditorTypeRef;
  /** Область кастомных полей по категории маршрута (#431, Р7). */
  scope: CustomFieldModule;
  readOnly: boolean;
  /** Подсказки имён статусов из опубликованных маршрутов (#430). */
  stageNameSuggestions?: readonly WorkflowStageName[];
  stageNameLoading?: boolean;
  /** Дополнительный блок панели перехода (веха схемы проекта, ADR-0065 п. 8). */
  renderTransitionExtra?: (transitionId: string) => React.ReactNode;
  /** Переход во вкладку «Форма создания» (с указанием ветки старта или основной формы). */
  onOpenForm?: (field?: string, branchId?: string | null) => void;
}) {
  const selection = useRouteDocStore((s) => s.selection);
  const doc = useRouteDocStore((s) => s.document);
  const freshId = useRouteDocStore((s) => s.freshId);
  const creatingAction = useRouteDocStore((s) => s.creatingAction);
  const [shown, setShown] = useState<SelectionRef>(selection);
  const [shownKey, setShownKey] = useState(keyOf(selection));
  const [windowSection, setWindowSection] = useState<SettingsSection | null>(null);
  const [openedActionId, setOpenedActionId] = useState<string | null>(null);

  // При размонтировании панели (смена вкладки/маршрута) откатываем
  // незавершённую сессию создания действия, чтобы стор не застрял без dirty.
  useEffect(() => () => useRouteDocStore.getState().cancelCreateAction(), []);

  // Смена выделения на холсте: закрывает окно прежнего элемента; при закрытии
  // панели держит последнее содержимое до конца анимации ширины.
  const key = keyOf(selection);
  if (selection && selection !== shown) {
    setShown(selection);
    if (key !== shownKey) {
      setShownKey(key);
      setWindowSection(null);
      setOpenedActionId(null);
    }
  }

  const actions = doc.actions ?? [];
  const selectedAction =
    selection?.kind === 'action' ? (actions.find((a) => a.id === selection.id) ?? null) : null;
  const creatingDraftAction = creatingAction
    ? (actions.find((a) => a.id === creatingAction.id) ?? null)
    : null;
  const openedAction = openedActionId
    ? (actions.find((a) => a.id === openedActionId) ?? null)
    : null;

  // В правой панели показываем статус (либо родительский статус действия,
  // выбранного из «Проблем схемы»), переход, узел «Создание» или ветку старта.
  const sideStageId =
    shown?.kind === 'stage'
      ? shown.id
      : shown?.kind === 'action'
        ? (actions.find((a) => a.id === shown.id)?.stageId ?? null)
        : null;
  const stage = sideStageId ? (doc.stages.find((s) => s.id === sideStageId) ?? null) : null;
  const transition =
    shown?.kind === 'transition' ? (doc.transitions.find((t) => t.id === shown.id) ?? null) : null;
  const isStart = shown?.kind === 'start' && type.category === 'task';
  const startBranch =
    shown?.kind === 'start_branch'
      ? ((doc.startBranches ?? []).find((b) => b.id === shown.id) ?? null)
      : null;
  const sideOpen =
    selection !== null &&
    (stage !== null || transition !== null || isStart || startBranch !== null);

  const closeSide = useCallback(() => useRouteDocStore.getState().select(null), []);
  // Заголовок определяем по `shown.kind`, чтобы при закрытии панели после
  // удаления ветки/статуса на анимации ширины не мелькал запасной `kindTransition`.
  const title =
    shown?.kind === 'start'
      ? ui.automation.panel.kindStart
      : shown?.kind === 'start_branch'
        ? ui.automation.panel.kindStartBranch
        : shown?.kind === 'stage' || shown?.kind === 'action'
          ? ui.automation.panel.kindStage
          : ui.automation.panel.kindTransition;
  const backStageId = transition?.fromStageId ?? null;
  const backToStage = useCallback(() => {
    if (backStageId) useRouteDocStore.getState().select({ kind: 'stage', id: backStageId });
  }, [backStageId]);
  const backToStart = useCallback(() => {
    useRouteDocStore.getState().select({ kind: 'start', id: START_NODE_ID });
  }, []);
  const onBack = startBranch ? backToStart : backStageId ? backToStage : undefined;
  const backLabel = startBranch ? ui.automation.panel.back : ui.automation.panel.backToStage;

  const openActionDialog = useCallback((actionId: string) => {
    setOpenedActionId(actionId);
    setWindowSection('general');
  }, []);

  const startCreateAction = useCallback((stageId: string | null) => {
    useRouteDocStore.getState().beginCreateAction(stageId);
    setOpenedActionId(null);
    setWindowSection('general');
  }, []);

  // Центральное окно настроек: создание действия > открытое из статуса >
  // действие из «Проблем схемы» > раздел перехода.
  let dialogTarget: SettingsTarget | null = null;
  let dialogCreating = false;
  let onDialogClose = () => setWindowSection(null);
  let onDialogConfirm: (() => void) | undefined;
  let onDialogDelete: (() => void) | undefined;

  if (creatingDraftAction) {
    dialogTarget = { kind: 'action', action: creatingDraftAction };
    dialogCreating = true;
    onDialogClose = () => {
      useRouteDocStore.getState().cancelCreateAction();
      setWindowSection(null);
    };
    onDialogConfirm = () => {
      useRouteDocStore.getState().commitCreateAction();
      setWindowSection(null);
    };
  } else if (openedAction) {
    dialogTarget = { kind: 'action', action: openedAction };
    onDialogClose = () => {
      setOpenedActionId(null);
      setWindowSection(null);
    };
    onDialogDelete = () => {
      useRouteDocStore.getState().removeAction(openedAction.id);
      setOpenedActionId(null);
      setWindowSection(null);
    };
  } else if (selectedAction) {
    dialogTarget = { kind: 'action', action: selectedAction };
    onDialogClose = () => {
      const back = selectedAction.stageId
        ? ({ kind: 'stage', id: selectedAction.stageId } as const)
        : null;
      useRouteDocStore.getState().select(back);
      setWindowSection(null);
    };
    onDialogDelete = () => {
      const back = selectedAction.stageId
        ? ({ kind: 'stage', id: selectedAction.stageId } as const)
        : null;
      const store = useRouteDocStore.getState();
      store.removeAction(selectedAction.id);
      store.select(back);
      setWindowSection(null);
    };
  } else if (transition && windowSection && sideOpen) {
    dialogTarget = { kind: 'transition', transition };
  }

  // Пока открыто окно создания нового действия, скрываем временный черновик
  // из списка действий статуса на фоне — он появится там только после «Создать».
  const sideDoc = creatingAction
    ? { ...doc, actions: actions.filter((a) => a.id !== creatingAction.id) }
    : doc;

  return (
    <>
      <SidePanel
        open={sideOpen}
        title={title}
        onBack={onBack}
        backLabel={backLabel}
        onClose={closeSide}
      >
        {isStart ? (
          <StartPanel
            document={doc}
            readOnly={readOnly}
            onOpenForm={(branchId) => onOpenForm?.(undefined, branchId)}
          />
        ) : null}
        {startBranch ? (
          <StartBranchPanel
            key={startBranch.id}
            branch={startBranch}
            document={doc}
            type={type}
            readOnly={readOnly}
            autoFocusName={freshId === startBranch.id}
            onOpenForm={(branchId) => onOpenForm?.(undefined, branchId)}
          />
        ) : null}
        {stage ? (
          <StagePanel
            key={stage.id}
            stage={stage}
            document={sideDoc}
            taskCount={workflow.stageEntityCounts[stage.id] ?? 0}
            readOnly={readOnly}
            autoFocusName={freshId === stage.id}
            type={type}
            stageNameSuggestions={stageNameSuggestions}
            stageNameLoading={stageNameLoading}
            onOpenAction={openActionDialog}
            onCreateAction={() => startCreateAction(stage.id)}
          />
        ) : null}
        {transition ? (
          <TransitionPanel
            key={transition.id}
            transition={transition}
            document={doc}
            readOnly={readOnly}
            category={type.category}
            autoFocusName={freshId === transition.id}
            onOpenSection={setWindowSection}
            extra={renderTransitionExtra?.(transition.id)}
          />
        ) : null}
      </SidePanel>

      {dialogTarget ? (
        <ElementSettingsDialog
          target={dialogTarget}
          document={doc}
          type={type}
          scope={scope}
          readOnly={readOnly}
          section={windowSection ?? 'general'}
          onSection={setWindowSection}
          creating={dialogCreating}
          onConfirmCreate={onDialogConfirm}
          onDelete={onDialogDelete}
          onClose={onDialogClose}
        />
      ) : null}
    </>
  );
}
