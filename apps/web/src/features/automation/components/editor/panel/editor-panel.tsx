import { useCallback, useState } from 'react';
import type { CustomFieldModule, WorkflowDetail, WorkflowStageName } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import type { RouteEditorTypeRef } from '../route-editor.js';

import { useRouteDocStore, type SelectionRef } from '../../../model/route-doc-store.js';
import { ActionPanel } from './action-panel.js';
import { SidePanel } from '../../../../../shared/ui/panel/side-panel.js';
import { ElementSettingsDialog } from './element-settings-dialog.js';
import type { SettingsSection } from './element-settings-sections.js';
import { StagePanel } from './stage-panel.js';
import { TransitionPanel } from './transition-panel.js';

const keyOf = (ref: SelectionRef) => (ref ? `${ref.kind}:${ref.id}` : null);

/**
 * Правая панель редактора (#378 ред. 2; #1076 — «панель = навигация»): что
 * выделено на холсте — то и показано. Панель несёт поля элемента и строки
 * разделов со сводками; клик по строке открывает ОКНО НАСТРОЕК элемента по
 * центру экрана на этом разделе (`ElementSettingsDialog`) — вложенных
 * страниц со стрелкой «назад» в панели нет. Кнопки и действия статуса —
 * списком прямо в панели статуса (клик — переход к элементу). На время
 * закрытия держит последнее содержимое — ширина уезжает плавно, а не
 * пустой рамкой. Новый элемент — фокус сразу в названии.
 */
export function EditorPanel({
  workflow,
  type,
  scope,
  readOnly,
  stageNameSuggestions = [],
  stageNameLoading = false,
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
}) {
  const selection = useRouteDocStore((s) => s.selection);
  const doc = useRouteDocStore((s) => s.document);
  const freshId = useRouteDocStore((s) => s.freshId);
  const [shown, setShown] = useState<SelectionRef>(selection);
  const [shownKey, setShownKey] = useState(keyOf(selection));
  const [windowSection, setWindowSection] = useState<SettingsSection | null>(null);

  // Смена выделения: окно настроек прежнего элемента закрывается; закрытие
  // панели — последнее содержимое остаётся до конца анимации ширины
  // (derive-during-render, без эффекта).
  const key = keyOf(selection);
  if (selection && selection !== shown) {
    setShown(selection);
    if (key !== shownKey) {
      setShownKey(key);
      setWindowSection(null);
    }
  }

  const stage =
    shown?.kind === 'stage' ? (doc.stages.find((s) => s.id === shown.id) ?? null) : null;
  const transition =
    shown?.kind === 'transition' ? (doc.transitions.find((t) => t.id === shown.id) ?? null) : null;
  const action =
    shown?.kind === 'action' ? ((doc.actions ?? []).find((a) => a.id === shown.id) ?? null) : null;
  const open = selection !== null && (stage !== null || transition !== null || action !== null);

  const close = useCallback(() => useRouteDocStore.getState().select(null), []);
  const title = stage
    ? ui.automation.panel.kindStage
    : action
      ? ui.automation.panel.kindAction
      : ui.automation.panel.kindTransition;
  const target = transition
    ? ({ kind: 'transition', transition } as const)
    : action
      ? ({ kind: 'action', action } as const)
      : null;

  return (
    <SidePanel open={open} title={title} onClose={close}>
      {stage ? (
        <StagePanel
          key={stage.id}
          stage={stage}
          document={doc}
          taskCount={workflow.stageEntityCounts[stage.id] ?? 0}
          readOnly={readOnly}
          autoFocusName={freshId === stage.id}
          type={type}
          stageNameSuggestions={stageNameSuggestions}
          stageNameLoading={stageNameLoading}
        />
      ) : null}
      {action ? (
        <ActionPanel
          key={action.id}
          action={action}
          document={doc}
          readOnly={readOnly}
          category={type.category}
          autoFocusName={freshId === action.id}
          onOpenSection={setWindowSection}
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
        />
      ) : null}
      {target && windowSection && open ? (
        <ElementSettingsDialog
          target={target}
          document={doc}
          type={type}
          scope={scope}
          readOnly={readOnly}
          section={windowSection}
          onSection={setWindowSection}
          onClose={() => setWindowSection(null)}
        />
      ) : null}
    </SidePanel>
  );
}
