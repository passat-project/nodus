import type { ProjectSchemeDocument } from '@nodus/contracts';

/**
 * Перемаппивает идентификаторы стадий, переходов и действий маршрута проекта
 * внутри документа схемы (`edges` и `milestones`) при копировании схемы
 * из типа проекта в новый тип или экземпляр проекта (#38 п.14).
 */
export function remapProjectSchemeIds(
  scheme: ProjectSchemeDocument,
  stageIdMap: ReadonlyMap<string, string>,
  transitionIdMap: ReadonlyMap<string, string>,
  actionIdMap: ReadonlyMap<string, string> = new Map(),
): ProjectSchemeDocument {
  return {
    areas: structuredClone(scheme.areas),
    cards: structuredClone(scheme.cards),
    edges: scheme.edges.map((edge) => {
      let source = edge.source;
      if (source.kind === 'project_stage') {
        source = { ...source, stageId: stageIdMap.get(source.stageId) ?? source.stageId };
      } else if (source.kind === 'project_transition') {
        source = {
          ...source,
          transitionId: transitionIdMap.get(source.transitionId) ?? source.transitionId,
        };
      } else if (source.kind === 'project_action') {
        source = { ...source, actionId: actionIdMap.get(source.actionId) ?? source.actionId };
      }
      const target =
        edge.target.kind === 'project_transition'
          ? {
              ...edge.target,
              transitionId:
                transitionIdMap.get(edge.target.transitionId) ?? edge.target.transitionId,
            }
          : edge.target;
      return { ...edge, source, target };
    }),
    milestones: scheme.milestones.map((m) => ({
      ...m,
      transitionId: transitionIdMap.get(m.transitionId) ?? m.transitionId,
    })),
  };
}
