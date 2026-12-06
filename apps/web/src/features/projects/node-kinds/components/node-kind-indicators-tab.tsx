import { useState } from 'react';
import { NODE_KIND_LIMITS, ui, type FolderIndicatorDef, type NodeKind } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';
import { ArrowDown, ArrowUp, Gauge, Plus, Trash2 } from 'lucide-react';
import { cn } from '@nodus/ui/lib/utils';

import { useUpdateNodeKind } from '../api/node-kinds-api.js';
import { NodeKindIndicatorPanel } from './node-kind-indicator-panel.js';

/**
 * Вкладка «Показатели» экрана типа папки (#865, ADR-0042):
 * список настроенных указателей и сводок типа папки с предпросмотром правила
 * простым русским текстом, порядком и правой боковой панелью редактирования.
 */
export function NodeKindIndicatorsTab({ kind, canSetup }: { kind: NodeKind; canSetup: boolean }) {
  const update = useUpdateNodeKind();
  const [editing, setEditing] = useState<FolderIndicatorDef | null>(null);
  const indicators = kind.indicators ?? [];
  const limitReached = indicators.length >= NODE_KIND_LIMITS.indicators;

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
    setEditing(fresh);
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
    if (editing?.id === id) setEditing(null);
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
    <div className="relative flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">
              {ui.nodeKinds.indicators.sectionTitle}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {ui.nodeKinds.indicators.restrictedTypeHint}
            </p>
          </div>
          {canSetup ? (
            <Button
              size="sm"
              disabled={limitReached}
              onClick={handleAdd}
              title={
                limitReached
                  ? ui.nodeKinds.indicators.limitReached.replace(
                      '{max}',
                      String(NODE_KIND_LIMITS.indicators),
                    )
                  : undefined
              }
            >
              <Plus className="size-3.5" />
              {ui.nodeKinds.indicators.add}
            </Button>
          ) : null}
        </div>

        {indicators.length === 0 ? (
          <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border p-8">
            <Empty>
              <EmptyTitle>{ui.nodeKinds.screen.metrics}</EmptyTitle>
              <EmptyDescription>{ui.nodeKinds.screen.metricsEmpty}</EmptyDescription>
            </Empty>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {indicators.map((ind, index) => {
              const active = editing?.id === ind.id;
              return (
                <li
                  key={ind.id}
                  onClick={() => setEditing(ind)}
                  className={cn(
                    'flex cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 transition-colors hover:bg-accent/40',
                    active && 'border-primary/50 bg-accent/50',
                  )}
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent text-muted-foreground">
                    <Gauge className="size-4" strokeWidth={1.75} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {ind.name}
                      </span>
                      <span className="inline-flex h-5 shrink-0 items-center rounded bg-muted px-1.5 text-xs leading-none text-muted-foreground">
                        {ind.kind === 'pointer'
                          ? ui.nodeKinds.indicators.kindPointer
                          : ui.nodeKinds.indicators.kindSummary}
                      </span>
                      {ind.showInTree ? (
                        <span className="inline-flex h-5 shrink-0 items-center rounded bg-primary/10 px-1.5 text-xs leading-none text-primary">
                          {ui.nodeKinds.indicators.showInTree}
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
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={index === 0}
                        aria-label={ui.nodeKinds.indicators.moveUp}
                        onClick={() => handleMove(index, -1)}
                      >
                        <ArrowUp className="size-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={index === indicators.length - 1}
                        aria-label={ui.nodeKinds.indicators.moveDown}
                        onClick={() => handleMove(index, 1)}
                      >
                        <ArrowDown className="size-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-muted-foreground hover:text-destructive"
                        aria-label={ui.nodeKinds.indicators.delete}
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

      <NodeKindIndicatorPanel
        indicator={editing}
        canSetup={canSetup}
        onClose={() => setEditing(null)}
        onSave={handleSaveOne}
        onDelete={handleRemove}
      />
    </div>
  );
}

/** Краткое описание правила показателя на русском для списка. */
export function indicatorRuleSummary(ind: FolderIndicatorDef): string {
  const s = ui.nodeKinds.indicators;
  if (ind.kind === 'pointer') {
    if (ind.source.kind === 'registry_rows') {
      return `${s.sourceRegistry} · ${orderLabel(ind.source.order)}`;
    }
    return `${s.sourceTasks} · ${modeLabel(ind.source.mode)} · ${orderLabel(ind.source.order)}`;
  }
  const src = ind.source.kind === 'folder_tasks' ? s.sourceTasks : s.sourceRegistry;
  return `${src} · ${aggregateLabel(ind.aggregate.fn)}`;
}

function modeLabel(mode: string): string {
  const s = ui.nodeKinds.indicators;
  switch (mode) {
    case 'active_or_issued':
      return s.modeActiveOrIssued;
    case 'active_only':
      return s.modeActiveOnly;
    case 'issued_only':
      return s.modeIssuedOnly;
    default:
      return s.modeAnyNonCancelled;
  }
}

function orderLabel(order: string): string {
  const s = ui.nodeKinds.indicators;
  switch (order) {
    case 'newest':
      return s.orderNewest;
    case 'oldest':
      return s.orderOldest;
    case 'nearest_deadline':
      return s.orderNearestDeadline;
    case 'latest_issued':
      return s.orderLatestIssued;
    default:
      return s.orderLatestUpdated;
  }
}

function aggregateLabel(fn: string): string {
  const s = ui.nodeKinds.indicators;
  switch (fn) {
    case 'count':
      return s.aggCount;
    case 'ratio':
      return s.aggRatio;
    case 'all':
      return s.aggAll;
    case 'any':
      return s.aggAny;
    case 'sum':
      return s.aggSum;
    case 'min':
      return s.aggMin;
    default:
      return s.aggMax;
  }
}
