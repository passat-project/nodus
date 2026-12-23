import { useMemo, useState } from 'react';
import {
  filterWithLayoutFallback,
  NODE_KIND_LIMITS,
  ui,
  type FolderIndicatorDef,
  type NodeKind,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { ArrowDown, ArrowUp, Gauge, Plus, Trash2 } from 'lucide-react';

import { EntityCardList } from '../../../../shared/ui/entity-card-list.js';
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
 * `ListToolbar`), единый список карточек (`EntityCardList`) и центральное окно
 * настроек (`NodeKindIndicatorDialog`).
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

  const query = toolbar.query.trim();
  // Поиск показателей вида папки с автоматическим переключением раскладки.
  const visible = useMemo(
    () =>
      filterWithLayoutFallback(
        indicators,
        toolbar.query,
        (ind, needle) =>
          ind.name.toLowerCase().includes(needle) ||
          indicatorRuleSummary(ind).toLowerCase().includes(needle),
      ),
    [indicators, toolbar.query],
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

      <EntityCardList
        items={visible}
        itemKey={(ind) => ind.id}
        label={ui.nodeKinds.screen.metrics}
        emptyDescription={
          indicators.length === 0 ? ui.nodeKinds.screen.metricsEmpty : s.searchEmpty
        }
        onOpen={(ind) => setEditing({ item: ind, existing: true })}
        icon={() => (
          <span className="flex size-7 items-center justify-center rounded-lg bg-accent text-muted-foreground">
            <Gauge className="size-4" strokeWidth={1.75} />
          </span>
        )}
        title={(ind) => ind.name}
        badges={(ind) => (
          <>
            <span className="inline-flex h-5 shrink-0 items-center rounded bg-muted px-1.5 pt-px text-xs leading-none text-muted-foreground">
              {ind.kind === 'pointer' ? s.kindPointer : s.kindSummary}
            </span>
            {ind.showInTree ? (
              <span className="inline-flex h-5 shrink-0 items-center rounded bg-primary/10 px-1.5 pt-px text-xs leading-none text-primary">
                {s.showInTree}
              </span>
            ) : null}
          </>
        )}
        subtitle={(ind) => indicatorRuleSummary(ind)}
        trailing={
          canSetup
            ? (ind) => {
                const index = indicators.findIndex((entry) => entry.id === ind.id);
                return (
                  <div className="flex items-center gap-0.5">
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
                );
              }
            : undefined
        }
      />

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
