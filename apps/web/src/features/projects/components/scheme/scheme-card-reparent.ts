import type { ProjectSchemeArea, ProjectSchemeDocument } from '@nodus/contracts';

import {
  areaBounds,
  cardHeightOf,
  fitAreaEnvelope,
  fitCardInsideOwnArea,
  SCHEME_AREA_DETACH_MARGIN,
  SCHEME_AREA_HEADER_H,
  SCHEME_AREA_PAD_BOTTOM,
  SCHEME_AREA_PAD_TOP,
  SCHEME_AREA_PAD_X,
  SCHEME_CARD_BASE_HEIGHT,
  SCHEME_CARD_WIDTH,
  type AreaFitOptions,
} from './scheme-area-geometry.js';

/** Запас визуального «упора» карточки в стенку папки во время паузы на выход, px. */
const WALL_TUG_PX = 10;

/** Снимок геометрии живого перетаскивания карточки для контроллера пауз и ощутимых границ (#1377). */
export interface CardDragInspection {
  cardId: string;
  currentAreaId: string | null;
  /** Раскрытая чужая область под центром карточки (кандидат на вход после паузы). */
  overTargetAreaId: string | null;
  /** Вышел ли центр карточки за контур собственной области. */
  outsideOwnArea: boolean;
  /** Визуальная позиция с лёгким упором в стенку (пока не выдержана пауза выхода). */
  wallTugPosition: { x: number; y: number } | null;
  /** Безопасная позиция строго внутри прежнего контура (если отпустили до окончания паузы). */
  innerReturnPosition: { x: number; y: number } | null;
}

/** Ограничивает число интервалом `[min, max]`. */
function clampNum(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Вычисляет геометрическое состояние перетаскиваемой карточки относительно своей
 * и чужих областей папок: нужно для пауз-задержек входа/выхода и ощутимой границы (#1377).
 */
export function inspectCardDragState(params: {
  scheme: ProjectSchemeDocument;
  drag: { id: string; position: { x: number; y: number } } | null;
  firedCardIds?: ReadonlySet<string>;
  expandedCardIds?: ReadonlySet<string>;
  stageCountByTypeId?: ReadonlyMap<string, number>;
}): CardDragInspection | null {
  const { scheme, drag, firedCardIds, expandedCardIds, stageCountByTypeId } = params;
  if (!drag || !drag.id.startsWith('card:')) return null;
  const cardId = drag.id.slice(5);
  if (firedCardIds?.has(cardId)) return null;
  const card = scheme.cards.find((c) => c.id === cardId);
  if (!card) return null;

  const opts: AreaFitOptions = { expandedCardIds, stageCountByTypeId };
  const cardH = cardHeightOf(card, opts);
  const srcArea = card.areaId ? (scheme.areas.find((a) => a.id === card.areaId) ?? null) : null;
  const absX = srcArea ? srcArea.position.x + drag.position.x : drag.position.x;
  const absY = srcArea ? srcArea.position.y + drag.position.y : drag.position.y;
  const absCenter = { x: absX + SCHEME_CARD_WIDTH / 2, y: absY + cardH / 2 };

  const targetArea = findDropTargetArea(scheme, absCenter, {
    ...opts,
    excludeAreaId: srcArea?.id ?? null,
    excludeCardId: card.id,
  });

  if (!srcArea) {
    return {
      cardId,
      currentAreaId: null,
      overTargetAreaId: targetArea?.id ?? null,
      outsideOwnArea: false,
      wallTugPosition: null,
      innerReturnPosition: null,
    };
  }

  const bounds = areaBounds(scheme, srcArea, opts);
  const localCx = drag.position.x + SCHEME_CARD_WIDTH / 2;
  const localCy = drag.position.y + cardH / 2;
  const outsideOwnArea = localCx < 0 || localCx > bounds.w || localCy < 0 || localCy > bounds.h;

  const minX = SCHEME_AREA_PAD_X;
  const maxX = Math.max(minX, bounds.w - SCHEME_CARD_WIDTH - SCHEME_AREA_PAD_X);
  const minY = SCHEME_AREA_HEADER_H + SCHEME_AREA_PAD_TOP;
  const maxY = Math.max(minY, bounds.h - cardH - SCHEME_AREA_PAD_BOTTOM);

  return {
    cardId,
    currentAreaId: srcArea.id,
    overTargetAreaId: targetArea?.id ?? null,
    outsideOwnArea,
    wallTugPosition: outsideOwnArea
      ? {
          x: Math.round(clampNum(drag.position.x, minX - WALL_TUG_PX, maxX + WALL_TUG_PX)),
          y: Math.round(clampNum(drag.position.y, minY - WALL_TUG_PX, maxY + WALL_TUG_PX)),
        }
      : null,
    innerReturnPosition: outsideOwnArea
      ? {
          x: Math.round(clampNum(drag.position.x, minX, maxX)),
          y: Math.round(clampNum(drag.position.y, minY, maxY)),
        }
      : null,
  };
}

/** Находит раскрытую область под абсолютной точкой `absPoint` (для DnD-подсветки и сброса, #1377). */
export function findDropTargetArea(
  scheme: ProjectSchemeDocument,
  absPoint: { x: number; y: number },
  options?: AreaFitOptions & { excludeAreaId?: string | null; excludeCardId?: string },
): ProjectSchemeArea | null {
  for (const area of scheme.areas) {
    if (area.collapsed || area.id === options?.excludeAreaId) continue;
    const b = areaBounds(scheme, area, options, options?.excludeCardId);
    if (
      absPoint.x >= b.x &&
      absPoint.x <= b.x + b.w &&
      absPoint.y >= b.y &&
      absPoint.y <= b.y + b.h
    ) {
      return area;
    }
  }
  return null;
}

/** Определяет id области-цели во время живого перетаскивания карточки на холсте (#1377). */
export function resolveCardDragDropAreaId(params: {
  scheme: ProjectSchemeDocument;
  drag: { id: string; position: { x: number; y: number } } | null;
  firedCardIds?: ReadonlySet<string>;
  expandedCardIds?: ReadonlySet<string>;
  stageCountByTypeId?: ReadonlyMap<string, number>;
}): string | null {
  const { scheme, drag, firedCardIds, expandedCardIds, stageCountByTypeId } = params;
  if (!drag || !drag.id.startsWith('card:')) return null;
  const cardId = drag.id.slice(5);
  if (firedCardIds?.has(cardId)) return null;
  const card = scheme.cards.find((c) => c.id === cardId);
  if (!card) return null;
  const opts: AreaFitOptions = { expandedCardIds, stageCountByTypeId };
  const h = cardHeightOf(card, opts);
  const srcArea = card.areaId ? scheme.areas.find((a) => a.id === card.areaId) : null;
  const absX = srcArea ? srcArea.position.x + drag.position.x : drag.position.x;
  const absY = srcArea ? srcArea.position.y + drag.position.y : drag.position.y;
  const center = { x: absX + SCHEME_CARD_WIDTH / 2, y: absY + h / 2 };
  const target = findDropTargetArea(scheme, center, {
    ...opts,
    excludeAreaId: srcArea?.id ?? null,
    excludeCardId: card.id,
  });
  return target?.id ?? null;
}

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
 * Переносит карточку в целевую область (`targetAreaId`) или на уровень проекта (`null`)
 * с пересчётом координат и обтекающих габаритов прежней и новой областей (#1377).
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
 * Нормализует область после перетаскивания карточки (#1377):
 * - свободная карточка (`areaId === null`), брошенная поверх раскрытой области, входит в неё;
 * - карточка внутри области, вытянутая центром за пределы рамки (+ `SCHEME_AREA_DETACH_MARGIN`),
 *   открепляется на уровень проекта (или переходит в другую раскрытую область);
 * - внутри рамки области работает обтекание (Dynamo auto-fit).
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
  const cardH = cardHeightOf(targetCard, options);

  const intent = options?.reparentIntent;
  if (!targetCard.areaId) {
    if (!options?.lockedReparent) {
      if (intent?.kind === 'enter') {
        return moveCardToArea(scheme, cardId, intent.areaId, { ...options, absPosition: rounded });
      }
      if (!intent) {
        const center = { x: rounded.x + SCHEME_CARD_WIDTH / 2, y: rounded.y + cardH / 2 };
        const dropArea = findDropTargetArea(scheme, center, { ...options, excludeCardId: cardId });
        if (dropArea) {
          return moveCardToArea(scheme, cardId, dropArea.id, { ...options, absPosition: rounded });
        }
      }
    }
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

  if (!options?.lockedReparent) {
    const absPos = {
      x: Math.round(area.position.x + rounded.x),
      y: Math.round(area.position.y + rounded.y),
    };
    if (intent) {
      if (intent.kind === 'enter') {
        return moveCardToArea(scheme, cardId, intent.areaId, { ...options, absPosition: absPos });
      }
      if (intent.kind === 'detach') {
        return moveCardToArea(scheme, cardId, null, { ...options, absPosition: absPos });
      }
      // `stay` — карточка остаётся в своей папке, пересчитываем обтекающий контур внутри неё.
      return fitCardInsideOwnArea(scheme, cardId, area, rounded, options);
    }
    const absCenter = { x: absPos.x + SCHEME_CARD_WIDTH / 2, y: absPos.y + cardH / 2 };
    // 1. Если центр перетащенной карточки попал в другую раскрытую область — переносим в неё.
    const otherArea = findDropTargetArea(scheme, absCenter, {
      ...options,
      excludeAreaId: area.id,
      excludeCardId: cardId,
    });
    if (otherArea) {
      return moveCardToArea(scheme, cardId, otherArea.id, { ...options, absPosition: absPos });
    }
    // 2. Если карточка целиком вынесена за пределы текущей области с зазором > SCHEME_AREA_DETACH_MARGIN —
    // открепляем её на уровень проекта (небольшой сдвиг у края сохраняет Dynamo auto-fit).
    const curBounds = areaBounds(scheme, area, options);
    const detached =
      rounded.x + SCHEME_CARD_WIDTH < -SCHEME_AREA_DETACH_MARGIN ||
      rounded.x > curBounds.w + SCHEME_AREA_DETACH_MARGIN ||
      rounded.y + cardH < -SCHEME_AREA_DETACH_MARGIN ||
      rounded.y > curBounds.h + SCHEME_AREA_DETACH_MARGIN;
    if (detached) {
      return moveCardToArea(scheme, cardId, null, { ...options, absPosition: absPos });
    }
  }

  return fitCardInsideOwnArea(scheme, cardId, area, rounded, options);
}
