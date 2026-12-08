import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ReactFlowProvider, useReactFlow } from '@xyflow/react';
import { useQueryClient } from '@tanstack/react-query';
import { bindingsOf, checkWorkflowDocument } from '@nodus/contracts';
import type { ProcessCategory, WorkflowDetail, WorkflowProblem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { workflowKeys } from '../../../../shared/workflow/workflow-api.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { projectsAvailable } from '../../../../shared/api/projects-available.js';
import { ROUTE_GEOMETRY } from '../../../../shared/flow/route-layout.js';
import { usePublishWorkflow, useStageNames } from '../../api/automation-api.js';
import { useConditionFacts } from '../../api/condition-facts.js';
import { useCanManageWorkflows } from '../../lib/use-can-manage-workflows.js';
import { useRouteDocStore } from '../../model/route-doc-store.js';
import { useLayoutAutosave } from '../../model/use-layout-autosave.js';
import { AddTransitionPopover } from './add-transition-popover.js';
import {
  CatalogLockBanner,
  DraftBanner,
  NavigationGuard,
  StaleDraftBanner,
} from './editor-parts.js';
import { EditorPanel } from './panel/editor-panel.js';
import { SIDE_PANEL_WIDTH } from '../../../../shared/ui/panel/side-panel.js';
import { PublishDialog } from './publish-dialog.js';
import { RouteCanvas } from './route-canvas.js';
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
  /** Узел «Создание» и проблемы формы ведут на вкладку «Форма создания». */
  onOpenForm?: (field?: string) => void;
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
    workflow.id,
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
  const conditionFacts = useConditionFacts(checkedDoc);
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

  const anyDirty = dirty || Boolean(schemeLayer?.dirty);
  // Несохранённые правки: предупреждение при закрытии вкладки.
  useEffect(() => {
    if (!anyDirty) return;
    const handler = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [anyDirty]);

  const panelOpen = selection !== null || settingsOpen || Boolean(schemeLayer?.inspector);

  /** «Добавить статус»: «Новый статус» группы «В работе» в центре видимой
   *  части холста — с учётом панели, которая сейчас выедет и сузит холст, —
   *  без наложения на соседей. */
  const addStage = () => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const visible = panelOpen
      ? rect.width
      : Math.max(rect.width - SIDE_PANEL_WIDTH, rect.width / 2);
    const center = screenToFlowPosition({
      x: rect.left + visible / 2,
      y: rect.top + rect.height / 2,
    });
    const { stageWidth: w, stageHeight: h, rowGap } = ROUTE_GEOMETRY;
    const taken = Object.values(useRouteDocStore.getState().document.layout?.stages ?? {});
    const position = { x: center.x - w / 2, y: center.y - h / 2 };
    while (taken.some((p) => Math.abs(p.x - position.x) < w && Math.abs(p.y - position.y) < h)) {
      position.y += h + rowGap / 2;
    }
    useRouteDocStore.getState().addStage('active', position);
  };

  const onProblemClick = (problem: WorkflowProblem) => {
    const store = useRouteDocStore.getState();
    // Проблема формы создания (#432) — вкладка «Форма создания», поле подсвечено.
    if (problem.creationField) {
      onOpenForm?.(problem.creationField);
      return;
    }
    // Проблема правила (#448) — вкладка «Правила», правило выбрано в списке:
    // на холсте правила не живут, подсвечивать там нечего.
    if (problem.ruleId) {
      onOpenRule?.(problem.ruleId);
      return;
    }
    if (problem.actionId) store.select({ kind: 'action', id: problem.actionId });
    else if (problem.transitionId) store.select({ kind: 'transition', id: problem.transitionId });
    else if (problem.stageId) store.select({ kind: 'stage', id: problem.stageId });
  };

  // Баннеры черновика и замка каталога — общие у «Маршрута» и «Формы
  // создания»: обе вкладки правят один черновик. На «Форме создания» парят
  // снизу поверх окна (не сдвигают раскладку, не рвут вертикальный border
  // правой панели и не перекрывают заголовок «Окно создания»).
  const bannerPlacement = form !== undefined ? 'bottom' : 'top';
  const banners = (
    <>
      {locked ? (
        <CatalogLockBanner text={ui.automation.letterCatalogLocked} placement={bannerPlacement} />
      ) : null}
      {dirty && draftSavedAt ? (
        <DraftBanner
          savedAt={draftSavedAt}
          placement={bannerPlacement}
          onReset={() => {
            useRouteDocStore.getState().discard();
            schemeLayer?.onDiscardScheme?.();
          }}
        />
      ) : null}
      {staleDraftAt && !dirty ? (
        <StaleDraftBanner
          placement={bannerPlacement}
          onReset={() => useRouteDocStore.getState().discard()}
        />
      ) : null}
    </>
  );

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1">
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
            onPick={(from, to) => useRouteDocStore.getState().addTransition(from, to)}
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
          // Счётчики предпросмотра — свежие: staleTime detail 30 с не
          // должен решать, сколько задач «в полёте».
          void queryClient.invalidateQueries({ queryKey: workflowKeys.detail(workflow.id) });
          setPublishOpen(true);
        }}
      />
      {form !== undefined ? (
        <div className="relative flex min-h-0 min-w-0 flex-1">
          {form}
          {banners}
        </div>
      ) : (
        <>
          <div className="flex min-w-0 flex-1 flex-col">
            <div ref={canvasRef} className="relative min-h-0 flex-1 overflow-hidden">
              <RouteCanvas
                workflow={workflow}
                editable={canManage}
                problemStageIds={problemStageIds}
                overlay={schemeLayer?.overlay}
                onOpenCreation={() => onOpenForm?.()}
                // «Упорядочить»: авторасстановка в общую раскладку; вписывает
                // холст — тем же рабочим видом, что и после смены типа.
                onTidy={() => useRouteDocStore.getState().arrange()}
              />
              {banners}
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
          />
          {selection === null ? schemeLayer?.inspector : null}
        </>
      )}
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
          onPublished={() => {
            useRouteDocStore.getState().markPublished();
            if (schemeLayer?.dirty) schemeLayer.onSaveAfterPublish();
          }}
          onConflictLoad={() => {
            setPublishOpen(false);
            // Свежая версия: сброс правок + рефеч маршрута (useEffect загрузки
            // подхватит новую версию и baseVersion — повторный 409 исключён).
            useRouteDocStore.getState().discard();
            publish.reset();
            void queryClient.invalidateQueries({ queryKey: workflowKeys.detail(workflow.id) });
          }}
        />
      ) : null}
    </div>
  );
}
