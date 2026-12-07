import { Lock } from 'lucide-react';
import { useMemo } from 'react';
import type { WorkflowTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import type { RouteGraphGeometry } from '../lib/project-route-geometry.js';
import { RoutePulseLayer } from './project-route-pulse.js';

/**
 * Некликабельная локальная схема текущего этапа и доступных переходов (#856):
 * - чистая спокойная поверхность без точечного фона канваса и лишних строк-подсказок;
 * - всегда отцентрирована вокруг текущего этапа (возвраты слева · текущий по центру ·
 *   следующие веером справа), ширина узлов подстраивается под полные названия;
 * - при наведении/нажатии на родную кнопку снизу по соответствующей ортогональной
 *   связи плавно бежит фирменный импульс Nodus и подсвечивает целевой этап.
 */
export function ProjectRouteGraph({
  geo,
  activeTransition,
  firing,
}: {
  geo: RouteGraphGeometry;
  activeTransition: WorkflowTransition | null;
  firing: boolean;
}) {
  const s = ui.projects.route;

  const activeEdge = useMemo(() => {
    if (!activeTransition) return null;
    return geo.edges.find((e) => e.toId === activeTransition.toStageId) ?? null;
  }, [geo.edges, activeTransition]);

  const activeBlocked = Boolean(activeTransition && activeTransition.blockedBy.length > 0);

  return (
    <div
      role="region"
      aria-label={s.mapHeading}
      className="flex min-h-48 items-center justify-center overflow-x-auto bg-muted/20 px-4 py-4 select-none"
    >
      <div
        className="pointer-events-none relative shrink-0"
        style={{ width: geo.width, height: geo.height }}
      >
        {/* Ортогональные связи от текущего узла к целевым + слой бегущего импульса. */}
        <svg
          aria-hidden="true"
          width={geo.width}
          height={geo.height}
          className="absolute inset-0 overflow-visible"
        >
          {geo.edges.map((edge) => {
            if (activeEdge?.key === edge.key) return null;
            return (
              <g key={edge.key}>
                <path
                  d={edge.d}
                  fill="none"
                  stroke="var(--edge-solid)"
                  strokeWidth={1.25}
                  strokeDasharray={edge.allBlocked ? '4 3' : undefined}
                  opacity={activeEdge ? 0.35 : 0.8}
                  className="transition-opacity duration-200"
                />
                <circle
                  cx={edge.start.x}
                  cy={edge.start.y}
                  r={2.5}
                  fill="var(--port)"
                  opacity={activeEdge ? 0.35 : 0.85}
                />
                <circle
                  cx={edge.end.x}
                  cy={edge.end.y}
                  r={2.5}
                  fill="var(--card)"
                  stroke="var(--edge-solid)"
                  strokeWidth={1.25}
                  opacity={activeEdge ? 0.35 : 0.85}
                />
              </g>
            );
          })}

          {activeEdge ? (
            <RoutePulseLayer
              key={`${activeEdge.key}:${firing ? 'fire' : 'hover'}`}
              edge={activeEdge}
              blocked={activeBlocked}
              firing={firing}
            />
          ) : null}
        </svg>

        {/* Некликабельные узлы: полные названия без обрезания многоточием. */}
        {geo.nodes.map((node) => {
          const tone = stageTone[node.color];
          const isCurrent = node.role === 'current';
          const isTarget = activeTransition?.toStageId === node.id && !isCurrent;
          const dimmed = Boolean(activeTransition) && !isCurrent && !isTarget;

          return (
            <div
              key={node.id}
              data-route-stage={node.id}
              data-route-role={node.role}
              data-current={isCurrent || undefined}
              data-target={isTarget || undefined}
              style={{ left: node.x, top: node.y, width: node.w, height: node.h }}
              className={cn(
                'absolute flex items-center gap-2 rounded-lg border bg-card px-3 transition-all duration-200',
                isCurrent &&
                  'border-foreground shadow-[0_0_0_1.5px_var(--foreground),0_0_14px_-2px_var(--glow)]',
                !isCurrent &&
                  isTarget &&
                  (activeBlocked
                    ? 'border-warning bg-warning-soft/30 shadow-[0_0_10px_-2px_var(--warning)]'
                    : firing
                      ? 'scale-[1.03] border-primary bg-primary/10 shadow-[0_0_0_1.5px_var(--primary),0_0_16px_-2px_var(--glow)]'
                      : 'border-foreground shadow-[0_0_10px_var(--glow)]'),
                !isCurrent && !isTarget && 'border-border',
                dimmed && 'opacity-45',
              )}
            >
              <span aria-hidden className={cn('size-2 shrink-0 rounded-full', tone.dot)} />
              <span className="min-w-0 flex-1 text-xs leading-snug font-medium break-words text-foreground">
                {node.name}
              </span>
              {!isCurrent && node.allBlocked ? (
                <Lock className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
