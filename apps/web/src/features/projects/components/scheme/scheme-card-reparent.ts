import type { ProjectSchemeDocument } from '@nodus/contracts';

import {
  areaBounds,
  fitAreaEnvelope,
  fitCardInsideOwnArea,
  SCHEME_AREA_HEADER_H,
  SCHEME_AREA_PAD_TOP,
  SCHEME_AREA_PAD_X,
  SCHEME_CARD_BASE_HEIGHT,
  SCHEME_CARD_WIDTH,
  type AreaFitOptions,
} from './scheme-area-geometry.js';

/** Подбирает свободную абсолютную позицию вне папок для новой карточки уровня проекта (#1377). */
export function findFreeRootCardPosition(scheme: ProjectSchemeDocument): { x: number; y: number } {
  const freeCount = scheme.cards.filter((c) => c.areaId === null).length;
  const pos = { x: 40 + (freeCount % 3) * 270, y: 180 + Math.floor(freeCount / 3) * 130 };
  const obstacles = [
    ...scheme.areas.map((a) => areaBounds(scheme, a)),
    ...scheme.cards
      .filter((c) => c.areaId === null)
      .map((c) => ({
        x: c.position.x,
        y: c.position.y,
        w: SCHEME_CARD_WIDTH,
        h: SCHEME_CARD_BASE_HEIGHT,
      })),
  ];
  for (let step = 0; step < 24; step += 1) {
    const hit = obstacles.find(
      (o) =>
        pos.x < o.x + o.w + 16 &&
        pos.x + SCHEME_CARD_WIDTH + 16 > o.x &&
        pos.y < o.y + o.h + 16 &&
        pos.y + SCHEME_CARD_BASE_HEIGHT + 16 > o.y,
    );
    if (!hit) break;
    pos.y = Math.round(hit.y + hit.h + 32);
  }
  return pos;
}

/**
 * Явно переносит карточку в целевую область (`targetAreaId`) или на уровень проекта (`null`)
 * через ПКМ-меню или инспектор с пересчётом координат и плотным сжатием прежней области (#1377).
 */
export function moveCardToArea(
  scheme: ProjectSchemeDocument,
  cardId: string,
  targetAreaId: string | null,
  options?: AreaFitOptions & { absPosition?: { x: number; y: number } },
): ProjectSchemeDocument {
  const card = scheme.cards.find((c) => c.id === cardId);
  if (!card || card.areaId === targetAreaId) return scheme;
  const oldArea = card.areaId ? (scheme.areas.find((a) => a.id === card.areaId) ?? null) : null;
  const targetArea = targetAreaId
    ? (scheme.areas.find((a) => a.id === targetAreaId) ?? null)
    : null;
  if (targetAreaId !== null && !targetArea) return scheme;

  let nextPos: { x: number; y: number };
  if (!targetArea) {
    if (options?.absPosition) {
      nextPos = { x: Math.round(options.absPosition.x), y: Math.round(options.absPosition.y) };
    } else if (oldArea) {
      const oldBounds = areaBounds(scheme, oldArea, options);
      nextPos = { x: Math.round(oldBounds.x + oldBounds.w + 32), y: Math.round(oldBounds.y) };
    } else {
      nextPos = findFreeRootCardPosition(scheme);
    }
  } else if (options?.absPosition) {
    nextPos = {
      x: Math.round(options.absPosition.x - targetArea.position.x),
      y: Math.round(options.absPosition.y - targetArea.position.y),
    };
  } else {
    const existingCount = scheme.cards.filter((c) => c.areaId === targetArea.id).length;
    nextPos = {
      x: SCHEME_AREA_PAD_X,
      y:
        SCHEME_AREA_HEADER_H + SCHEME_AREA_PAD_TOP + existingCount * (SCHEME_CARD_BASE_HEIGHT + 24),
    };
  }

  let next: ProjectSchemeDocument = {
    ...scheme,
    cards: scheme.cards.map((c) =>
      c.id === cardId ? { ...c, areaId: targetAreaId, position: nextPos } : c,
    ),
  };
  if (oldArea) next = fitAreaEnvelope(next, oldArea.id, options);
  if (targetArea) {
    const freshTarget = next.areas.find((a) => a.id === targetArea.id)!;
    next = fitCardInsideOwnArea(next, cardId, freshTarget, nextPos, options);
  }
  return next;
}

/**
 * Применяет новую позицию карточки после перетаскивания (модель Dynamo/Revit, #1377):
 * - свободная карточка (`areaId === null`) свободно перемещается по холсту и не прилипает к папкам;
 * - карточка внутри папки свободно перемещается куда угодно, а папка обтекающе растягивается под неё;
 * - смена принадлежности к папке выполняется только явно (ПКМ-подменю или инспектор карточки).
 */
export function applyCardPositionWithAreaFit(
  scheme: ProjectSchemeDocument,
  cardId: string,
  pos: { x: number; y: number },
  options?: AreaFitOptions,
): ProjectSchemeDocument {
  const targetCard = scheme.cards.find((c) => c.id === cardId);
  if (!targetCard) return scheme;
  const rounded = { x: Math.round(pos.x), y: Math.round(pos.y) };

  if (!targetCard.areaId) {
    return {
      ...scheme,
      cards: scheme.cards.map((c) => (c.id === cardId ? { ...c, position: rounded } : c)),
    };
  }

  const area = scheme.areas.find((a) => a.id === targetCard.areaId);
  if (!area) {
    return {
      ...scheme,
      cards: scheme.cards.map((c) => (c.id === cardId ? { ...c, position: rounded } : c)),
    };
  }

  return fitCardInsideOwnArea(scheme, cardId, area, rounded, options);
}
