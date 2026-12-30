import { ArrowUpRight } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import {
  formatDurationMinutes,
  ui,
  type WidgetQueryPayload,
  type WidgetTableRow,
  type WidgetValueFormat,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatDateTimeShort } from '../../lib/format.js';
import { useDashboardRuntime } from '../model/dashboard-runtime.js';
import { isInternalPortalPath } from './widget-icons.js';

type TablePayload = Extract<WidgetQueryPayload, { kind: 'table' }>;

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Сырой timestamp из SQL (`YYYY-MM-DD HH:MM:SS[.SSS]±HH[:MM]`) или ISO. */
const TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/;

/** Приводит ячейку табличного виджета к человекочитаемому тексту (даты и длительности BI, #2070). */
export function formatTableCellValue(
  raw: string | number | null | undefined,
  format?: WidgetValueFormat,
): string {
  if (raw === null || raw === undefined || raw === '') return '—';
  if (format === 'duration_minutes') {
    const num = typeof raw === 'number' ? raw : Number(raw);
    if (Number.isFinite(num)) return formatDurationMinutes(num);
  }
  if (typeof raw === 'string') {
    const dateOnly = DATE_ONLY_RE.exec(raw);
    if (dateOnly) return `${dateOnly[3]}.${dateOnly[2]}.${dateOnly[1]}`;
    if (TIMESTAMP_RE.test(raw)) {
      // Нормализуем SQL-формат (`YYYY-MM-DD HH:MM:SS+00` → ISO 8601 с `T` и `±HH:MM`) для WebKit/Safari.
      const iso = raw.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
      const parsed = new Date(iso);
      if (!Number.isNaN(parsed.getTime())) return formatDateTimeShort(parsed.toISOString());
    }
  }
  return String(raw);
}

interface TableWidgetProps {
  data: TablePayload;
  isEditing: boolean;
}

/**
 * Мини-таблица записей BI-виджета (`kind: 'table'`, #1466):
 * отображает до 50 строк с колонками конструктора и открывает карточку сущности по клику.
 */
export function TableWidget({ data, isEditing }: TableWidgetProps) {
  const navigate = useNavigate();
  const runtime = useDashboardRuntime();

  const handleOpenRow = (row: WidgetTableRow) => {
    if (isEditing) return;
    if (runtime.onOpenEntityCard?.(row.entityKind, row.id, row.route) === true) {
      return;
    }
    if (row.route && isInternalPortalPath(row.route)) {
      void navigate({ href: row.route });
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-auto border-t border-border/70 pt-1">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              {data.columns.map((col) => (
                <th
                  key={col.key}
                  className="sticky top-0 bg-card px-2 py-1.5 text-left font-medium whitespace-nowrap"
                >
                  {col.label}
                </th>
              ))}
              {!isEditing ? <th className="sticky top-0 w-6 bg-card" /> : null}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row, rowIdx) => {
              const clickable =
                !isEditing && Boolean(row.id) && Boolean(runtime.onOpenEntityCard || row.route);
              return (
                <tr
                  key={`${row.id}:${rowIdx}`}
                  onClick={clickable ? () => handleOpenRow(row) : undefined}
                  className={cn(
                    'group/row border-b border-border/50 last:border-b-0 transition-colors',
                    clickable && 'cursor-pointer hover:bg-accent/50',
                  )}
                >
                  {data.columns.map((col, idx) => {
                    const raw = row.cells[col.key];
                    return (
                      <td
                        key={col.key}
                        className={cn(
                          'max-w-[220px] truncate px-2 py-1.5',
                          idx === 0 ? 'font-medium text-foreground' : 'text-muted-foreground',
                          (typeof raw === 'number' || col.format === 'duration_minutes') &&
                            'font-mono whitespace-nowrap tabular-nums',
                        )}
                      >
                        {formatTableCellValue(raw, col.format)}
                      </td>
                    );
                  })}
                  {!isEditing ? (
                    <td className="px-1 py-1.5 text-right text-muted-foreground">
                      {clickable ? (
                        <ArrowUpRight className="inline size-4 opacity-0 transition-opacity group-hover/row:opacity-100" />
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {data.total > data.rows.length ? (
        <div className="shrink-0 pt-1.5 text-right font-mono text-[11px] text-muted-foreground tabular-nums">
          {ui.reports.labels.tableShownPrefix} {data.rows.length} {ui.reports.labels.tableShownOf}{' '}
          {data.total}
        </div>
      ) : null}
    </div>
  );
}
