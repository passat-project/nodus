import { lazy, Suspense, useMemo } from 'react';
import { Table2 } from 'lucide-react';
import {
  ui,
  type LetterAssignment,
  type LetterDetail,
  type PinnedCardTab,
  type Registry,
  type TaskListItem,
} from '@nodus/contracts';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { Spinner } from '@nodus/ui/components/spinner';

import { useCustomFieldDefinitions } from '../custom-fields/queries.js';
import { useRegistries, useRegistry } from '../registries/api/registries-api.js';
import { RegistryTableView } from '../registries/components/registry-table-view.js';
import { CardRelatedChatTab } from './card-related-chat-tab.js';
import { CardRelatedRecordsTab } from './card-related-records-tab.js';
import { CardSavedViewTab } from './card-saved-view-tab.js';

/** Ленивая загрузка BI-вкладки отчёта: удерживает `shared/dashboard` и ECharts вне стартового бандла (PERF #1466). */
const LazyCardReportTabBody = lazy(() =>
  import('./card-report-tab.js').then((m) => ({ default: m.CardReportTabBody })),
);
import {
  resolveRegistryDefaultContext,
  resolveRegistryScope,
  type CardTabHostContext,
  type CardTabRelatedTask,
} from './card-tabs-model.js';

/** Пропсы диспетчера содержимого вкладки-источника карточки (#637). */
export interface CardSourceTabBodyProps {
  tab: PinnedCardTab;
  host: CardTabHostContext;
  /** Видимые связанные задачи (для карточки задачи). */
  relatedTasks?: readonly CardTabRelatedTask[];
  /** Видимые подзадачи (для карточки задачи). */
  subtasks?: readonly TaskListItem[];
  /** Данные письма и его поручений (для карточки письма). */
  letter?: LetterDetail;
  assignments?: readonly LetterAssignment[];
}

/**
 * Единый диспетчер содержимого вкладки карточки из источника (#637):
 * - `registry` → таблица реестра с принудительной рамкой места (`RegistryTableView`);
 * - `saved_view` → таблица сохранённого списка в рамке места (`CardSavedViewTab`);
 * - `related_chat` → чат связанной задачи выбранного вида связи;
 * - `related_records` → список связанных задач/подзадач или поручений/писем.
 */
export function CardSourceTabBody({
  tab,
  host,
  relatedTasks = [],
  subtasks = [],
  letter,
  assignments = [],
}: CardSourceTabBodyProps) {
  const { source } = tab;
  if (source.kind === 'registry') {
    return (
      <CardRegistryTabBody registryId={source.registryId} scopeKind={source.scope} host={host} />
    );
  }
  if (source.kind === 'saved_view') {
    return (
      <CardSavedViewTab
        viewId={source.viewId}
        scope={source.scope}
        projectId={host.hostKind === 'project' ? host.recordId : host.projectId}
        nodeId={host.nodeId}
      />
    );
  }
  if (source.kind === 'report') {
    const projectId = host.hostKind === 'project' ? host.recordId : host.projectId;
    if (!projectId) return null;
    return (
      <Suspense
        fallback={
          <div className="grid h-full place-items-center bg-card p-6">
            <Spinner className="size-5" />
          </div>
        }
      >
        <LazyCardReportTabBody reportId={source.reportId} projectId={projectId} />
      </Suspense>
    );
  }
  if (source.kind === 'related_chat') {
    const matching = relatedTasks.filter((item) => item.relationKind === source.relationKind);
    return <CardRelatedChatTab tasks={matching} />;
  }
  if (host.hostKind === 'letter' && letter) {
    return <CardRelatedRecordsTab hostKind="letter" letter={letter} assignments={assignments} />;
  }
  return <CardRelatedRecordsTab hostKind="task" relations={relatedTasks} subtasks={subtasks} />;
}

/** Обёртка загрузки реестра и его определений полей для вкладки карточки. */
function CardRegistryTabBody({
  registryId,
  scopeKind,
  host,
}: {
  registryId: string;
  scopeKind: 'record' | 'folder' | 'project';
  host: CardTabHostContext;
}) {
  const { data: list } = useRegistries();
  const cached: Registry | undefined = useMemo(
    () => list?.find((entry) => entry.id === registryId),
    [list, registryId],
  );
  const detailQuery = useRegistry(cached ? null : registryId);
  const registry = cached ?? detailQuery.data ?? null;
  const { data: allDefs = [] } = useCustomFieldDefinitions('registry');
  const definitions = useMemo(
    () => (registry ? allDefs.filter((def) => def.bindings.registryIds.includes(registry.id)) : []),
    [allDefs, registry],
  );
  const scope = resolveRegistryScope(host, scopeKind);
  const defaultContext = resolveRegistryDefaultContext(host, scopeKind);

  if (!registry && detailQuery.isLoading) {
    return (
      <div className="grid h-full place-items-center bg-card p-6">
        <Spinner className="size-5" />
      </div>
    );
  }
  if (!registry || !scope) {
    return (
      <div className="flex h-full items-center justify-center bg-card p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Table2 strokeWidth={1.75} />
            </EmptyMedia>
            <EmptyTitle>{ui.cardSourceTabs.registryUnavailable}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <RegistryTableView
      registry={registry}
      definitions={definitions}
      scope={scope}
      defaultContext={defaultContext}
    />
  );
}
