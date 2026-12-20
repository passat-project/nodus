import { useMemo } from 'react';
import type { PinnedCardTab } from '@nodus/contracts';

import { useRegistries } from '../registries/api/registries-api.js';
import { usePersonalCustomTabs } from '../ui/entity-card/use-card-tabs.js';
import { useCatalogSavedViews } from '../views/list-ext/saved-views-api.js';
import {
  buildSourceTabDefs,
  resolveVisibleSourceTabs,
  type CardTabHostContext,
  type CardTabRelatedTask,
  type ResolvedSourceTab,
} from './card-tabs-model.js';
import { useProjectReportOptions } from './use-project-report-options.js';

/** Результат хука `useCardSourceTabs`: готовые вкладки, runtime-id и быстрый доступ по id. */
export interface CardSourceTabsBundle {
  resolved: ResolvedSourceTab[];
  pinnedIds: string[];
  personalIds: string[];
  runtimeIds: string[];
  tabDefs: ReturnType<typeof buildSourceTabDefs>;
  byRuntimeId: ReadonlyMap<string, ResolvedSourceTab>;
  customCount: number;
}

/**
 * Общий хук вкладок-источников карточки задачи, письма и проекта (#637):
 * - объединяет закреплённые типом (`defaultTabs`) и личные (`personal.cardTabs[kind].customTabs`);
 * - лениво читает каталоги реестров/списков только при наличии соответствующих вкладок,
 *   чтобы удалённый источник исчезал из полосы без ошибки;
 * - гарантирует порядок: закреплённые типом — первыми, личные — после.
 */
export function useCardSourceTabs({
  host,
  defaultTabs = [],
  relatedTasks,
}: {
  host: CardTabHostContext;
  defaultTabs?: readonly PinnedCardTab[];
  relatedTasks?: readonly CardTabRelatedTask[];
}): CardSourceTabsBundle {
  const customTabs = usePersonalCustomTabs(host.hostKind);

  const hasRegistryTab =
    defaultTabs.some((t) => t.source.kind === 'registry') ||
    customTabs.some((t) => t.source.kind === 'registry');
  const hasPersonalSavedViewTab = customTabs.some((t) => t.source.kind === 'saved_view');
  const hasReportTab =
    host.hostKind === 'project' &&
    (defaultTabs.some((t) => t.source.kind === 'report') ||
      customTabs.some((t) => t.source.kind === 'report'));

  const registriesQuery = useRegistries({ enabled: hasRegistryTab });
  const catalogViewsQuery = useCatalogSavedViews(undefined, hasPersonalSavedViewTab);
  const projectReportsQuery = useProjectReportOptions({
    enabled: hasReportTab,
    projectId: host.hostKind === 'project' ? host.recordId : undefined,
  });

  const availableRegistryIds = useMemo(() => {
    if (!hasRegistryTab || !registriesQuery.isSuccess) return undefined;
    return new Set(registriesQuery.data.filter((reg) => !reg.archivedAt).map((reg) => reg.id));
  }, [hasRegistryTab, registriesQuery.data, registriesQuery.isSuccess]);

  const availableSavedViewIds = useMemo(() => {
    if (!hasPersonalSavedViewTab || !catalogViewsQuery.isSuccess) return undefined;
    return new Set(catalogViewsQuery.data.map((view) => view.id));
  }, [catalogViewsQuery.data, catalogViewsQuery.isSuccess, hasPersonalSavedViewTab]);

  // Фильтруем проектные отчёты по текущему `projectId` (W16-10): чужие отчёты скрываются из полосы.
  const availableReportIds = useMemo(() => {
    if (!hasReportTab || !projectReportsQuery.isSuccess) return undefined;
    return new Set(projectReportsQuery.data.map((report) => report.id));
  }, [hasReportTab, projectReportsQuery.data, projectReportsQuery.isSuccess]);

  const resolved = useMemo(
    () =>
      resolveVisibleSourceTabs({
        host,
        defaultTabs,
        customTabs,
        availableRegistryIds,
        availableSavedViewIds,
        availableReportIds,
        relatedTasks,
      }),
    [
      availableRegistryIds,
      availableReportIds,
      availableSavedViewIds,
      customTabs,
      defaultTabs,
      host,
      relatedTasks,
    ],
  );

  const tabDefs = useMemo(() => buildSourceTabDefs(resolved), [resolved]);
  const pinnedIds = useMemo(
    () => resolved.filter((entry) => entry.origin === 'pinned').map((entry) => entry.runtimeId),
    [resolved],
  );
  const personalIds = useMemo(
    () => resolved.filter((entry) => entry.origin === 'personal').map((entry) => entry.runtimeId),
    [resolved],
  );
  const runtimeIds = useMemo(() => [...pinnedIds, ...personalIds], [personalIds, pinnedIds]);
  const byRuntimeId = useMemo(
    () => new Map(resolved.map((entry) => [entry.runtimeId, entry])),
    [resolved],
  );

  return {
    resolved,
    pinnedIds,
    personalIds,
    runtimeIds,
    tabDefs,
    byRuntimeId,
    customCount: customTabs.length,
  };
}
