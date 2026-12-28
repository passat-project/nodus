import { Plus, Search, Settings, Table2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import {
  useRegistries,
  useRegistryAccessSummary,
} from '../../../../shared/registries/api/registries-api.js';
import { RegistryTableView } from '../../../../shared/registries/components/registry-table-view.js';
import { ResizableLeftPane } from '../../../../shared/ui/resizable-left-pane.js';
import { RegistryCreateDialog } from './registry-create-dialog.js';
import { RegistryListFilterMenu } from './registry-list-filter-menu.js';
import { RegistrySettingsDialog } from './registry-settings-dialog.js';

/** Параметры изменяемой левой колонки раздела «Автоматизация → Реестры» (#1603). */
const REGISTRIES_SIDEBAR_STORAGE_KEY = 'nodus-automation-registries-sidebar-width-v1';
const REGISTRIES_SIDEBAR_DEFAULT_WIDTH = 320;
const REGISTRIES_SIDEBAR_MIN_WIDTH = 240;
const REGISTRIES_SIDEBAR_MAX_WIDTH = 520;

/**
 * Вкладка «Автоматизация → Реестры» (#636, #1603):
 * строго повторяет двухпанельную геометрию Мессенджера (`messenger-body.tsx`) и
 * Базы знаний (`kb-space-workspace.tsx`):
 * - обе панели на едином тоне `bg-card`, разделены ресайзабельной перегородкой `ResizableLeftPane`;
 * - шапка левой панели (`h-14 border-b border-border`) и единая шапка таблицы справа
 *   (`h-14 border-b border-border`) образуют сплошную горизонтальную линию до пикселя;
 * - слева в шапке только строка поиска и компактные иконки (архив, `+` создания реестра).
 */
export function RegistriesTab() {
  const { data: summary, isLoading: summaryLoading } = useRegistryAccessSummary();
  const canManage = summary?.canManage ?? false;
  const hasAnyAccess = summary?.hasAnyAccess ?? false;

  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const { data: registries = [], isLoading } = useRegistries({
    includeArchived: canManage && showArchived,
    enabled: hasAnyAccess,
  });
  const { data: registryDefinitions = [] } = useCustomFieldDefinitions('registry');

  // Фильтрация реестров по названию с fallback по раскладке клавиатуры.
  const filtered = useMemo(
    () => filterWithLayoutFallback(registries, search, (r, q) => r.name.toLowerCase().includes(q)),
    [registries, search],
  );

  const activeRegistry = useMemo(
    () => registries.find((r) => r.id === selectedId) ?? filtered[0] ?? null,
    [registries, filtered, selectedId],
  );

  const activeDefinitions = useMemo(() => {
    if (!activeRegistry) return [];
    return registryDefinitions.filter((d) => d.bindings.registryIds.includes(activeRegistry.id));
  }, [registryDefinitions, activeRegistry]);

  if (!summaryLoading && !hasAnyAccess) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center bg-card p-8">
        <div className="flex max-w-sm flex-col items-center gap-2 text-center">
          <Table2 className="size-8 text-muted-foreground/60" strokeWidth={1.5} />
          <p className="text-sm font-medium text-foreground">{ui.registries.emptyList}</p>
          <p className="text-xs text-muted-foreground">{ui.registries.emptyListHint}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-card">
      {/* Левая колонка — единая ресайзабельная панель: тон bg-card, шапка h-14. */}
      <ResizableLeftPane
        as="aside"
        storageKey={REGISTRIES_SIDEBAR_STORAGE_KEY}
        defaultWidth={REGISTRIES_SIDEBAR_DEFAULT_WIDTH}
        minWidth={REGISTRIES_SIDEBAR_MIN_WIDTH}
        maxWidth={REGISTRIES_SIDEBAR_MAX_WIDTH}
        minOtherWidth={420}
      >
        <div className="flex h-14 shrink-0 items-center gap-1.5 border-b border-border px-2.5">
          {/* Канон БЗ (kb-tree.tsx): фильтр — иконкой ВНУТРИ строки поиска справа,
              снаружи справа от поиска — только «+». */}
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={ui.common.searchPlaceholder}
              aria-label={ui.registries.searchRegistries}
              className={cn('h-8 pl-8 text-sm', search ? 'pr-14' : 'pr-8')}
            />
            <div className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-0.5">
              {search ? (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label={ui.filters.reset}
                  className="flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" strokeWidth={1.75} />
                </button>
              ) : null}
              {canManage ? (
                <RegistryListFilterMenu
                  showArchived={showArchived}
                  onShowArchivedChange={setShowArchived}
                />
              ) : null}
            </div>
          </div>
          {canManage ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={ui.registries.create}
              title={ui.registries.create}
              onClick={() => setCreateOpen(true)}
              className="size-8 shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Plus className="size-4" strokeWidth={1.75} />
            </Button>
          ) : null}
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
          {isLoading ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              {ui.common.loading}
            </p>
          ) : filtered.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              {ui.registries.emptyList}
            </p>
          ) : (
            filtered.map((reg) => {
              const active = reg.id === activeRegistry?.id;
              return (
                <button
                  key={reg.id}
                  type="button"
                  onClick={() => setSelectedId(reg.id)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                    active
                      ? 'bg-accent font-medium text-foreground'
                      : 'text-secondary-foreground hover:bg-accent/50',
                    reg.archivedAt && 'opacity-60',
                  )}
                >
                  <Table2 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span className="min-w-0 flex-1 truncate">{reg.name}</span>
                </button>
              );
            })
          )}
        </div>
      </ResizableLeftPane>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
        {activeRegistry ? (
          <>
            <RegistryTableView
              key={`table:${activeRegistry.id}`}
              registry={activeRegistry}
              definitions={activeDefinitions}
              showTitle
              headerRight={
                activeRegistry.viewer.canManage ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-8 shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
                    aria-label={ui.registries.settings}
                    title={ui.registries.settingsTooltip}
                    onClick={() => setSettingsOpen(true)}
                  >
                    <Settings className="size-4" strokeWidth={1.75} />
                  </Button>
                ) : null
              }
            />

            {activeRegistry.viewer.canManage ? (
              <RegistrySettingsDialog
                key={`settings:${activeRegistry.id}`}
                open={settingsOpen}
                registry={activeRegistry}
                boundDefinitions={activeDefinitions}
                onClose={() => setSettingsOpen(false)}
              />
            ) : null}
          </>
        ) : (
          <>
            {/* Продолжение сплошной горизонтальной линии h-14 даже в пустом состоянии. */}
            <div className="h-14 shrink-0 border-b border-border" />
            <div className="flex min-h-0 flex-1 items-center justify-center p-8">
              <div className="flex max-w-sm flex-col items-center gap-3 text-center">
                <Table2 className="size-8 text-muted-foreground/60" strokeWidth={1.5} />
                <p className="text-sm font-medium text-foreground">{ui.registries.emptyList}</p>
                <p className="text-xs text-muted-foreground">{ui.registries.emptyListHint}</p>
                {canManage ? (
                  <Button
                    type="button"
                    size="sm"
                    className="mt-1 gap-1.5"
                    onClick={() => setCreateOpen(true)}
                  >
                    <Plus className="size-3.5" strokeWidth={2} />
                    <span className="leading-none pt-px">{ui.registries.create}</span>
                  </Button>
                ) : null}
              </div>
            </div>
          </>
        )}
      </section>

      {canManage ? (
        <RegistryCreateDialog
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          onCreated={(created) => setSelectedId(created.id)}
        />
      ) : null}
    </div>
  );
}
