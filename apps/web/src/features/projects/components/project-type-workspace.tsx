import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Permission, ui } from '@nodus/contracts';
import type { NodeKind, ProjectType } from '@nodus/contracts';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { ClipboardList, FilePenLine, FolderTree, Users, Workflow, Zap } from 'lucide-react';

import { useNodeKinds } from '../../../shared/api/node-kinds.js';
import { useProjectTypes } from '../../../shared/api/projects-list.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useCanManageFields } from '../../../shared/custom-fields/use-can-manage-fields.js';
import type { CardTabDef } from '../../../shared/ui/entity-card/card-tab-strip.js';
import {
  FrameSettingsButton,
  TypeCardFrame,
  TypeCardPanel,
} from '../../../shared/ui/type-card-frame.js';
import { useTypeSettingsStore } from '../../../shared/ui/type-settings-store.js';
import { FormSaveState } from '../../../shared/forms/builder/form-autosave.js';
import { SegmentedControl } from '../../../shared/ui/segmented-control.js';
import type { RenderCreateField } from '../node-kinds/types.js';
import { ProjectSchemaCanvas } from './project-schema-canvas.js';
import { ProjectTypeCreationTab } from './project-type-creation.js';
import { ProjectTypeFormTab, useProjectTypeForm } from './project-type-form-tab.js';
import { ProjectTypeKindsTab } from './project-type-kinds.js';
import { ProjectTypeRolesTab } from './roles/project-type-roles-tab.js';
import { ProjectTypeSchemeTab } from './scheme/project-type-scheme-tab.js';

type WorkspaceTab = 'schema' | 'form' | 'roles' | 'rules' | 'creation' | 'kinds';
type SchemaMode = 'statuses' | 'works';

/** Хосты единого бара рамы редактора маршрута (портал из `RouteEditor`, I6). */
export interface ProjectRouteBarHosts {
  tools: HTMLElement | null;
  status: HTMLElement | null;
  primary: HTMLElement | null;
}

/** Слот редактора маршрута и правил типа проекта (#856, композиция в `app/automation-hosts.tsx`, I6). */
export interface ProjectRouteEditorSlot {
  type: ProjectType;
  tab: 'schema' | 'rules';
  barHosts: ProjectRouteBarHosts;
  selectedRuleId: string | null;
  onSelectRule: (ruleId: string | null) => void;
  onOpenForm: () => void;
  onOpenRule: (ruleId: string) => void;
}

/**
 * Тип проекта в разделе «Процессы» (#857, #856) — рабочая область в раме карточки:
 * полоса вкладок `Схема` · `Форма создания` · `Правила` · `Что здесь можно создавать` ·
 * `Какие папки здесь бывают` — одна схема на все сущности.
 * На вкладках «Схема» и «Правила» работает общий редактор маршрута (`RouteEditor` +
 * `RulesTab`, композируется в `app/automation-hosts.tsx` по I6); если слот не передан
 * (изолированные unit-тесты), рисуется фолбэк `ProjectSchemaCanvas`.
 */
export function ProjectTypeWorkspace({
  typeId,
  suspended = false,
  idPrefix,
  deepLink = null,
  renderCreateField,
  renderRouteEditor,
}: {
  typeId: string;
  /** Правило одного редактора маршрута: под карточкой стека редактор приостановлен. */
  suspended?: boolean;
  /** Префикс id вкладок; у карточки стека свой, чтобы не дублировать раму. */
  idPrefix?: string;
  /** Deep-link уведомления «правило отключено» (#1110): «Правила» с правилом. */
  deepLink?: { ruleId: string | null } | null;
  /** Окно «Создать атрибут» из лотка формы (слот app, I6). */
  renderCreateField?: RenderCreateField;
  /** Редактор маршрута и вкладка «Правила» (слот app из `features/automation`, I6). */
  renderRouteEditor?: (slot: ProjectRouteEditorSlot) => ReactNode;
}) {
  const typesQuery = useProjectTypes(true);
  const kindsQuery = useNodeKinds();
  // Возвращаем ссылку из стора без создания нового массива `[]` на каждом рендере (PERF-07).
  const canSetup =
    useAuthStore((s) => s.user?.permissions)?.includes(Permission.PROJECT_SETUP_MANAGE) ?? false;

  const types = useMemo(() => typesQuery.data ?? [], [typesQuery.data]);
  const kinds = useMemo(() => kindsQuery.data ?? [], [kindsQuery.data]);
  const type = useMemo(
    () => types.find((entry) => entry.id === typeId && entry.archivedAt === null) ?? null,
    [types, typeId],
  );

  if (!type) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {typesQuery.isLoading ? (
          <div className="flex flex-col gap-2 p-6">
            <Skeleton className="h-8 w-56" />
            <Skeleton className="h-9 w-full max-w-xl" />
            <Skeleton className="h-9 w-full max-w-lg" />
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center p-6">
            <Empty>
              <EmptyTitle>{ui.projects.typesEmpty}</EmptyTitle>
            </Empty>
          </div>
        )}
      </div>
    );
  }

  // Смена типа (выбор другой строки колонки) — новая рама с первой вкладки:
  // прежняя, размонтируясь, сразу сохраняет недавнюю правку формы.
  return (
    <ProjectTypeFrame
      key={type.id}
      type={type}
      kinds={kinds}
      canSetup={canSetup}
      suspended={suspended}
      idPrefix={idPrefix}
      deepLink={deepLink}
      renderCreateField={renderCreateField}
      renderRouteEditor={renderRouteEditor}
    />
  );
}

function ProjectTypeFrame({
  type,
  kinds,
  canSetup,
  suspended,
  idPrefix: customIdPrefix,
  deepLink = null,
  renderCreateField,
  renderRouteEditor,
}: {
  type: ProjectType;
  kinds: NodeKind[];
  canSetup: boolean;
  suspended: boolean;
  idPrefix?: string;
  deepLink?: { ruleId: string | null } | null;
  renderCreateField?: RenderCreateField;
  renderRouteEditor?: (slot: ProjectRouteEditorSlot) => ReactNode;
}) {
  const form = useProjectTypeForm(type);
  const canCreateField = useCanManageFields();
  const openSettings = useTypeSettingsStore((s) => s.openSettings);
  const [tab, setTab] = useState<WorkspaceTab>(deepLink ? 'rules' : 'schema');
  const [schemaMode, setSchemaMode] = useState<SchemaMode>('statuses');
  const [selectedRuleId, setSelectedRuleId] = useState<string | null>(deepLink?.ruleId ?? null);
  const [toolsHost, setToolsHost] = useState<HTMLElement | null>(null);
  const [statusHost, setStatusHost] = useState<HTMLElement | null>(null);
  const [primaryHost, setPrimaryHost] = useState<HTMLElement | null>(null);

  // Ссылка из уведомления (#1110) приходит и когда рама уже смонтирована: новый
  // `rule` в адресе открывает «Правила» с этим правилом. Зависимости — примитивы
  // адреса, чтобы эффект не переоткрывал окно на каждом рендере.
  const deepLinkOpen = deepLink !== null;
  const deepLinkRule = deepLink?.ruleId ?? null;
  useEffect(() => {
    if (!deepLinkOpen) return;
    setSelectedRuleId(deepLinkRule);
    setTab('rules');
  }, [deepLinkOpen, deepLinkRule, type.id]);

  const activate = (id: string) => {
    // Уходя с вкладки формы, сохраняем недавнюю правку сразу.
    if (tab === 'form' && id !== 'form') form.flush();
    setTab(id as WorkspaceTab);
  };

  const openRule = (ruleId: string) => {
    setSelectedRuleId(ruleId);
    setTab('rules');
  };

  const idPrefix = customIdPrefix ?? `project-type-${type.id}`;
  const tabs: CardTabDef[] = [
    {
      id: 'schema',
      label: ui.projects.schemasTabSchema,
      icon: <Workflow className="size-3.5" strokeWidth={1.75} />,
    },
    {
      id: 'form',
      label: ui.automation.entry.formTab,
      icon: <FilePenLine className="size-4" strokeWidth={1.75} />,
    },
    {
      id: 'roles',
      label: ui.projectScheme.roles.tabTitle,
      icon: <Users className="size-4" strokeWidth={1.75} />,
    },
    ...(renderRouteEditor
      ? [
          {
            id: 'rules',
            label: ui.projects.schemasTabRules,
            icon: <Zap className="size-3.5" strokeWidth={1.75} />,
          },
        ]
      : []),
    {
      id: 'creation',
      label: ui.projects.schemasCreationPage,
      icon: <ClipboardList className="size-3.5" strokeWidth={1.75} />,
    },
    {
      id: 'kinds',
      label: ui.projects.schemasKinds,
      icon: <FolderTree className="size-3.5" strokeWidth={1.75} />,
    },
  ];

  const routeActive =
    Boolean(renderRouteEditor) &&
    !suspended &&
    ((tab === 'schema' && schemaMode === 'statuses') || tab === 'rules');

  const modeSwitch = renderRouteEditor ? (
    <SegmentedControl<SchemaMode>
      value={schemaMode}
      options={[
        { value: 'statuses', label: ui.projectScheme.scheme.modeStatuses },
        { value: 'works', label: ui.projectScheme.scheme.modeWorks },
      ]}
      onChange={setSchemaMode}
    />
  ) : null;

  return (
    <TypeCardFrame
      tools={
        tab === 'schema' && routeActive ? (
          <div ref={setToolsHost} className="flex items-center gap-0.5" />
        ) : undefined
      }
      status={routeActive ? <div ref={setStatusHost} className="flex items-center" /> : undefined}
      primaryAction={
        routeActive ? <div ref={setPrimaryHost} className="flex items-center" /> : undefined
      }
      quiet={<FormSaveState state={form.state} onRetry={form.retry} />}
      settingsAction={
        <FrameSettingsButton
          label={ui.automation.menuSettingsType}
          onClick={() => openSettings({ kind: 'project-type', id: type.id })}
        />
      }
      tabs={tabs}
      activeTab={tab}
      onActivateTab={activate}
      idPrefix={idPrefix}
      tabsLabel={ui.projects.schemasTabsAria}
    >
      {tab === 'schema' || tab === 'rules' ? (
        <TypeCardPanel idPrefix={idPrefix} tab={tab}>
          {tab === 'schema' && schemaMode === 'works' ? (
            <ProjectTypeSchemeTab
              type={type}
              kinds={kinds}
              canSetup={canSetup}
              leading={modeSwitch}
            />
          ) : renderRouteEditor ? (
            !suspended ? (
              <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
                {tab === 'schema' && modeSwitch ? (
                  <div className="flex h-12 shrink-0 items-center border-b border-border bg-card px-4">
                    {modeSwitch}
                  </div>
                ) : null}
                <div className="min-h-0 flex-1">
                  {renderRouteEditor({
                    type,
                    tab,
                    barHosts: {
                      tools: tab === 'schema' ? toolsHost : null,
                      status: statusHost,
                      primary: primaryHost,
                    },
                    selectedRuleId,
                    onSelectRule: setSelectedRuleId,
                    onOpenForm: () => activate('form'),
                    onOpenRule: openRule,
                  })}
                </div>
              </div>
            ) : null
          ) : (
            <ProjectSchemaCanvas
              type={type}
              canSetup={canSetup}
              onOpenForm={() => activate('form')}
            />
          )}
        </TypeCardPanel>
      ) : null}
      {tab === 'roles' ? (
        <TypeCardPanel idPrefix={idPrefix} tab="roles">
          <ProjectTypeRolesTab type={type} canSetup={canSetup} />
        </TypeCardPanel>
      ) : null}
      {tab === 'form' ? (
        <TypeCardPanel idPrefix={idPrefix} tab="form">
          <ProjectTypeFormTab
            type={type}
            canSetup={canSetup}
            canCreateField={canCreateField}
            renderCreateField={renderCreateField}
            form={form}
          />
        </TypeCardPanel>
      ) : null}
      {tab === 'creation' ? (
        <TypeCardPanel idPrefix={idPrefix} tab="creation">
          <ProjectTypeCreationTab type={type} canSetup={canSetup} />
        </TypeCardPanel>
      ) : null}
      {tab === 'kinds' ? (
        <TypeCardPanel idPrefix={idPrefix} tab="kinds">
          <ProjectTypeKindsTab type={type} kinds={kinds} canSetup={canSetup} />
        </TypeCardPanel>
      ) : null}
    </TypeCardFrame>
  );
}
