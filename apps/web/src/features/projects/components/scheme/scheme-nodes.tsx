import { memo } from 'react';
import { Handle, Position, useConnection, type Node, type NodeProps } from '@xyflow/react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock,
  Hand,
  Layers,
  User,
  Zap,
} from 'lucide-react';

import { stageTone } from '../../../../shared/ui/board/stage-tone.js';
import type { SchemeTaskStageSummary } from '../../api/project-scheme.js';
import {
  SCHEME_CARD_BASE_HEIGHT,
  SCHEME_CARD_STAGE_ROW_H,
  SCHEME_CARD_STAGES_HEADER_H,
  SCHEME_CARD_WIDTH,
} from './scheme-area-geometry.js';

export {
  SchemeFolderAreaNode,
  type SchemeFolderAreaData,
  type SchemeFolderAreaFlowNode,
} from './scheme-area-node.js';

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
  /** Статусы маршрута типа задачи (для раскрытия списка и привязки триггеров к конкретному статусу). */
  stages?: readonly SchemeTaskStageSummary[];
  /** Раскрыт ли список статусов на этой карточке локально на холсте. */
  stagesExpanded?: boolean;
  /** ID статусов, от которых уже проведены связи схемы. */
  usedStageIds?: readonly string[];
  /** Есть ли подключённая входящая / исходящая связь на основных портах карточки. */
  hasIncoming?: boolean;
  hasOutgoing?: boolean;
  /** Активные порты выделенной стрелки (`in`, `out` или `stage:<id>`). */
  selectedPorts?: readonly string[];
  /** Карточка находится внутри неактивной группы: клики и drag проходят к самой группе. */
  lockedInArea?: boolean;
  /** Переключатель раскрытия списка статусов карточки. */
  onToggleStages?: (cardId: string) => void;
}

export type SchemeWorkCardFlowNode = Node<SchemeWorkCardData, 'scheme_card'>;

/**
 * Карточка работы на холсте схемы проекта (#38 п.2–5):
 * - круглые каноничные порты `flow-port` (как в `StatusNode`, снаружи от `overflow-hidden`);
 * - раскрывающийся список статусов маршрута задачи: у каждого статуса справа свой круглый порт
 *   для привязки промежуточных триггеров; при сворачивании активные статусные связи остаются
 *   привязанными к цветным точкам-портам на нижней кромке карточки.
 */
export const SchemeWorkCardNode = memo(function SchemeWorkCardNode({
  data,
  selected,
}: NodeProps<SchemeWorkCardFlowNode>) {
  const s = ui.projectScheme.scheme;
  const muted = !data.enabled || data.completed;
  const locked = Boolean(data.lockedInArea);
  const connecting = useConnection((c) => c.inProgress);
  const showHandles = !data.readOnly && !locked && (selected || connecting);
  const stages = data.stages ?? [];
  const usedStageSet = new Set(data.usedStageIds ?? []);
  const collapsedStagePorts = !data.stagesExpanded
    ? stages.filter((st) => usedStageSet.has(st.id))
    : [];
  const selectedPorts = new Set(data.selectedPorts ?? []);

  return (
    <div
      className={cn('group relative', locked && 'pointer-events-none')}
      data-card-id={data.cardId}
    >
      <div
        style={{ width: SCHEME_CARD_WIDTH }}
        className={cn(
          'flow-node-card flex flex-col overflow-hidden rounded-[10px] border bg-card transition-colors',
          selected ? 'border-ring ring-1 ring-ring/30' : 'border-border',
          data.hasProblem && !selected && 'border-danger/70',
          muted && 'opacity-55 grayscale',
        )}
      >
        <div style={{ minHeight: SCHEME_CARD_BASE_HEIGHT }} className="flex items-stretch">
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

          <div className="flex min-w-0 flex-1 flex-col justify-center gap-1 px-3 py-2">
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

        {stages.length > 0 ? (
          <div className="border-t border-border/60 bg-muted/20">
            <button
              type="button"
              style={{ height: SCHEME_CARD_STAGES_HEADER_H }}
              onClick={(e) => {
                e.stopPropagation();
                data.onToggleStages?.(data.cardId);
              }}
              className="nodrag flex w-full cursor-pointer items-center justify-between gap-2 px-3 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
            >
              <span className="flex items-center gap-1.5">
                {data.stagesExpanded ? (
                  <ChevronDown className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
                ) : (
                  <ChevronRight className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
                )}
                <span>{`${s.cardStagesLabel} (${stages.length})`}</span>
              </span>
              {collapsedStagePorts.length > 0 ? (
                <span className="flex items-center gap-1" aria-hidden>
                  {collapsedStagePorts.map((st) => (
                    <span
                      key={st.id}
                      className={cn('size-2 rounded-full', stageTone[st.color].dot)}
                    />
                  ))}
                </span>
              ) : null}
            </button>

            {data.stagesExpanded ? (
              <div className="flex flex-col pb-1">
                {stages.map((st) => (
                  <div
                    key={st.id}
                    style={{ height: SCHEME_CARD_STAGE_ROW_H }}
                    className="flex items-center gap-2 px-3 pr-4 text-[11px] text-secondary-foreground"
                  >
                    <span
                      aria-hidden
                      className={cn('size-2 shrink-0 rounded-full', stageTone[st.color].dot)}
                    />
                    <span className="min-w-0 flex-1 truncate" title={st.name}>
                      {st.name}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Основные круглые порты карточки — в точном стиле `StatusNode` (`flow-port`). */}
      <Handle
        id="in"
        type="target"
        position={Position.Left}
        isConnectable={!data.readOnly && !locked}
        style={{ top: SCHEME_CARD_BASE_HEIGHT / 2 }}
        className={cn(
          'flow-port',
          data.hasIncoming && 'flow-port-used',
          selectedPorts.has('in') && 'flow-port-selected',
          locked && '!pointer-events-none',
          data.readOnly
            ? cn('pointer-events-none', !data.hasIncoming && 'opacity-0')
            : !data.hasIncoming && !showHandles && 'flow-port-idle',
        )}
      />
      <Handle
        id="out"
        type="source"
        position={Position.Right}
        isConnectable={!data.readOnly && !locked}
        style={{ top: SCHEME_CARD_BASE_HEIGHT / 2 }}
        className={cn(
          'flow-port',
          data.hasOutgoing && 'flow-port-used',
          selectedPorts.has('out') && 'flow-port-selected',
          locked && '!pointer-events-none',
          data.readOnly
            ? cn('pointer-events-none', !data.hasOutgoing && 'opacity-0')
            : !data.hasOutgoing && !showHandles && 'flow-port-idle',
        )}
      />

      {/* Порты конкретных статусов задачи (справа в раскрытом списке / цветные точки снизу при сворачивании). */}
      {data.stagesExpanded
        ? stages.map((st, idx) => {
            const handleId = `stage:${st.id}`;
            const used = usedStageSet.has(st.id);
            const top =
              SCHEME_CARD_BASE_HEIGHT +
              SCHEME_CARD_STAGES_HEADER_H +
              idx * SCHEME_CARD_STAGE_ROW_H +
              SCHEME_CARD_STAGE_ROW_H / 2 +
              1;
            return (
              <Handle
                key={handleId}
                id={handleId}
                type="source"
                position={Position.Right}
                isConnectable={!data.readOnly && !locked}
                title={s.cardStagePortHint.replace('{name}', st.name)}
                style={{ top }}
                className={cn(
                  'flow-port',
                  used && stageTone[st.color].dot,
                  used && 'flow-port-used',
                  selectedPorts.has(handleId) && 'flow-port-selected',
                  locked && '!pointer-events-none',
                  data.readOnly
                    ? cn('pointer-events-none', !used && 'opacity-0')
                    : !used && !showHandles && 'flow-port-idle',
                )}
              />
            );
          })
        : collapsedStagePorts.map((st, idx) => {
            const handleId = `stage:${st.id}`;
            const left = `${((idx + 1) / (collapsedStagePorts.length + 1)) * 100}%`;
            return (
              <Handle
                key={handleId}
                id={handleId}
                type="source"
                position={Position.Bottom}
                isConnectable={!data.readOnly && !locked}
                title={s.cardStagePortHint.replace('{name}', st.name)}
                style={{ left }}
                className={cn(
                  'flow-port flow-port-used',
                  stageTone[st.color].dot,
                  selectedPorts.has(handleId) && 'flow-port-selected',
                  locked && '!pointer-events-none',
                )}
              />
            );
          })}
    </div>
  );
});
