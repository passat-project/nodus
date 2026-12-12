import { useMemo } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import {
  CARD_TAB_LIMITS,
  ui,
  type CardTabHostKind,
  type CardTabSource,
  type PinnedCardTab,
  type Registry,
  type ReportSummary,
  type SavedView,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { useRegistries } from '../registries/api/registries-api.js';
import { useCatalogSavedViews } from '../views/list-ext/saved-views-api.js';
import { useProjectReportOptions } from './use-project-report-options.js';
import { CardTabSourceFields, useCardTabDraft } from './card-tab-source-fields.js';
import { sourceTabIcon } from './card-tabs-model.js';

/** Пропсы встроенного редактора «Вкладки по умолчанию» в окне настроек типа (#637). */
export interface CardDefaultTabsEditorProps {
  hostKind: CardTabHostKind;
  tabs: readonly PinnedCardTab[];
  onChange: (next: PinnedCardTab[]) => void;
  readOnly?: boolean;
}

/**
 * Встроенный редактор закреплённых вкладок типа («Автоматизация → Процессы → Вкладки по умолчанию», #637):
 * - список закреплённых вкладок с порядком ↑/↓ и удалением;
 * - встроенная форма добавления в спокойном тоне `bg-muted/20` (без лишних модалок, Закон №4 UI);
 * - немедленное сохранение на каждое изменение.
 */
export function CardDefaultTabsEditor({
  hostKind,
  tabs,
  onChange,
  readOnly = false,
}: CardDefaultTabsEditorProps) {
  const { data: registries = [] } = useRegistries();
  const { data: rawSavedViews = [] } = useCatalogSavedViews();
  const { data: projectReports = [] } = useProjectReportOptions({
    enabled: hostKind === 'project',
    section: 'templates',
  });
  // В настройках типа закрепляем только общие списки: личные виды других
  // сотрудников сервер скроет по `ownerId !== actor.id` (#637).
  const sharedSavedViews = useMemo(
    () => rawSavedViews.filter((view) => view.level !== 'personal'),
    [rawSavedViews],
  );
  const draft = useCardTabDraft({
    hostKind,
    registries,
    savedViews: sharedSavedViews,
    reports: projectReports,
  });

  const handleAdd = () => {
    if (readOnly || tabs.length >= CARD_TAB_LIMITS.pinned) return;
    const nextTab = draft.buildTab('tab');
    if (!nextTab) return;
    onChange([...tabs, nextTab]);
    draft.resetTitle();
  };

  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= tabs.length) return;
    const copy = [...tabs];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item!);
    onChange(copy);
  };

  const remove = (id: string) => {
    onChange(tabs.filter((tab) => tab.id !== id));
  };

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <p className="text-xs leading-relaxed text-muted-foreground">
        {ui.cardSourceTabs.sectionHint}
      </p>

      <div className="flex min-w-0 flex-col gap-2">
        {tabs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-muted/20 px-4 py-6 text-center text-sm text-muted-foreground">
            {ui.cardSourceTabs.emptyDefaultTabs}
          </div>
        ) : (
          <div className="flex min-w-0 flex-col divide-y divide-border/60 rounded-xl border border-border bg-card">
            {tabs.map((tab, index) => (
              <div key={tab.id} className="flex min-w-0 items-center gap-3 px-3.5 py-2.5">
                <span className="text-muted-foreground">{sourceTabIcon(tab.source.kind)}</span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground">{tab.title}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {describeTabSource(
                      tab.source,
                      hostKind,
                      draft.activeRegistries,
                      rawSavedViews,
                      projectReports,
                    )}
                  </div>
                </div>
                {!readOnly ? (
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      disabled={index === 0}
                      aria-label={ui.cardSourceTabs.moveUp}
                      title={ui.cardSourceTabs.moveUp}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp className="size-3.5" strokeWidth={1.75} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      disabled={index === tabs.length - 1}
                      aria-label={ui.cardSourceTabs.moveDown}
                      title={ui.cardSourceTabs.moveDown}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown className="size-3.5" strokeWidth={1.75} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7 text-muted-foreground hover:text-destructive"
                      aria-label={ui.cardSourceTabs.removeTab}
                      title={ui.cardSourceTabs.removeTab}
                      onClick={() => remove(tab.id)}
                    >
                      <Trash2 className="size-3.5" strokeWidth={1.75} />
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      {!readOnly && tabs.length < CARD_TAB_LIMITS.pinned ? (
        <div className="flex min-w-0 flex-col gap-3.5 rounded-xl border border-border bg-muted/20 p-4">
          <NodeLabel label={ui.cardSourceTabs.addTab} />
          <CardTabSourceFields hostKind={hostKind} draft={draft} columns={2} />
          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              className="h-8 gap-1.5"
              disabled={!draft.canBuild}
              onClick={handleAdd}
            >
              <Plus className="size-3.5" strokeWidth={2} />
              <span className="leading-none pt-px">{ui.cardSourceTabs.addTab}</span>
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Краткое описание источника и рамки вкладки для строки списка настроек. */
function describeTabSource(
  source: CardTabSource,
  hostKind: CardTabHostKind,
  registries: readonly Registry[],
  views: readonly SavedView[],
  reports: readonly ReportSummary[],
): string {
  if (source.kind === 'registry') {
    const name =
      registries.find((r) => r.id === source.registryId)?.name ??
      ui.cardSourceTabs.sources.registry;
    return `${ui.cardSourceTabs.sources.registry}: ${name} · ${ui.cardSourceTabs.scopes[hostKind][source.scope]}`;
  }
  if (source.kind === 'saved_view') {
    const name =
      views.find((v) => v.id === source.viewId)?.name ?? ui.cardSourceTabs.sources.saved_view;
    return `${ui.cardSourceTabs.sources.saved_view}: ${name} · ${ui.cardSourceTabs.scopes[hostKind][source.scope]}`;
  }
  if (source.kind === 'report') {
    const name =
      reports.find((r) => r.id === source.reportId)?.title ?? ui.cardSourceTabs.sources.report;
    return `${ui.cardSourceTabs.sources.report}: ${name}`;
  }
  if (source.kind === 'related_chat') {
    return `${ui.cardSourceTabs.sources.related_chat} · ${ui.cardSourceTabs.relationKinds[source.relationKind]}`;
  }
  return ui.cardSourceTabs.sources.related_records;
}
