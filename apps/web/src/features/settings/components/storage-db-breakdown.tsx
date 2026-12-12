import { Database } from 'lucide-react';
import { ui, type StorageDatabaseStats } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { formatStorageBytes } from '../../../shared/lib/format.js';

const strings = ui.portalSettings.storage;

/**
 * Таблица распределения веса PostgreSQL по функциональным группам (#1238).
 * Только чтение — позволяет оценить, какие таблицы растут быстрее всего.
 */
export function StorageDbBreakdown({ database }: { database: StorageDatabaseStats }) {
  return (
    <section className="space-y-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <div>
          <NodeLabel label={strings.cleanup.dbSectionTitle} />
          <p className="mt-0.5 text-xs text-muted-foreground">{strings.cleanup.dbSectionHint}</p>
        </div>
        <span className="inline-flex items-center gap-1.5 font-mono text-sm font-semibold text-foreground tabular-nums">
          <Database className="size-4 text-muted-foreground" strokeWidth={1.75} />
          {formatStorageBytes(database.totalBytes)}
        </span>
      </div>

      <div className="overflow-hidden rounded-xl border border-border/70 bg-card">
        <div className="grid grid-cols-[1fr_5rem_7rem_7rem] items-center gap-3 border-b border-border/70 px-4 py-2 text-label-xs font-semibold text-muted-foreground uppercase">
          <span>{strings.columns.dbGroup}</span>
          <span className="text-right">{strings.columns.dbTables}</span>
          <span className="text-right">{strings.columns.dbShare}</span>
          <span className="text-right">{strings.columns.size}</span>
        </div>
        <div className="divide-y divide-border/60">
          {database.groups.map((group) => (
            <div
              key={group.key}
              className="grid grid-cols-[1fr_5rem_7rem_7rem] items-center gap-3 px-4 py-2.5 text-sm"
            >
              <span className="truncate text-foreground">{strings.dbGroups[group.key]}</span>
              <span className="text-right font-mono text-xs text-muted-foreground tabular-nums">
                {group.tablesCount}
              </span>
              <div className="flex items-center justify-end gap-2">
                <div className="h-1.5 w-12 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{ width: `${Math.min(100, group.sharePercent)}%` }}
                  />
                </div>
                <span className="w-10 text-right font-mono text-xs text-muted-foreground tabular-nums">
                  {group.sharePercent}%
                </span>
              </div>
              <span className="text-right font-mono text-sm font-medium text-foreground tabular-nums">
                {formatStorageBytes(group.bytes)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
