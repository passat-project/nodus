import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { NodeKindIcon, ProjectColor } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock,
  Filter,
  Hand,
  Layers,
  User,
  Zap,
} from 'lucide-react';

import { identityTone } from '../../../../shared/ui/identity-tone.js';
import { NodeKindGlyph } from '../../../../shared/ui/node-kind-icon.js';

/** Данные узла-области папки на холсте схемы проекта (#38 п.1). */
export interface SchemeFolderAreaData extends Record<string, unknown> {
  areaId: string;
  name: string;
  kindName: string;
  icon: NodeKindIcon;
  color: ProjectColor;
  collapsed: boolean;
  cardCount: number;
  hasCondition: boolean;
  hasProblem: boolean;
  width: number;
  height: number;
  onToggleCollapse?: (areaId: string) => void;
}

export type SchemeFolderAreaFlowNode = Node<SchemeFolderAreaData, 'scheme_area'>;

/**
 * Цветная полупрозрачная область папки на холсте схемы проекта (#38 п.1):
 * со значком типа папки, счётчиком карточек, индикатором условия включения
 * и кнопкой сворачивания; двигается целиком вместе с вложенными карточками.
 */
export const SchemeFolderAreaNode = memo(function SchemeFolderAreaNode({
  data,
  selected,
}: NodeProps<SchemeFolderAreaFlowNode>) {
  const tone = identityTone[data.color] ?? identityTone.blue;
  const s = ui.projectScheme.scheme;
  return (
    <div
      style={{ width: data.width, height: data.collapsed ? 48 : data.height }}
      className={cn(
        'relative flex flex-col rounded-xl border-2 border-dashed bg-muted/20 transition-colors',
        selected ? 'border-primary ring-1 ring-primary/30' : 'border-border',
        data.hasProblem && 'border-danger/70',
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        isConnectable={false}
        className="!size-2 !border-0 !bg-transparent !opacity-0"
      />
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={false}
        className="!size-2 !border-0 !bg-transparent !opacity-0"
      />
      <div className="flex h-12 shrink-0 items-center gap-2 rounded-t-[10px] border-b border-border/60 bg-card/85 px-3">
        <span
          className={cn('flex size-6 shrink-0 items-center justify-center rounded-md', tone.tile)}
        >
          <NodeKindGlyph icon={data.icon} className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span
            className="truncate text-[13px] leading-tight font-semibold text-foreground"
            title={data.name}
          >
            {data.name}
          </span>
          <span className="truncate text-[11px] leading-tight text-muted-foreground">
            {data.kindName}
          </span>
        </div>
        {data.hasCondition ? (
          <span
            title={s.areaLabel}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded bg-primary/10 text-primary"
          >
            <Filter className="size-3" strokeWidth={2} aria-hidden />
          </span>
        ) : null}
        {data.hasProblem ? (
          <CircleAlert className="size-4 shrink-0 text-danger" strokeWidth={2} aria-hidden />
        ) : null}
        {data.onToggleCollapse ? (
          <button
            type="button"
            aria-label={data.collapsed ? s.expandArea : s.collapseArea}
            title={data.collapsed ? s.expandArea : s.collapseArea}
            onClick={(e) => {
              e.stopPropagation();
              data.onToggleCollapse?.(data.areaId);
            }}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {data.collapsed ? (
              <ChevronRight className="size-4" strokeWidth={1.75} />
            ) : (
              <ChevronDown className="size-4" strokeWidth={1.75} />
            )}
          </button>
        ) : null}
      </div>
    </div>
  );
});

/** Данные узла карточки работы на холсте схемы проекта (#38 п.2–5). */
export interface SchemeWorkCardData extends Record<string, unknown> {
  cardId: string;
  name: string;
  taskTypeName: string;
  assigneeLabel: string;
  deadlineLabel: string | null;
  createdBy: 'scheme' | 'human';
  isPerPick: boolean;
  isStartCard: boolean;
  enabled: boolean;
  completed: boolean;
  fired: boolean;
  hasCondition: boolean;
  hasProblem: boolean;
  readOnly: boolean;
  canManageWorkflow?: boolean;
}

export type SchemeWorkCardFlowNode = Node<SchemeWorkCardData, 'scheme_card'>;

/**
 * Карточка работы на холсте схемы проекта (#38 п.2–5):
 * показывает название, тип задачи, исполнителя/роль, срок, режим создания
 * (`схема`/`человек`), приглушается при `completed` или `enabled === false`.
 * Двойной клик открывает карточку маршрута типа задачи в стеке (#857).
 */
export const SchemeWorkCardNode = memo(function SchemeWorkCardNode({
  data,
  selected,
}: NodeProps<SchemeWorkCardFlowNode>) {
  const s = ui.projectScheme.scheme;
  const muted = !data.enabled || data.completed;

  return (
    <div
      title={data.canManageWorkflow ? s.openTaskTypeHint : undefined}
      className={cn(
        'flow-node-card relative flex w-[236px] items-stretch overflow-hidden rounded-[10px] border bg-card transition-colors',
        selected ? 'border-ring ring-1 ring-ring/30' : 'border-border',
        data.hasProblem && !selected && 'border-danger/70',
        muted && 'opacity-55 grayscale',
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!size-3 !border-2 !border-card !bg-primary"
      />
      <Handle
        type="source"
        position={Position.Right}
        className="!size-3 !border-2 !border-card !bg-primary"
      />

      <span
        aria-hidden
        className={cn(
          'w-1 shrink-0',
          data.completed
            ? 'bg-muted-foreground/40'
            : data.createdBy === 'human'
              ? 'bg-warning'
              : data.isStartCard
                ? 'bg-success'
                : 'bg-primary',
        )}
      />

      <div className="flex min-w-0 flex-1 flex-col gap-1 px-3 py-2">
        <div className="flex items-start justify-between gap-1.5">
          <span
            className="truncate text-[13px] leading-snug font-semibold text-foreground"
            title={data.name}
          >
            {data.name}
          </span>
          <span className="flex shrink-0 items-center gap-1 pt-0.5">
            {data.createdBy === 'human' ? (
              <span title={s.createdByHuman} className="text-warning">
                <Hand className="size-3" strokeWidth={2} aria-hidden />
              </span>
            ) : data.isStartCard ? (
              <span title={s.createdByScheme} className="text-success">
                <Zap className="size-3" strokeWidth={2} aria-hidden />
              </span>
            ) : null}
            {data.isPerPick ? (
              <span title={s.quantityPerPick} className="text-muted-foreground">
                <Layers className="size-3" strokeWidth={1.75} aria-hidden />
              </span>
            ) : null}
            {data.hasProblem ? (
              <CircleAlert className="size-3 text-danger" strokeWidth={2} aria-hidden />
            ) : null}
          </span>
        </div>

        <span
          className="truncate text-[11px] leading-tight text-muted-foreground"
          title={data.taskTypeName}
        >
          {data.taskTypeName}
        </span>

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pt-0.5 text-[11px] text-secondary-foreground">
          <span className="inline-flex min-w-0 items-center gap-1">
            <User
              className="size-3 shrink-0 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden
            />
            <span className="truncate" title={data.assigneeLabel}>
              {data.assigneeLabel}
            </span>
          </span>
          {data.deadlineLabel ? (
            <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-muted-foreground tabular-nums">
              <Clock className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
              <span>{data.deadlineLabel}</span>
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
});
