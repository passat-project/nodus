import { useMemo, useState } from 'react';
import {
  CARD_TAB_LIMITS,
  ui,
  type CardTabHostKind,
  type CardTabRelationKind,
  type CardTabScope,
  type CardTabSource,
  type PinnedCardTab,
  type Registry,
  type ReportSummary,
  type SavedView,
} from '@nodus/contracts';

import {
  allowedScopesFor,
  allowedSourcesFor,
  isScopeAvailableInContext,
  type CardTabHostContext,
} from './card-tabs-model.js';

/** Автоматическое название новой вкладки по выбранному источнику. */
export function suggestTabTitle(
  sourceKind: CardTabSource['kind'],
  registry: Registry | undefined,
  view: SavedView | undefined,
  relationKind: CardTabRelationKind,
  report?: ReportSummary,
): string {
  if (sourceKind === 'registry') return registry?.name ?? ui.cardSourceTabs.sources.registry;
  if (sourceKind === 'saved_view') return view?.name ?? ui.cardSourceTabs.sources.saved_view;
  if (sourceKind === 'report') return report?.title ?? ui.cardSourceTabs.sources.report;
  if (sourceKind === 'related_chat') {
    return `${ui.cardSourceTabs.sources.related_chat}: ${ui.cardSourceTabs.relationKinds[relationKind]}`;
  }
  return ui.cardSourceTabs.sources.related_records;
}

/** Состояние формы выбора источника, цели, рамки и названия вкладки (#637). */
export function useCardTabDraft({
  hostKind,
  hostContext,
  onlySources,
  registries,
  savedViews,
  reports = [],
}: {
  hostKind: CardTabHostKind;
  hostContext?: CardTabHostContext;
  onlySources?: readonly CardTabSource['kind'][];
  registries: readonly Registry[];
  savedViews: readonly SavedView[];
  reports?: readonly ReportSummary[];
}) {
  const sources = useMemo(
    () => (onlySources && onlySources.length > 0 ? onlySources : allowedSourcesFor(hostKind)),
    [hostKind, onlySources],
  );
  const activeRegistries = useMemo(() => registries.filter((reg) => !reg.archivedAt), [registries]);

  const [sourceKind, setSourceKind] = useState<CardTabSource['kind']>(sources[0] ?? 'registry');
  const [registryId, setRegistryId] = useState('');
  const [viewId, setViewId] = useState('');
  const [reportId, setReportId] = useState('');
  const [relationKind, setRelationKind] = useState<CardTabRelationKind>('relates');
  const [scope, setScope] = useState<CardTabScope>(
    allowedScopesFor(hostKind, 'registry')[0] ?? 'project',
  );
  const [title, setTitle] = useState('');
  const [titleEdited, setTitleEdited] = useState(false);

  const effectiveRegistryId = activeRegistries.some((r) => r.id === registryId)
    ? registryId
    : (activeRegistries[0]?.id ?? '');
  const effectiveViewId = savedViews.some((v) => v.id === viewId)
    ? viewId
    : (savedViews[0]?.id ?? '');
  const effectiveReportId = reports.some((r) => r.id === reportId)
    ? reportId
    : (reports[0]?.id ?? '');
  const selectedView = savedViews.find((v) => v.id === effectiveViewId);

  const validScopes = useMemo<readonly CardTabScope[]>(() => {
    if (sourceKind === 'registry') return allowedScopesFor(hostKind, 'registry');
    if (sourceKind === 'saved_view') {
      const base = allowedScopesFor(hostKind, 'saved_view');
      // Списки писем и папок фильтруются только в рамке проекта: у писем нет папки,
      // а каталог папок проекта не имеет узкой рамки подпапки (#637).
      return selectedView && selectedView.entity !== 'task'
        ? base.filter((item) => item === 'project')
        : base;
    }
    return [];
  }, [hostKind, selectedView, sourceKind]);
  const availableScopes = useMemo(
    () =>
      hostContext
        ? validScopes.filter((item) => isScopeAvailableInContext(item, hostContext))
        : validScopes,
    [hostContext, validScopes],
  );
  const effectiveScope: CardTabScope | null = availableScopes.includes(scope)
    ? scope
    : (availableScopes[0] ?? null);

  const suggestedTitle = useMemo(
    () =>
      suggestTabTitle(
        sourceKind,
        activeRegistries.find((r) => r.id === effectiveRegistryId),
        savedViews.find((v) => v.id === effectiveViewId),
        relationKind,
        reports.find((r) => r.id === effectiveReportId),
      ),
    [
      activeRegistries,
      effectiveRegistryId,
      effectiveReportId,
      effectiveViewId,
      relationKind,
      reports,
      savedViews,
      sourceKind,
    ],
  );
  const displayedTitle = titleEdited ? title : suggestedTitle;
  const needsScope = sourceKind === 'registry' || sourceKind === 'saved_view';

  const canBuild =
    displayedTitle.trim().length > 0 &&
    (!needsScope || effectiveScope !== null) &&
    ((sourceKind === 'registry' && effectiveRegistryId.length > 0) ||
      (sourceKind === 'saved_view' && effectiveViewId.length > 0) ||
      (sourceKind === 'report' && effectiveReportId.length > 0) ||
      sourceKind === 'related_chat' ||
      sourceKind === 'related_records');

  const buildTab = (prefix: 'tab' | 'my'): PinnedCardTab | null => {
    if (!canBuild) return null;
    const source: CardTabSource =
      sourceKind === 'registry'
        ? { kind: 'registry', registryId: effectiveRegistryId, scope: effectiveScope! }
        : sourceKind === 'saved_view'
          ? {
              kind: 'saved_view',
              viewId: effectiveViewId,
              scope: effectiveScope === 'folder' ? 'folder' : 'project',
            }
          : sourceKind === 'report'
            ? { kind: 'report', reportId: effectiveReportId, scope: 'project' }
            : sourceKind === 'related_chat'
              ? { kind: 'related_chat', relationKind }
              : { kind: 'related_records' };
    return {
      id: `${prefix}-${crypto.randomUUID().slice(0, 8)}`,
      title: displayedTitle.trim().slice(0, CARD_TAB_LIMITS.titleMax),
      source,
    };
  };

  const resetTitle = () => {
    setTitle('');
    setTitleEdited(false);
  };

  return {
    sources,
    activeRegistries,
    savedViews,
    reports,
    sourceKind,
    setSourceKind: (next: CardTabSource['kind']) => {
      setSourceKind(next);
      setTitleEdited(false);
    },
    effectiveRegistryId,
    setRegistryId: (next: string) => {
      setRegistryId(next);
      setTitleEdited(false);
    },
    effectiveViewId,
    setViewId: (next: string) => {
      setViewId(next);
      setTitleEdited(false);
    },
    effectiveReportId,
    setReportId: (next: string) => {
      setReportId(next);
      setTitleEdited(false);
    },
    relationKind,
    setRelationKind: (next: CardTabRelationKind) => {
      setRelationKind(next);
      setTitleEdited(false);
    },
    validScopes,
    availableScopes,
    effectiveScope,
    setScope,
    needsScope,
    displayedTitle,
    setTitle: (next: string) => {
      setTitle(next);
      setTitleEdited(true);
    },
    canBuild,
    buildTab,
    resetTitle,
  };
}
