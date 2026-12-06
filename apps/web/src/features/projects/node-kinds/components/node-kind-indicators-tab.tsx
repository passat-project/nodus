import { useMemo, useState } from 'react';
import { NODE_KIND_LIMITS, ui, type FolderIndicatorDef, type NodeKind } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyDescription } from '@nodus/ui/components/empty';
import { ArrowDown, ArrowUp, Gauge, Plus, Trash2 } from 'lucide-react';

import { CardTabToolbar } from '../../../../shared/ui/entity-card/card-tab-toolbar.js';
import type { FilterFieldDef } from '../../../../shared/views/list-filters.js';
import { ListToolbar } from '../../../../shared/views/list-toolbar.js';
import { useListToolbar } from '../../../../shared/views/use-list-toolbar.js';
import { useUpdateNodeKind } from '../api/node-kinds-api.js';
import { NodeKindIndicatorDialog } from './node-kind-indicator-dialog.js';

const VIEW_KEY = 'processes.kind-indicators';

/**
 * Вкладка «Показатели» экрана типа папки (#865, ADR-0042):
 * каноничный тулбар с кнопкой создания слева и поиском (`CardTabToolbar` +
 * `ListToolbar`), без дублирования заголовка вкладки, списочное представление
 * показателей и центральное окно настроек (`NodeKindIndicatorDialog`).
 */
export function NodeKindIndicatorsTab({ kind, canSetup }: { kind: NodeKind; canSetup: boolean }) {
  const update = useUpdateNodeKind();
  const toolbar = useListToolbar(VIEW_KEY);
  const [editing, setEditing] = useState<{ item: FolderIndicatorDef; existing: boolean } | null>(
    null,
  );
  const indicators = useMemo(() => kind.indicators ?? [], [kind.indicators]);
  const limitReached = indicators.length >= NODE_KIND_LIMITS.indicators;
  const s = ui.nodeKinds.indicators;

  const query = toolbar.query.trim().toLowerCase();
  const visible = useMemo(
    () =>
      indicators.filter(
        (ind) =>
          !query ||
          ind.name.toLowerCase().includes(query) ||
          indicatorRuleSummary(ind).toLowerCase().includes(query),
      ),
    [indicators, query],
  );

  function saveList(next: FolderIndicatorDef[]) {
    update.mutate({ id: kind.id, indicators: next });
  }

  function handleAdd() {
    const fresh: FolderIndicatorDef = {
      id: crypto.randomUUID(),
      kind: 'pointer',
      name: '',
      showInTree: false,
      source: {
        kind: 'folder_tasks',
        typeIds: [],
        mode: 'active_or_issued',
        order: 'newest',
        extract: { kind: 'stage' },
      },
      where: [],
    };
    setEditing({ item: fresh, existing: false });
  }

  function handleSaveOne(item: FolderIndicatorDef) {
    const exists = indicators.some((entry) => entry.id === item.id);
    const next = exists
      ? indicators.map((entry) => (entry.id === item.id ? item : entry))
      : [...indicators, item];
    saveList(next);
    setEditing(null);
  }

  function handleRemove(id: string) {
    saveList(indicators.filter((entry) => entry.id !== id));
    if (editing?.item.id === id) setEditing(null);
  }

  function handleMove(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= indicators.length) return;
    const next = [...indicators];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved!);
    saveList(next);
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <CardTabToolbar>
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={[] as FilterFieldDef<FolderIndicatorDef>[]}
          left={
            canSetup ? (
              <Button
                disabled={limitReached}
                onClick={handleAdd}
                title={
                  limitReached
                    ? s.limitReached.replace('{max}', String(NODE_KIND_LIMITS.indicators))
                    : undefined
                }
              >
                <Plus data-icon="inline-start" />
                {s.add}
              </Button>
            ) : undefined
          }
        />
      </CardTabToolbar>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-6">
        {indicators.length === 0 ? (
          <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border p-8">
            <Empty>
              <EmptyDescription>{ui.nodeKinds.screen.metricsEmpty}</EmptyDescription>
            </Empty>
          </div>
        ) : visible.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-8">
            <Empty>
              <EmptyDescription>{s.searchEmpty}</EmptyDescription>
            </Empty>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {visible.map((ind) => {
              const index = indicators.findIndex((entry) => entry.id === ind.id);
              return (
                <li
                  key={ind.id}
                  onClick={() => setEditing({ item: ind, existing: true })}
                  className="flex cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 transition-colors hover:bg-accent/40"
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent text-muted-foreground">
                    <Gauge className="size-4" strokeWidth={1.75} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {ind.name}
                      </span>
                      <span className="inline-flex h-5 shrink-0 items-center rounded bg-muted px-1.5 text-xs leading-none pt-px text-muted-foreground">
                        {ind.kind === 'pointer' ? s.kindPointer : s.kindSummary}
                      </span>
                      {ind.showInTree ? (
                        <span className="inline-flex h-5 shrink-0 items-center rounded bg-primary/10 px-1.5 text-xs leading-none pt-px text-primary">
                          {s.showInTree}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {indicatorRuleSummary(ind)}
                    </p>
                  </div>
                  {canSetup ? (
                    <div
                      className="flex shrink-0 items-center gap-0.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {!query ? (
                        <>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            disabled={index <= 0}
                            aria-label={s.moveUp}
                            onClick={() => handleMove(index, -1)}
                          >
                            <ArrowUp className="size-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            disabled={index >= indicators.length - 1}
                            aria-label={s.moveDown}
                            onClick={() => handleMove(index, 1)}
                          >
                            <ArrowDown className="size-3.5" />
                          </Button>
                        </>
                      ) : null}
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-muted-foreground hover:text-destructive"
                        aria-label={s.delete}
                        onClick={() => handleRemove(ind.id)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {editing ? (
        <NodeKindIndicatorDialog
          key={editing.item.id}
          indicator={editing.item}
          isExisting={editing.existing}
          canSetup={canSetup}
          onClose={() => setEditing(null)}
          onSave={handleSaveOne}
          onDelete={handleRemove}
        />
      ) : null}
    </div>
  );
}

/** Краткое описание правила показателя на русском для строки списка. */
export function indicatorRuleSummary(ind: FolderIndicatorDef): string {
  const s = ui.nodeKinds.indicators;
  const sourceLabel = ind.source.kind === 'folder_tasks' ? s.sourceTasks : s.sourceRegistry;
  const parts: string[] = [sourceLabel];

  if (ind.kind === 'pointer') {
    if (ind.source.kind === 'folder_tasks') {
      const modeMap = {
        active_or_issued: s.modeActiveOrIssued,
        active_only: s.modeActiveOnly,
        issued_only: s.modeIssuedOnly,
        any_non_cancelled: s.modeAnyNonCancelled,
      } as const;
      parts.push(modeMap[ind.source.mode]);
    }
  } else {
    const aggMap = {
      count: s.aggCount,
      ratio: s.aggRatio,
      all: s.aggAll,
      any: s.aggAny,
      sum: s.aggSum,
      min: s.aggMin,
      max: s.aggMax,
    } as const;
    parts.push(aggMap[ind.aggregate.fn]);
  }

  if (ind.where.length > 0) {
    parts.push(s.whereCountSummary.replace('{count}', String(ind.where.length)));
  }
  return parts.join(' · ');
}
