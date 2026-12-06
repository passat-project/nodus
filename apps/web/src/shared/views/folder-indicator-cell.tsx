import type {
  CustomFieldDefinition,
  CustomFieldRef,
  CustomFieldValue,
  FolderIndicatorDef,
  FolderIndicatorValue,
  StageColor,
} from '@nodus/contracts';
import { linkKindOf, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { PathValue } from '../custom-fields/path-value.js';
import { CustomFieldValueView } from '../custom-fields/value-view.js';
import { formatDate, formatMinutes } from '../lib/format.js';
import { stageTone } from '../ui/board/stage-tone.js';

const EMPTY_REFS: ReadonlyMap<string, CustomFieldRef> = new Map();

/**
 * Отображение значения показателя папки (#865, ADR-0042) в трёх режимах:
 * - `tree` — компактный строчный чип `h-5 leading-none` рядом с названием
 *   папки в дереве структуры (нулевой сдвиг высоты строки Δh = 0, закон 10);
 * - `table` — ячейка вкладки-списка папок проекта;
 * - `panel` — развёрнутая строка в панели «Свойства папки» с кликабельной
 *   ссылкой на задачу, исполнителем, сроком и счётчиком «+N в работе».
 */
export function FolderIndicatorCell({
  value,
  def,
  fieldDef,
  refs,
  variant = 'table',
  onOpenTask,
}: {
  value: FolderIndicatorValue | null | undefined;
  /** Описание показателя (для форматирования `extract: field`, `deadline`, `assignee`, часов). */
  def?: FolderIndicatorDef;
  /** Определение атрибута, если показатель извлекает поле (`extract.kind === 'field'`). */
  fieldDef?: CustomFieldDefinition;
  /** Карта ссылок для показа значений ссылочных атрибутов. */
  refs?: ReadonlyMap<string, CustomFieldRef>;
  variant?: 'tree' | 'table' | 'panel';
  onOpenTask?: (taskId: string) => void;
}) {
  if (!value) {
    if (variant === 'tree') return null;
    return (
      <span className="text-xs text-muted-foreground">
        {variant === 'panel'
          ? ui.nodeKinds.indicators.emptyValue
          : ui.nodeKinds.indicators.emptyDash}
      </span>
    );
  }

  switch (value.kind) {
    case 'pointer_task': {
      const extract =
        def?.kind === 'pointer' && def.source.kind === 'folder_tasks'
          ? def.source.extract
          : undefined;
      if (extract?.kind === 'field') {
        if (value.v === null || value.v === undefined) {
          return variant === 'tree' ? null : (
            <span className="text-xs text-muted-foreground">
              {ui.nodeKinds.indicators.emptyDash}
            </span>
          );
        }
        if (
          fieldDef?.type === 'link' &&
          typeof value.v === 'string' &&
          linkKindOf(value.v) === 'path'
        ) {
          return (
            <PathValue
              path={value.v}
              stacked={variant === 'panel'}
              hint={variant === 'panel' ? 'text' : 'icon'}
            />
          );
        }
        if (fieldDef) {
          return (
            <div className="min-w-0 text-xs">
              <CustomFieldValueView
                definition={fieldDef}
                value={value.v as CustomFieldValue}
                refs={refs ?? EMPTY_REFS}
                compact={variant !== 'panel'}
              />
            </div>
          );
        }
        const text = formatScalar(value.v) ?? ui.nodeKinds.indicators.emptyDash;
        return (
          <span className="truncate text-xs text-foreground" title={text}>
            {text}
          </span>
        );
      }
      if (extract?.kind === 'deadline') {
        const text = value.deadline
          ? formatDate(value.deadline)
          : ui.nodeKinds.indicators.emptyDash;
        return <span className="font-mono text-xs text-foreground tabular-nums">{text}</span>;
      }
      if (extract?.kind === 'assignee') {
        const text = value.assigneeName ?? ui.nodeKinds.indicators.emptyDash;
        return <span className="truncate text-xs text-foreground">{text}</span>;
      }
      if (extract?.kind === 'task_ref') {
        return onOpenTask ? (
          <button
            type="button"
            onClick={() => onOpenTask(value.taskId)}
            className="truncate text-left text-xs font-medium text-foreground underline-offset-2 hover:text-primary hover:underline"
          >
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              #{value.taskNumber}
            </span>{' '}
            {value.taskTitle}
          </button>
        ) : (
          <span className="truncate text-xs text-foreground">
            #{value.taskNumber} {value.taskTitle}
          </span>
        );
      }
      const dotClass =
        value.stageColor && value.stageColor in stageTone
          ? stageTone[value.stageColor as StageColor].dot
          : 'bg-primary';
      const stageBadge = (
        <span
          className={cn(
            'inline-flex h-5 shrink-0 items-center gap-1.5 rounded-md border border-border/70 bg-accent/50 px-1.5 text-xs font-medium leading-none text-foreground',
          )}
          title={value.stageName}
        >
          <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', dotClass)} />
          <span className="whitespace-nowrap">
            {value.stageName || ui.nodeKinds.indicators.emptyDash}
          </span>
        </span>
      );

      if (variant === 'tree') {
        return (
          <span className="inline-flex h-5 shrink-0 items-center gap-1">
            {stageBadge}
            {value.extraCount > 0 ? (
              <span className="inline-flex h-5 items-center rounded bg-muted px-1 font-mono text-[11px] leading-none text-muted-foreground tabular-nums">
                {ui.nodeKinds.indicators.extraActive.replace('{count}', String(value.extraCount))}
              </span>
            ) : null}
          </span>
        );
      }

      if (variant === 'panel') {
        return (
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {stageBadge}
              {value.extraCount > 0 ? (
                <span className="inline-flex h-5 items-center rounded bg-muted px-1.5 font-mono text-[11px] leading-none text-muted-foreground tabular-nums">
                  {ui.nodeKinds.indicators.extraActive.replace('{count}', String(value.extraCount))}
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              {onOpenTask ? (
                <button
                  type="button"
                  onClick={() => onOpenTask(value.taskId)}
                  className="text-left font-medium text-foreground underline-offset-2 hover:text-primary hover:underline"
                >
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    #{value.taskNumber}
                  </span>{' '}
                  {value.taskTitle}
                </button>
              ) : (
                <span className="font-medium text-foreground">
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    #{value.taskNumber}
                  </span>{' '}
                  {value.taskTitle}
                </span>
              )}
              {value.assigneeName ? (
                <span className="text-muted-foreground">· {value.assigneeName}</span>
              ) : null}
              {value.deadline ? (
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  · {formatDate(value.deadline)}
                </span>
              ) : null}
            </div>
          </div>
        );
      }

      return (
        <span className="flex min-w-0 items-center gap-1.5">
          {stageBadge}
          <span className="truncate text-xs text-muted-foreground" title={value.taskTitle}>
            {value.taskTitle}
          </span>
          {value.extraCount > 0 ? (
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
              +{value.extraCount}
            </span>
          ) : null}
        </span>
      );
    }

    case 'pointer_registry': {
      const extract =
        def?.kind === 'pointer' && def.source.kind === 'registry_rows'
          ? def.source.extract
          : undefined;
      if (extract?.kind === 'field' && fieldDef && value.v !== null && value.v !== undefined) {
        return (
          <div className="min-w-0 text-xs">
            <CustomFieldValueView
              definition={fieldDef}
              value={value.v as CustomFieldValue}
              refs={refs ?? EMPTY_REFS}
              compact={variant !== 'panel'}
            />
          </div>
        );
      }
      const text = formatScalar(value.v) ?? value.rowNumber ?? ui.nodeKinds.indicators.emptyDash;
      if (variant === 'tree') {
        return (
          <span
            className="inline-flex h-5 shrink-0 items-center rounded-md border border-border/70 bg-accent/50 px-1.5 font-mono text-[11px] leading-none text-foreground tabular-nums"
            title={text}
          >
            {text}
          </span>
        );
      }
      return (
        <span className="truncate text-xs text-foreground" title={text}>
          {text}
        </span>
      );
    }

    case 'summary_ratio': {
      const text = ui.nodeKinds.indicators.ratioFormat
        .replace('{matched}', String(value.matched))
        .replace('{total}', String(value.total));
      return <SummaryValueSpan variant={variant} mono text={text} />;
    }

    case 'summary_number': {
      const isMinutes =
        def?.kind === 'summary' &&
        (def.aggregate.fn === 'sum' || def.aggregate.fn === 'min' || def.aggregate.fn === 'max') &&
        (def.aggregate.field === 'spentMinutes' || def.aggregate.field === 'plannedMinutes');
      const text =
        value.v === null
          ? ui.nodeKinds.indicators.emptyDash
          : isMinutes
            ? `${formatMinutes(value.v)} ${ui.structure.hoursShort}`
            : String(value.v);
      return <SummaryValueSpan variant={variant} mono text={text} />;
    }

    case 'summary_bool': {
      const text =
        value.v === null
          ? ui.nodeKinds.indicators.emptyDash
          : value.v
            ? ui.nodeKinds.indicators.yes
            : ui.nodeKinds.indicators.no;
      return <SummaryValueSpan variant={variant} text={text} />;
    }

    case 'summary_value': {
      const text = formatScalar(value.v) ?? ui.nodeKinds.indicators.emptyDash;
      return (
        <span className="truncate text-xs text-foreground" title={text}>
          {text}
        </span>
      );
    }
  }
}

/** Чип/подпись сводного показателя папки (доля, число/часы, флаг). */
function SummaryValueSpan({
  variant,
  mono = false,
  text,
}: {
  variant: 'table' | 'tree' | 'panel';
  mono?: boolean;
  text: string;
}) {
  return (
    <span
      className={cn(
        mono && 'font-mono tabular-nums',
        variant === 'tree'
          ? 'inline-flex h-5 shrink-0 items-center rounded-md border border-border/70 bg-accent/50 px-1.5 text-[11px] leading-none text-foreground'
          : 'text-xs text-foreground',
      )}
    >
      {text}
    </span>
  );
}

function formatScalar(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') return raw.length > 0 ? raw : null;
  if (typeof raw === 'number') return String(raw);
  if (typeof raw === 'boolean')
    return raw ? ui.nodeKinds.indicators.yes : ui.nodeKinds.indicators.no;
  if (typeof raw === 'object' && 'amount' in raw) return String((raw as { amount: number }).amount);
  return String(raw);
}
