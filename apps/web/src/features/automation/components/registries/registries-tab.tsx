import { Lock, Plus, Search, Settings2, Table2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import {
  useRegistries,
  useRegistryAccessSummary,
} from '../../../../shared/registries/api/registries-api.js';
import { RegistryTableView } from '../../../../shared/registries/components/registry-table-view.js';
import { RegistryCreateDialog } from './registry-create-dialog.js';
import { RegistrySettingsDialog } from './registry-settings-dialog.js';

/**
 * Вкладка «Автоматизация → Реестры» (#636):
 * - слева — список доступных пользователю реестров (по правам `view`), поиск и
 *   кнопка «Создать реестр» (только у настройщика `workflow.manage`);
 * - справа — таблица выбранного реестра (`RegistryTableView`) с шапкой, бейджем
 *   «Только добавление» и шестерёнкой настроек (только у настройщика).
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

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return registries;
    return registries.filter((r) => r.name.toLowerCase().includes(q));
  }, [registries, search]);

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
      <div className="flex min-h-0 flex-1 items-center justify-center p-8">
        <div className="flex max-w-sm flex-col items-center gap-2 text-center">
          <Table2 className="size-8 text-muted-foreground/60" strokeWidth={1.5} />
          <p className="text-sm font-medium text-foreground">{ui.registries.emptyList}</p>
          <p className="text-xs text-muted-foreground">{ui.registries.emptyListHint}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside className="flex w-56 shrink-0 flex-col border-r border-border bg-card/40">
        <div className="flex flex-col gap-2 border-b border-border/60 p-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {ui.registries.listTitle}
            </h2>
            {canManage ? (
              <Button
                type="button"
                size="sm"
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => setCreateOpen(true)}
              >
                <Plus className="size-3.5" strokeWidth={2} />
                <span className="leading-none pt-px">{ui.common.create}</span>
              </Button>
            ) : null}
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={ui.registries.searchRegistries}
              className="h-8 pl-8 text-xs"
            />
          </div>
          {canManage ? (
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <Checkbox
                checked={showArchived}
                onCheckedChange={(checked) => setShowArchived(Boolean(checked))}
              />
              <span className="leading-none pt-px">{ui.registries.showArchived}</span>
            </label>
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
                  {reg.appendOnly ? (
                    <Lock
                      className="size-3 shrink-0 text-muted-foreground"
                      strokeWidth={1.75}
                      aria-label={ui.registries.appendOnlyBadge}
                    />
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        {activeRegistry ? (
          <>
            <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="truncate text-sm font-semibold text-foreground">
                  {activeRegistry.name}
                </h1>
                {activeRegistry.appendOnly ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-muted/40 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                    <Lock className="size-3" strokeWidth={1.75} />
                    <span className="leading-none pt-px">{ui.registries.appendOnlyBadge}</span>
                  </span>
                ) : null}
                {activeRegistry.archivedAt ? (
                  <span className="inline-flex shrink-0 items-center rounded-md border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-[11px] text-warning">
                    <span className="leading-none pt-px">{ui.registries.archivedBadge}</span>
                  </span>
                ) : null}
                {activeRegistry.description ? (
                  <span className="hidden truncate text-xs text-muted-foreground md:inline">
                    — {activeRegistry.description}
                  </span>
                ) : null}
              </div>
              {activeRegistry.viewer.canManage ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1.5 text-xs"
                  title={ui.registries.settingsTooltip}
                  onClick={() => setSettingsOpen(true)}
                >
                  <Settings2 className="size-3.5" strokeWidth={1.75} />
                  <span className="leading-none pt-px">{ui.registries.settings}</span>
                </Button>
              ) : null}
            </header>

            <RegistryTableView registry={activeRegistry} definitions={activeDefinitions} />

            {activeRegistry.viewer.canManage ? (
              <RegistrySettingsDialog
                open={settingsOpen}
                registry={activeRegistry}
                boundDefinitions={activeDefinitions}
                onClose={() => setSettingsOpen(false)}
              />
            ) : null}
          </>
        ) : (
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
