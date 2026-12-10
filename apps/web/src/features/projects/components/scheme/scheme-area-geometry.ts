import type { ProjectSchemeArea, ProjectSchemeCard, ProjectSchemeDocument } from '@nodus/contracts';

/** Геометрия карточек и обтекающих групп схемы проекта (модель Dynamo/Revit). */
export const SCHEME_CARD_WIDTH = 240;
export const SCHEME_CARD_BASE_HEIGHT = 86;
export const SCHEME_CARD_STAGE_ROW_H = 26;
export const SCHEME_CARD_STAGES_HEADER_H = 28;
export const SCHEME_AREA_HEADER_H = 44;
export const SCHEME_AREA_PAD_X = 24;
export const SCHEME_AREA_PAD_TOP = 16;
export const SCHEME_AREA_PAD_BOTTOM = 24;
export const SCHEME_AREA_MIN_WIDTH = 288;
export const SCHEME_AREA_MIN_HEIGHT = 152;
export const SCHEME_AREA_COLLAPSED_WIDTH = 240;
export const SCHEME_AREA_COLLAPSED_HEIGHT = 56;
/** Зазор выхода карточки целиком за границу области для открепления наружу, px (#1377). */
export const SCHEME_AREA_DETACH_MARGIN = 48;

/** Явное решение о смене папки при завершении перетаскивания (по паузе-задержке, #1377). */
export type CardReparentIntent =
  { kind: 'stay' } | { kind: 'detach' } | { kind: 'enter'; areaId: string };

export interface AreaFitOptions {
  expandedCardIds?: ReadonlySet<string>;
  stageCountByTypeId?: ReadonlyMap<string, number>;
  /** Запретить смену `areaId` (например, для сработавшей карточки в идущем проекте). */
  lockedReparent?: boolean;
  /** Явное намерение репарентинга от контроллера пауз DnD (`undefined` — авто-геометрия). */
  reparentIntent?: CardReparentIntent;
}

/** Расчётная высота карточки работы с учётом раскрытого списка статусов маршрута. */
export function estimateCardHeight(stagesCount: number, stagesExpanded: boolean): number {
  const withToggle =
    stagesCount > 0
      ? SCHEME_CARD_BASE_HEIGHT + SCHEME_CARD_STAGES_HEADER_H
      : SCHEME_CARD_BASE_HEIGHT;
  if (!stagesExpanded || stagesCount === 0) return withToggle;
  return withToggle + stagesCount * SCHEME_CARD_STAGE_ROW_H + 8;
}

/**
 * Вычисляет облегающий контур группы (`width`, `height`) вокруг всех её карточек:
 * как в Dynamo/Revit, группа всегда описывает контур карточек с воздухом и не теснит их.
 */
export function computeAreaEnvelope(params: {
  area: ProjectSchemeArea;
  cards: readonly ProjectSchemeCard[];
  expandedCardIds?: ReadonlySet<string>;
  stageCountByTypeId?: ReadonlyMap<string, number>;
}): { width: number; height: number } {
  const { area, cards, expandedCardIds, stageCountByTypeId } = params;
  if (cards.length === 0) {
    return {
      width: Math.max(area.width ?? SCHEME_AREA_MIN_WIDTH, SCHEME_AREA_MIN_WIDTH),
      height: Math.max(area.height ?? SCHEME_AREA_MIN_HEIGHT, SCHEME_AREA_MIN_HEIGHT),
    };
  }
  let maxRight = 0;
  let maxBottom = 0;
  for (const card of cards) {
    const stagesCount = stageCountByTypeId?.get(card.typeId) ?? 0;
    const expanded = expandedCardIds?.has(card.id) ?? false;
    const h = estimateCardHeight(stagesCount, expanded);
    maxRight = Math.max(maxRight, card.position.x + SCHEME_CARD_WIDTH);
    maxBottom = Math.max(maxBottom, card.position.y + h);
  }
  return {
    width: Math.max(SCHEME_AREA_MIN_WIDTH, Math.round(maxRight + SCHEME_AREA_PAD_X)),
    height: Math.max(SCHEME_AREA_MIN_HEIGHT, Math.round(maxBottom + SCHEME_AREA_PAD_BOTTOM)),
  };
}

/** Вычисляет прямоугольник области (с учётом свёрнутости и её карточек). */
export function areaBounds(
  scheme: ProjectSchemeDocument,
  area: ProjectSchemeArea,
  options?: AreaFitOptions,
  excludeCardId?: string,
): { x: number; y: number; w: number; h: number } {
  if (area.collapsed) {
    return {
      x: area.position.x,
      y: area.position.y,
      w: SCHEME_AREA_COLLAPSED_WIDTH,
      h: SCHEME_AREA_COLLAPSED_HEIGHT,
    };
  }
  const cards = scheme.cards.filter((c) => c.areaId === area.id && c.id !== excludeCardId);
  const env = computeAreaEnvelope({
    area,
    cards,
    expandedCardIds: options?.expandedCardIds,
    stageCountByTypeId: options?.stageCountByTypeId,
  });
  return { x: area.position.x, y: area.position.y, w: env.width, h: env.height };
}

/** Возвращает расчётную высоту конкретной карточки. */
export function cardHeightOf(card: ProjectSchemeCard, options?: AreaFitOptions): number {
  const stagesCount = options?.stageCountByTypeId?.get(card.typeId) ?? 0;
  const expanded = options?.expandedCardIds?.has(card.id) ?? false;
  return estimateCardHeight(stagesCount, expanded);
}

/**
 * Пересчитывает обтекающий контур `areaId` после удаления/ухода одной из карточек:
 * нормализует `minX`/`minY` оставшихся карточек и смещает `area.position`, чтобы
 * папка плотно обжимала только оставшиеся карточки и не «помнила» координаты ушедшей (#1377).
 */
export function fitAreaEnvelope(
  scheme: ProjectSchemeDocument,
  areaId: string,
  options?: AreaFitOptions,
): ProjectSchemeDocument {
  const area = scheme.areas.find((a) => a.id === areaId);
  if (!area) return scheme;
  const remaining = scheme.cards.filter((c) => c.areaId === areaId);
  if (remaining.length === 0) {
    return {
      ...scheme,
      areas: scheme.areas.map((a) =>
        a.id === areaId
          ? { ...a, width: SCHEME_AREA_MIN_WIDTH, height: SCHEME_AREA_MIN_HEIGHT }
          : a,
      ),
    };
  }
  const minX = Math.min(...remaining.map((c) => c.position.x));
  const minY = Math.min(...remaining.map((c) => c.position.y));
  const minTop = SCHEME_AREA_HEADER_H + SCHEME_AREA_PAD_TOP;
  const shiftX = minX - SCHEME_AREA_PAD_X;
  const shiftY = minY - minTop;
  const shiftedCards = remaining.map((c) => ({
    ...c,
    position: { x: Math.round(c.position.x - shiftX), y: Math.round(c.position.y - shiftY) },
  }));
  const shiftedById = new Map(shiftedCards.map((c) => [c.id, c] as const));
  const nextAreaPos = {
    x: Math.round(area.position.x + shiftX),
    y: Math.round(area.position.y + shiftY),
  };
  const env = computeAreaEnvelope({
    area: { ...area, position: nextAreaPos },
    cards: shiftedCards,
    expandedCardIds: options?.expandedCardIds,
    stageCountByTypeId: options?.stageCountByTypeId,
  });
  return {
    ...scheme,
    areas: scheme.areas.map((a) =>
      a.id === areaId ? { ...a, position: nextAreaPos, width: env.width, height: env.height } : a,
    ),
    cards: scheme.cards.map((c) => shiftedById.get(c.id) ?? c),
  };
}

/** Нормализует положение карточки внутри её текущей области `areaId` (Dynamo auto-fit). */
export function fitCardInsideOwnArea(
  scheme: ProjectSchemeDocument,
  cardId: string,
  area: ProjectSchemeArea,
  rounded: { x: number; y: number },
  options?: AreaFitOptions,
): ProjectSchemeDocument {
  const updatedAreaCards = scheme.cards
    .filter((c) => c.areaId === area.id)
    .map((c) => (c.id === cardId ? { ...c, position: rounded } : c));
  const minX = Math.min(...updatedAreaCards.map((c) => c.position.x));
  const minY = Math.min(...updatedAreaCards.map((c) => c.position.y));
  const minTop = SCHEME_AREA_HEADER_H + SCHEME_AREA_PAD_TOP;
  const shiftX = minX - SCHEME_AREA_PAD_X;
  const shiftY = minY - minTop;
  const shiftedCards = updatedAreaCards.map((c) => ({
    ...c,
    position: { x: Math.round(c.position.x - shiftX), y: Math.round(c.position.y - shiftY) },
  }));
  const shiftedById = new Map(shiftedCards.map((c) => [c.id, c] as const));
  const nextAreaPos = {
    x: Math.round(area.position.x + shiftX),
    y: Math.round(area.position.y + shiftY),
  };
  const envelope = computeAreaEnvelope({
    area: { ...area, position: nextAreaPos },
    cards: shiftedCards,
    expandedCardIds: options?.expandedCardIds,
    stageCountByTypeId: options?.stageCountByTypeId,
  });
  return {
    ...scheme,
    areas: scheme.areas.map((a) =>
      a.id === area.id
        ? { ...a, position: nextAreaPos, width: envelope.width, height: envelope.height }
        : a,
    ),
    cards: scheme.cards.map((c) => shiftedById.get(c.id) ?? c),
  };
}

/**
 * Удаляет незащищённые области из схемы: карточки внутри удаляемых областей
 * переносятся на уровень проекта с сохранением абсолютных координат на холсте.
 */
export function deleteSchemeAreas(
  scheme: ProjectSchemeDocument,
  areaIds: ReadonlySet<string>,
  protectedAreaIds?: ReadonlySet<string>,
): ProjectSchemeDocument {
  const removable = new Set([...areaIds].filter((id) => !protectedAreaIds?.has(id)));
  if (removable.size === 0) return scheme;
  const areaById = new Map(scheme.areas.map((a) => [a.id, a] as const));
  return {
    ...scheme,
    areas: scheme.areas.filter((a) => !removable.has(a.id)),
    cards: scheme.cards.map((c) => {
      if (!c.areaId || !removable.has(c.areaId)) return c;
      const area = areaById.get(c.areaId);
      return {
        ...c,
        areaId: null,
        position: area
          ? {
              x: Math.round(area.position.x + c.position.x),
              y: Math.round(area.position.y + c.position.y),
            }
          : c.position,
      };
    }),
    edges: scheme.edges.filter(
      (e) => !(e.source.kind === 'folder_action' && removable.has(e.source.areaId)),
    ),
  };
}

export {
  applyCardPositionWithAreaFit,
  findDropTargetArea,
  findFreeRootCardPosition,
  inspectCardDragState,
  moveCardToArea,
  resolveCardDragDropAreaId,
  type CardDragInspection,
} from './scheme-card-reparent.js';
