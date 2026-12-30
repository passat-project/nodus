import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ReactFlowProvider, useReactFlow } from '@xyflow/react';
import { useQueryClient } from '@tanstack/react-query';
import type { ProcessCategory, WorkflowDetail, WorkflowProblem } from '@nodus/contracts';
import { isDesktopShell } from '../../../../shared/desktop/desktop-bridge.js';
import { workflowKeys } from '../../../../shared/workflow/workflow-api.js';
import { usePublishWorkflow } from '../../api/automation-api.js';
import { useCanManageWorkflows } from '../../lib/use-can-manage-workflows.js';
import { useRouteDocStore } from '../../model/route-doc-store.js';
import { useLayoutAutosave } from '../../model/use-layout-autosave.js';
import { AddTransitionPopover } from './add-transition-popover.js';
import { NavigationGuard, RouteEditorBanners } from './editor-parts.js';
import { EditorPanel } from './panel/editor-panel.js';
import { PublishDialog } from './publish-dialog.js';
import { RouteCanvas } from './route-canvas.js';
import {
  computeNewStagePosition,
  navigateToRouteProblem,
  useRouteEditorChecks,
} from './route-editor-helpers.js';
import type { RouteEditorSchemeLayer } from './route-editor-overlay.types.js';
import { RouteBarPortals, type RouteBarHosts } from './route-toolbar.js';

/**
 * Редактор маршрута (#378 ред. 2, реф Jira workflow editor / Трекер) —
 * окно-сплит как в мессенджере: колонка холста (своего бара над холстом нет —
 * действия живут в едином баре рамы: слева добавлять, справа завершать;
 * холст `RouteCanvas` — общая раскладка, точки подключения, подписи на
 * стрелках, масштаб, отмена и «Упорядочить» слева внизу) и правые панели —
 * полновысотные колонки, которые выезжают справа и СУЖАЮТ холст (граф стоит,
 * край обрезает). Живые проверки `checkWorkflowDocument`, публикация.
 */
/** Минимальная ссылка на тип-владелец маршрута для редактора (`ProcessType` или тип проекта, #856). */
export interface RouteEditorTypeRef {
  id: string;
  category: ProcessCategory;
  isSystem?: boolean;
}

interface RouteEditorProps {
  type: RouteEditorTypeRef;
  workflow: WorkflowDetail;
  /** Панель «Настройки типа» (та же колонка справа, монтирована всегда) и
   *  открыта ли она сейчас — новый статус ставится в видимую часть холста. */
  settings?: React.ReactNode;
  settingsOpen?: boolean;
  /** Хосты единого бара рамы (портал); бара над холстом больше нет. */
  barHosts?: RouteBarHosts | null;
  /** Вкладка «Форма создания» вместо холста и правой панели (единая модель
   *  «Процессов», #857): тот же стор, те же чип проблем и «Опубликовать». */
  form?: React.ReactNode;
  /** Узел «Создание» и проблемы формы ведут на вкладку «Форма создания» (с выбором ветки старта). */
  onOpenForm?: (field?: string, branchId?: string | null) => void;
  /** Проблема холста (статус/переход/ветка), открытая с другой вкладки, возвращает на «Маршрут». */
  onOpenRoute?: () => void;
  /** Проблема правила (#448) — вкладка «Правила» с выбранным правилом. */
  onOpenRule?: (ruleId: string) => void;
  /** Подключаемый слой схемы проекта (области, карточки работ, связи и вехи, ADR-0065 п. 4). */
  schemeLayer?: RouteEditorSchemeLayer | null;
}

export function RouteEditor(props: RouteEditorProps) {
  return (
    <ReactFlowProvider>
      <RouteEditorInner {...props} />
    </ReactFlowProvider>
  );
}

function RouteEditorInner({
  type,
  workflow,
  settings,
  settingsOpen = false,
  barHosts = null,
  form,
  onOpenForm,
  onOpenRoute,
  onOpenRule,
  schemeLayer = null,
}: RouteEditorProps) {
  const doc = useRouteDocStore((s) => s.document);
  const baseline = useRouteDocStore((s) => s.baseline);
  const dirty = useRouteDocStore((s) => s.dirty);
  const selection = useRouteDocStore((s) => s.selection);
  const draftSavedAt = useRouteDocStore((s) => s.draftSavedAt);
  const staleDraftAt = useRouteDocStore((s) => s.staleDraftAt);
  const pendingReload = useRouteDocStore((s) => s.pendingReload);
  const remoteVersionConflict = useRouteDocStore((s) => s.remoteVersionConflict);
  // Правка закрыта без права и пока после публикации не пришла свежая версия
  // (замок каталога писем снят в #463/#464).
  const locked = false;
  const canManage = useCanManageWorkflows(type.category) && !pendingReload && !locked;
  const publish = usePublishWorkflow(workflow.id);
  const queryClient = useQueryClient();
  const { screenToFlowPosition } = useReactFlow();
  const canvasRef = useRef<HTMLDivElement>(null);
  const [publishOpen, setPublishOpen] = useState(false);

  // Загрузка/перезагрузка маршрута в стор (смена типа, своя или чужая
  // публикация — новая версия сервера). До первой отрисовки холста —
  // `useLayoutEffect`, а не эффект: с ним кадр с графом ПРЕЖНЕГО типа под
  // новым успевал попасть на экран (мерцание при каждом выборе).
  useLayoutEffect(() => {
    useRouteDocStore.getState().sync(workflow);
  }, [workflow]);
  // Расстановка холста сохраняется сама — без черновика и новой версии.
  useLayoutAutosave(workflow.id, canManage);

  const { stageNames, stageNamesLoading, problems, problemStageIds } = useRouteEditorChecks({
    type,
    workflowId: workflow.id,
    doc,
    baseline,
    canManage,
  });

  const anyDirty = dirty || Boolean(schemeLayer?.dirty);
  // Несохранённые правки: локальный `beforeunload` только в браузере (в десктопе — единый в DesktopWorkspaceShell, Р9 #1992).
  useEffect(() => {
    if (!anyDirty || isDesktopShell()) return;
    const handler = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [anyDirty]);

  const panelOpen = selection !== null || settingsOpen || Boolean(schemeLayer?.inspector);

  const addStage = () => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const taken = Object.values(useRouteDocStore.getState().document.layout?.stages ?? {});
    const position = computeNewStagePosition({
      rect,
      panelOpen,
      taken,
      screenToFlowPosition,
    });
    schemeLayer?.overlay.onClearSelection?.();
    useRouteDocStore.getState().addStage('active', position);
  };

  const onProblemClick = (problem: WorkflowProblem) => {
    navigateToRouteProblem({
      problem,
      hasForm: form !== undefined,
      onOpenForm,
      onOpenRoute,
      onOpenRule,
      onSelect: (sel) => useRouteDocStore.getState().select(sel),
      onClearOverlaySelection: schemeLayer?.overlay.onClearSelection,
    });
  };

  const banners = (
    <RouteEditorBanners
      locked={locked}
      showDraft={Boolean(dirty && draftSavedAt)}
      draftSavedAt={draftSavedAt}
      showSchemeUnsaved={Boolean(!dirty && schemeLayer?.dirty)}
      staleDraftAt={staleDraftAt}
      remoteVersionConflict={Boolean(remoteVersionConflict)}
      dirty={dirty}
      // При открытой форме или боковой панели инспектора холст сжимается —
      // размещаем баннер снизу поверх всей области редактора, чтобы текст не обрезался (#2039).
      placement={form !== undefined || panelOpen ? 'bottom' : 'top'}
      onResetDraft={() => {
        if (dirty) useRouteDocStore.getState().discard();
        schemeLayer?.onDiscardScheme?.();
      }}
      onResetStale={() => useRouteDocStore.getState().discard()}
      onAcceptRemote={() => {
        useRouteDocStore.getState().acceptRemoteVersion();
        publish.reset();
      }}
    />
  );

  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1">
      {/* Единственный редактор на экран (стор глобальный): пока рама
          приостановлена (`suspended` у ProcessTypeCard), этот компонент
          не смонтирован — черновик читает `loadedState` из localStorage. */}
      <RouteBarPortals
        hosts={barHosts}
        canManage={canManage}
        dirty={anyDirty}
        saving={Boolean(schemeLayer?.saving)}
        problems={problems}
        extraTools={schemeLayer?.extraTools}
        extraProblems={schemeLayer?.extraProblems}
        onAddStage={addStage}
        addTransition={(trigger) => (
          <AddTransitionPopover
            document={doc}
            onPick={(from, to) => {
              schemeLayer?.overlay.onClearSelection?.();
              useRouteDocStore.getState().addTransition(from, to);
            }}
            trigger={trigger}
          />
        )}
        onProblemClick={onProblemClick}
        onPublish={() => {
          // Если сам маршрут статусов не менялся, сохраняем только схему проекта без диалога миграции статусов.
          if (!dirty && schemeLayer?.dirty) {
            schemeLayer.onSaveSchemeOnly();
            return;
          }
          // Счётчики предпросмотра обновляем без риска потери локальных правок:
          // при `dirty` и чужой новой версии `sync()` не затрёт документ, а выставит баннер конфликта.
          void queryClient.invalidateQueries({ queryKey: workflowKeys.detail(workflow.id) });
          setPublishOpen(true);
        }}
      />
      {form !== undefined ? (
        <div className="relative flex min-h-0 min-w-0 flex-1">{form}</div>
      ) : (
        <>
          <div className="flex min-w-0 flex-1 flex-col">
            <div ref={canvasRef} className="relative min-h-0 flex-1 overflow-hidden">
              <RouteCanvas
                workflow={workflow}
                category={type.category}
                editable={canManage}
                problemStageIds={problemStageIds}
                overlay={schemeLayer?.overlay}
                onOpenCreation={() => onOpenForm?.()}
                // «Упорядочить»: авторасстановка в общую раскладку; вписывает
                // холст — тем же рабочим видом, что и после смены типа.
                onTidy={() => useRouteDocStore.getState().arrange()}
              />
            </div>
          </div>

          <EditorPanel
            workflow={workflow}
            type={type}
            scope={type.category}
            readOnly={!canManage}
            stageNameSuggestions={stageNames}
            stageNameLoading={stageNamesLoading}
            renderTransitionExtra={schemeLayer?.renderTransitionExtra}
            onOpenForm={onOpenForm}
          />
          {selection === null ? schemeLayer?.inspector : null}
        </>
      )}
      {banners}
      {settings}
      <NavigationGuard dirty={anyDirty} />

      {publishOpen ? (
        <PublishDialog
          open
          onClose={() => setPublishOpen(false)}
          workflow={workflow}
          category={type.category}
          baseline={useRouteDocStore.getState().baseline}
          document={doc}
          baseVersion={useRouteDocStore.getState().baseVersion}
          problems={problems}
          publish={publish}
          onPublished={(result) => {
            useRouteDocStore.getState().markPublished();
            if (schemeLayer?.dirty) schemeLayer.onSaveAfterPublish(result);
          }}
          onConflictLoad={() => {
            setPublishOpen(false);
            // Если свежая версия уже пришла в кэш (WS / рефеч), принимаем её сразу,
            // иначе сбрасываем правки и синхронизируемся с `workflow`, чтобы
            // `structuralSharing` не оставил редактор на прежней версии до F5.
            const store = useRouteDocStore.getState();
            if (store.remoteVersionConflict) {
              store.acceptRemoteVersion();
            } else {
              store.discard();
              store.sync(workflow);
            }
            publish.reset();
            void queryClient.invalidateQueries({ queryKey: workflowKeys.detail(workflow.id) });
          }}
        />
      ) : null}
    </div>
  );
}
