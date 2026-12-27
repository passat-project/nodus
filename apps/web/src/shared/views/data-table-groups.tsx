import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import type { ListGroupBucket, ListTotal, ListTotalValue } from '@nodus/contracts';
import { formatSpentHours } from './letter-table-cells.js';
import { formatTotalValue } from './list-ext/list-grouping.js';

/**
 * Заголовки групп и строка итогов таблицы (#435): грамматика секций
 * существующих списков — моно-заголовок NodeLabel-кеглем со счётчиком
 * tabular-nums (как сводка строки инструментов), сворачивание шевроном (как
 * ветки дерева журнала задач); строка итогов — тихая строка с табличными
 * цифрами внизу таблицы. Счётчики и суммы считает сервер (ListResult).
 */

/** Заголовок группы: имя поля-значения, счётчик, итоги группы. */
export function GroupHeaderRow({
  label,
  group,
  totalsDefs,
  fieldLabels,
  durationFields,
  collapsed,
  onToggle,
}: {
  label: string;
  group: ListGroupBucket | undefined;
  /** Описания итогов (подписи fn) в том же порядке. */
  totalsDefs: readonly ListTotal[];
  /** Карта ключ поля → человекочитаемое название для подписи итогов. */
  fieldLabels?: Readonly<Record<string, string>>;
  /** Ключи кастомных полей типа `duration` (минуты) для форматирования в ч/мин (#1925). */
  durationFields?: ReadonlySet<string>;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const count = group?.count;
  return (
    <div
      role="row"
      className="sticky top-10 z-[5] flex h-12 w-full items-center border-b border-border/60 bg-muted px-4"
    >
      {/* Прилипающий к левому краю контент группы: при горизонтальном скролле
          название группы и счётчик остаются в зоне видимости (#1836). */}
      <div className="sticky left-4 flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={label}
          className="flex min-w-0 items-center gap-1.5 text-left"
        >
          <ChevronRight
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform',
              !collapsed && 'rotate-90',
            )}
            strokeWidth={1.75}
          />
          <span className="min-w-0 truncate text-label-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
            {label}
          </span>
        </button>
        {count !== undefined ? (
          <span className="shrink-0 font-mono text-label-xs text-muted-foreground tabular-nums">
            {count}
          </span>
        ) : null}
      </div>
      {group ? (
        <span className="ml-auto flex shrink-0 items-center gap-2 overflow-hidden pl-4">
          {group.totals.map((total, i) => (
            <span
              key={`${total.fn}-${defField(totalsDefs[i])}`}
              className="font-mono text-label-xs whitespace-nowrap text-muted-foreground tabular-nums"
            >
              {fnLabel(totalsDefs[i], fieldLabels)}{' '}
              {formatTypedTotal(total.value, totalsDefs[i], durationFields)}
            </span>
          ))}
        </span>
      ) : null}
    </div>
  );
}

/** Подпись агрегата итога (I15 — словарь, не fn-имя), с именем поля если передано. */
function fnLabel(
  total: ListTotal | undefined,
  fieldLabels?: Readonly<Record<string, string>>,
): string {
  const t = ui.lists.panel;
  if (!total) return '';
  const fnText =
    total.fn === 'count'
      ? t.totalCount
      : total.fn === 'filled'
        ? t.filled
        : total.fn === 'sum'
          ? t.sum
          : total.fn === 'min'
            ? t.min
            : t.max;
  if (total.fn === 'count') return fnText;
  const fieldName = fieldLabels?.[total.field];
  return fieldName ? `${fnText} (${fieldName})` : fnText;
}

/** Ключ итога (у count поля нет). */
function defField(total: ListTotal | undefined): string {
  return total && total.fn !== 'count' ? total.field : '';
}

/** Форматирование значения итога: для `spentMinutes` и кастомных полей `duration`
 *  показывает часы/минуты (кроме `count` и `filled`, которые считают строки, #465, #1925). */
function formatTypedTotal(
  value: ListTotalValue['value'],
  def: ListTotal | undefined,
  durationFields?: ReadonlySet<string>,
): string {
  const isDurationAgg =
    def &&
    def.fn !== 'count' &&
    def.fn !== 'filled' &&
    (def.field === 'spentMinutes' || durationFields?.has(def.field));
  if (isDurationAgg && typeof value === 'number') {
    return formatSpentHours(value) || `0 ${ui.tasks.minutesShort}`;
  }
  return formatTotalValue(value);
}

/** Строка итогов внизу таблицы: тихие цифры по всей видимой выборке. */
export function TotalsRow({
  totals,
  totalsDefs,
  fieldLabels,
  durationFields,
}: {
  totals: readonly ListTotalValue[];
  totalsDefs: readonly ListTotal[];
  /** Карта ключ поля → человекочитаемое название для подписи итогов. */
  fieldLabels?: Readonly<Record<string, string>>;
  /** Ключи кастомных полей типа `duration` (минуты) для форматирования в ч/мин (#1925). */
  durationFields?: ReadonlySet<string>;
}) {
  if (totals.length === 0) return null;
  return (
    <div
      role="row"
      className="sticky bottom-0 z-[5] flex h-12 w-full items-center border-t border-border bg-card px-4"
    >
      <div className="sticky left-4 flex min-w-0 items-center gap-3 overflow-hidden">
        <span className="shrink-0 text-label-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
          {ui.lists.panel.totalsRow}
        </span>
        <span className="flex min-w-0 items-center gap-3 overflow-hidden">
          {totals.map((total, i) => (
            <span
              key={`${total.fn}-${defField(totalsDefs[i]) || i}`}
              className="font-mono text-label-xs whitespace-nowrap text-foreground tabular-nums"
            >
              {fnLabel(totalsDefs[i], fieldLabels)}:{' '}
              {formatTypedTotal(total.value, totalsDefs[i], durationFields)}
            </span>
          ))}
        </span>
      </div>
    </div>
  );
}

/** Сворачиваемость групп: множество закрытых ключей (стабильный ключ —
 *  приведённое значение, null — «без значения»). */
export function useCollapsedGroups() {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string | number | null) => {
    const id = key === null ? '\u0000' : `${typeof key}:${key}`;
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const isCollapsed = (key: string | number | null) =>
    collapsed.has(key === null ? '\u0000' : `${typeof key}:${key}`);
  return { isCollapsed, toggle };
}
