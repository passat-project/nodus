import type { ProjectSchemeCard, ProjectSchemeDocument } from '@nodus/contracts';

import { expandTransparentIncomingAutoEdges } from './project-scheme-trigger.helpers.js';
import {
  groupNodesByTreeNodeId,
  isSchemeCardActive,
  resolveTransparentTargets,
} from './scheme-graph.helpers.js';

/**
 * Собирает эффективные стартовые карточки проекта (#38 п.6, п.11):
 * активные карточки без входящих связей плюс цели прозрачного проброса от выключенных стартовых.
 */
export function collectEffectiveStartCards(
  scheme: ProjectSchemeDocument,
  projectValues: Readonly<Record<string, unknown>>,
  nodesByTreeNodeId: ReturnType<typeof groupNodesByTreeNodeId>,
  fieldIdByNumber: ReadonlyMap<number, string>,
): ProjectSchemeCard[] {
  const result = new Map<string, ProjectSchemeCard>();
  const cardById = new Map(scheme.cards.map((c) => [c.id, c] as const));
  for (const card of scheme.cards) {
    if (card.createdBy !== 'scheme') continue;
    const hasIncoming = scheme.edges.some(
      (e) => e.enabled !== false && e.target.kind === 'card' && e.target.cardId === card.id,
    );
    if (hasIncoming) continue;
    if (isSchemeCardActive(scheme, card, projectValues, nodesByTreeNodeId, fieldIdByNumber)) {
      result.set(card.id, card);
      continue;
    }
    for (const edge of scheme.edges) {
      if (
        edge.enabled === false ||
        edge.mode !== 'auto' ||
        edge.source.kind !== 'card' ||
        edge.source.cardId !== card.id
      ) {
        continue;
      }
      const { targetCardIds } = resolveTransparentTargets({
        scheme,
        edge,
        projectValues,
        nodesByTreeNodeId,
        fieldIdByNumber,
      });
      for (const targetId of targetCardIds) {
        const target = cardById.get(targetId);
        if (!target || target.createdBy !== 'scheme') continue;
        // Для `joinMode === 'all'` прозрачный проброс делает карточку стартовой, только если
        // у неё не осталось других активных входящих авто-связей (иначе она обязана их дождаться).
        if (target.joinMode === 'all') {
          const directIncoming = scheme.edges.filter(
            (e) =>
              e.enabled !== false &&
              e.mode === 'auto' &&
              e.target.kind === 'card' &&
              e.target.cardId === target.id,
          );
          const remaining = expandTransparentIncomingAutoEdges({
            scheme,
            directEdges: directIncoming,
            projectValues,
            nodesByTreeNodeId,
            fieldIdByNumber,
          });
          if (remaining.length > 0) continue;
        }
        result.set(target.id, target);
      }
    }
  }
  return [...result.values()];
}

/**
 * Собирает пары `(edgeId, card)` активных карточек папок, которые запускаются
 * авто-связью от указанного статуса проекта (`source.kind === 'project_stage'`),
 * с прозрачным пробросом через выключенные карточки.
 */
export function collectStageTriggeredFolderCards(
  scheme: ProjectSchemeDocument,
  stageId: string | null | undefined,
  projectValues: Readonly<Record<string, unknown>>,
  nodesByTreeNodeId: ReturnType<typeof groupNodesByTreeNodeId>,
  fieldIdByNumber: ReadonlyMap<number, string>,
): { edgeId: string; card: ProjectSchemeCard }[] {
  if (!stageId) return [];
  const cardById = new Map(scheme.cards.map((c) => [c.id, c] as const));
  const seen = new Set<string>();
  const result: { edgeId: string; card: ProjectSchemeCard }[] = [];
  for (const edge of scheme.edges) {
    if (
      edge.enabled === false ||
      edge.mode !== 'auto' ||
      edge.source.kind !== 'project_stage' ||
      edge.source.stageId !== stageId
    ) {
      continue;
    }
    const { targetCardIds } = resolveTransparentTargets({
      scheme,
      edge,
      projectValues,
      nodesByTreeNodeId,
      fieldIdByNumber,
    });
    for (const targetId of targetCardIds) {
      const card = cardById.get(targetId);
      if (!card || card.createdBy !== 'scheme' || card.areaId === null) continue;
      if (!isSchemeCardActive(scheme, card, projectValues, nodesByTreeNodeId, fieldIdByNumber)) {
        continue;
      }
      // Карточка с `joinMode === 'all'` и дополнительными активными входящими связями
      // (с учётом прозрачного проброса через выключенные карточки) ждёт их в `TriggerService`.
      if (card.joinMode === 'all') {
        const directIncoming = scheme.edges.filter(
          (e) =>
            e.enabled !== false &&
            e.mode === 'auto' &&
            e.target.kind === 'card' &&
            e.target.cardId === card.id,
        );
        const expanded = expandTransparentIncomingAutoEdges({
          scheme,
          directEdges: directIncoming,
          projectValues,
          nodesByTreeNodeId,
          fieldIdByNumber,
        });
        if (expanded.length > 1) continue;
      }
      const key = `${edge.id}:${card.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ edgeId: edge.id, card });
    }
  }
  return result;
}
