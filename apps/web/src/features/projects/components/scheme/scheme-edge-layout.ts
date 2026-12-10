import type {
  FlowEdgeCurve,
  FlowPoint,
  ProjectSchemeDocument,
  PublishWorkflowResult,
} from '@nodus/contracts';

/** Обновляет геометрию оформления связи схемы (`labelT`, `shift`, `offset`, `waypoints`, `curve`). */
export function patchSchemeEdgeLayout(
  scheme: ProjectSchemeDocument,
  edgeId: string,
  patch: {
    labelT?: number;
    shift?: number | null;
    offset?: number | null;
    waypoints?: readonly FlowPoint[] | null;
    curve?: FlowEdgeCurve | null;
  },
): ProjectSchemeDocument {
  return {
    ...scheme,
    edges: scheme.edges.map((e) => {
      if (e.id !== edgeId) return e;
      const next = { ...e };
      if (patch.labelT !== undefined) {
        next.labelT = Math.max(0, Math.min(1, Math.round(patch.labelT * 1000) / 1000));
      }
      if (patch.shift !== undefined) {
        if (patch.shift === null) delete next.shift;
        else next.shift = Math.max(-2000, Math.min(2000, Math.round(patch.shift)));
      }
      if (patch.offset !== undefined) {
        if (patch.offset === null) delete next.offset;
        else next.offset = Math.max(0, Math.min(400, Math.round(patch.offset)));
      }
      if (patch.waypoints === null) {
        delete next.waypoints;
        delete next.shift;
        delete next.offset;
      } else if (patch.waypoints !== undefined) {
        const clean = patch.waypoints
          .slice(0, 20)
          .map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
        if (clean.length > 0) next.waypoints = clean;
        else delete next.waypoints;
      }
      if (patch.curve !== undefined) {
        if (patch.curve === null || patch.curve === 'orthogonal') delete next.curve;
        else next.curve = patch.curve;
      }
      return next;
    }),
  };
}

/**
 * Переписывает временные `new:*` ссылки маршрута (`stageId`, `transitionId`, `actionId`)
 * в связях и вехах схемы на реальные UUID, созданные при публикации маршрута (ADR-0065 п. 4).
 */
export function remapSchemeTempWorkflowIds(
  scheme: ProjectSchemeDocument,
  createdIds: PublishWorkflowResult['createdIds'],
): ProjectSchemeDocument {
  if (!createdIds) return scheme;
  const st = (id: string) => createdIds.stages[id] ?? id;
  const tr = (id: string) => createdIds.transitions[id] ?? id;
  const act = (id: string) => createdIds.actions[id] ?? id;
  return {
    ...scheme,
    edges: scheme.edges.map((edge) => {
      const source =
        edge.source.kind === 'project_stage'
          ? { ...edge.source, stageId: st(edge.source.stageId) }
          : edge.source.kind === 'project_transition'
            ? { ...edge.source, transitionId: tr(edge.source.transitionId) }
            : edge.source.kind === 'project_action'
              ? { ...edge.source, actionId: act(edge.source.actionId) }
              : edge.source;
      const target =
        edge.target.kind === 'project_transition'
          ? { ...edge.target, transitionId: tr(edge.target.transitionId) }
          : edge.target;
      return { ...edge, source, target };
    }),
    milestones: scheme.milestones.map((m) => ({ ...m, transitionId: tr(m.transitionId) })),
  };
}
