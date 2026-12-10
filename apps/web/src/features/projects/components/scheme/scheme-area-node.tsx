import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { NodeKindIcon, ProjectColor } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { ChevronDown, ChevronRight, CircleAlert, Filter } from 'lucide-react';

import { identityTone } from '../../../../shared/ui/identity-tone.js';
import { NodeKindGlyph } from '../../../../shared/ui/node-kind-icon.js';
import {
  SCHEME_AREA_COLLAPSED_HEIGHT,
  SCHEME_AREA_COLLAPSED_WIDTH,
  SCHEME_AREA_HEADER_H,
} from './scheme-area-geometry.js';

/** Данные узла-области папки на холсте схемы проекта (#38 п.1). */
export interface SchemeFolderAreaData extends Record<string, unknown> {
  areaId: string;
  name: string;
  kindName: string;
  icon: NodeKindIcon;
  color: ProjectColor;
  collapsed: boolean;
  /** Включён ли режим редактирования карточек внутри этой области (двойной клик). */
  editing?: boolean;
  /** Подсветка области как цели сброса при перетаскивании карточки (#1377). */
  dropTarget?: boolean;
  /** Состояние ощутимой границы при выносе карточки из папки: удержание (`holding`) или готовность (`ready`). */
  detachState?: 'holding' | 'ready';
  cardCount: number;
  hasCondition: boolean;
  hasProblem: boolean;
  /** Есть ли подключённые внешние входящие / исходящие стрелки к области (в свёрнутом виде). */
  hasIncoming?: boolean;
  hasOutgoing?: boolean;
  /** Активные порты выделенной внешней стрелки (`in`/`out`). */
  selectedPorts?: readonly string[];
  readOnly?: boolean;
  width: number;
  height: number;
  onToggleCollapse?: (areaId: string) => void;
}

export type SchemeFolderAreaFlowNode = Node<SchemeFolderAreaData, 'scheme_area'>;

/**
 * Область папок на холсте схемы проекта (#38 п.1):
 * - в развёрнутом виде — обтекающий контур группы (модель Dynamo/Revit): двигается целиком
 *   вместе с вложенными карточками; двойной клик включает редактирование карточек внутри;
 * - в свёрнутом виде — полноценная аккуратная карточка в стиле `StatusNode` с цветной
 *   полосой слева, счётчиком работ и круглыми портами `flow-port` на боковых гранях.
 */
export const SchemeFolderAreaNode = memo(function SchemeFolderAreaNode({
  data,
  selected,
}: NodeProps<SchemeFolderAreaFlowNode>) {
  const tone = identityTone[data.color] ?? identityTone.blue;
  const s = ui.projectScheme.scheme;
  const selectedPorts = new Set(data.selectedPorts ?? []);

  if (data.collapsed) {
    return (
      <div className="group relative" data-area-id={data.areaId}>
        <div
          style={{ width: SCHEME_AREA_COLLAPSED_WIDTH, height: SCHEME_AREA_COLLAPSED_HEIGHT }}
          className={cn(
            'flow-node-card flex items-stretch overflow-hidden rounded-[10px] border bg-card transition-colors',
            selected ? 'border-ring ring-1 ring-ring/30' : 'border-border',
            data.hasProblem && !selected && 'border-danger/70',
          )}
        >
          <span aria-hidden className={cn('w-1 shrink-0', tone.dot)} />
          <div className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2">
            <span
              className={cn(
                'flex size-7 shrink-0 items-center justify-center rounded-md',
                tone.tile,
              )}
            >
              <NodeKindGlyph icon={data.icon} className="size-4" />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span
                className="truncate text-[13px] leading-tight font-semibold text-foreground"
                title={data.name}
              >
                {data.name}
              </span>
              <span className="truncate text-[11px] leading-tight text-muted-foreground">
                {`${data.kindName} · ${s.areaWorksCount.replace('{count}', String(data.cardCount))}`}
              </span>
            </div>
            {data.hasProblem ? (
              <CircleAlert className="size-4 shrink-0 text-danger" strokeWidth={2} aria-hidden />
            ) : null}
            {data.onToggleCollapse ? (
              <button
                type="button"
                aria-label={s.expandArea}
                title={s.expandArea}
                onClick={(e) => {
                  e.stopPropagation();
                  data.onToggleCollapse?.(data.areaId);
                }}
                className="nodrag inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <ChevronRight className="size-4" strokeWidth={1.75} />
              </button>
            ) : null}
          </div>
        </div>
        <Handle
          id="in"
          type="target"
          position={Position.Left}
          isConnectable={false}
          className={cn(
            'flow-port',
            data.hasIncoming && 'flow-port-used',
            selectedPorts.has('in') && 'flow-port-selected',
            !data.hasIncoming && 'opacity-0 pointer-events-none',
          )}
        />
        <Handle
          id="out"
          type="source"
          position={Position.Right}
          isConnectable={false}
          className={cn(
            'flow-port',
            data.hasOutgoing && 'flow-port-used',
            selectedPorts.has('out') && 'flow-port-selected',
            !data.hasOutgoing && 'opacity-0 pointer-events-none',
          )}
        />
      </div>
    );
  }

  return (
    <div
      data-area-id={data.areaId}
      style={{ width: data.width, height: data.height }}
      className={cn(
        'relative flex flex-col overflow-hidden rounded-xl border bg-muted/20 transition-colors',
        !data.readOnly && !data.editing && 'cursor-grab active:cursor-grabbing',
        data.dropTarget
          ? 'border-primary bg-primary/[0.08] ring-2 ring-primary/40'
          : data.detachState === 'holding'
            ? 'border-warning bg-warning/[0.06] ring-2 ring-warning/40'
            : data.detachState === 'ready'
              ? 'border-dashed border-primary/60 bg-muted/30'
              : data.editing
                ? 'border-primary bg-primary/[0.03] ring-1 ring-primary/30'
                : selected
                  ? 'border-ring ring-1 ring-ring/30'
                  : 'border-dashed border-border',
        data.hasProblem &&
          !data.editing &&
          !data.dropTarget &&
          !data.detachState &&
          !selected &&
          'border-danger/70',
      )}
    >
      <Handle
        id="in"
        type="target"
        position={Position.Left}
        isConnectable={false}
        className="!size-2 !border-0 !bg-transparent !opacity-0 pointer-events-none"
      />
      <Handle
        id="out"
        type="source"
        position={Position.Right}
        isConnectable={false}
        className="!size-2 !border-0 !bg-transparent !opacity-0 pointer-events-none"
      />
      <div
        style={{ height: SCHEME_AREA_HEADER_H }}
        className={cn(
          'flex shrink-0 items-center gap-2 border-b border-border/60 px-3',
          data.editing ? 'bg-primary/[0.06]' : 'bg-card/85',
        )}
      >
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
            {data.dropTarget
              ? s.dropEnterReadyBadge
              : data.detachState === 'holding'
                ? s.detachHoldingBadge
                : data.detachState === 'ready'
                  ? s.detachReadyBadge
                  : data.editing
                    ? s.editingAreaBadge
                    : data.kindName}
          </span>
        </div>
        {data.hasCondition ? (
          <span
            title={s.conditionLabel}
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
            aria-label={s.collapseArea}
            title={s.collapseArea}
            onClick={(e) => {
              e.stopPropagation();
              data.onToggleCollapse?.(data.areaId);
            }}
            className="nodrag inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ChevronDown className="size-4" strokeWidth={1.75} />
          </button>
        ) : null}
      </div>
    </div>
  );
});
