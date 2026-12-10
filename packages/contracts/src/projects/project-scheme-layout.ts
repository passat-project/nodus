import { z } from 'zod';

import {
  flowEdgeCurveSchema,
  flowHandleIdSchema,
  flowPointSchema,
} from '../workflows/workflow-document.schemas.js';
import {
  PROJECT_SCHEME_AREA_SIZE,
  PROJECT_SCHEME_LIMITS,
  projectSchemeDocumentSchema,
  schemeElementIdSchema,
  type ProjectSchemeDocument,
} from './project-scheme.schemas.js';

/**
 * Контракты и чистая логика визуальной раскладки схемы проекта (#1376):
 * отделяет оформление холста (позиции/размеры/свёрнутость областей, позиции/порты
 * карточек, геометрию связей) от бизнес-структуры схемы (`areaId`, состав элементов,
 * условия, вехи), чтобы перетаскивание на холсте автосохранялось без публикации
 * и без требования причины изменения (паритет с `PUT /workflows/:id/layout`).
 */

/** Визуальные поля одной области папок на холсте (границы габаритов синхронизированы с `projectSchemeAreaSchema`). */
export const projectSchemeAreaLayoutSchema = z
  .object({
    position: flowPointSchema.optional(),
    width: z
      .number()
      .finite()
      .min(PROJECT_SCHEME_AREA_SIZE.widthMin)
      .max(PROJECT_SCHEME_AREA_SIZE.widthMax)
      .optional(),
    height: z
      .number()
      .finite()
      .min(PROJECT_SCHEME_AREA_SIZE.heightMin)
      .max(PROJECT_SCHEME_AREA_SIZE.heightMax)
      .optional(),
    collapsed: z.boolean().optional(),
  })
  .strict();
export type ProjectSchemeAreaLayout = z.infer<typeof projectSchemeAreaLayoutSchema>;

/** Визуальные поля одной карточки работы на холсте (без бизнес-поля `areaId`). */
export const projectSchemeCardLayoutSchema = z
  .object({
    position: flowPointSchema.optional(),
    portsCollapsed: z.boolean().optional(),
  })
  .strict();
export type ProjectSchemeCardLayout = z.infer<typeof projectSchemeCardLayoutSchema>;

/** Визуальные поля одной связи схемы на холсте (`null` сбрасывает опциональное поле). */
export const projectSchemeEdgeLayoutSchema = z
  .object({
    sourceHandle: flowHandleIdSchema.nullable().optional(),
    targetHandle: flowHandleIdSchema.nullable().optional(),
    labelT: z.number().min(0).max(1).nullable().optional(),
    offset: z.number().int().min(0).max(400).nullable().optional(),
    shift: z.number().int().min(-2000).max(2000).nullable().optional(),
    waypoints: z.array(flowPointSchema).max(20).nullable().optional(),
    curve: flowEdgeCurveSchema.nullable().optional(),
  })
  .strict();
export type ProjectSchemeEdgeLayout = z.infer<typeof projectSchemeEdgeLayoutSchema>;

/** Тело `PUT /projects/types/:id/scheme/layout` и `PUT /projects/:id/scheme/layout`. */
export const projectSchemeLayoutPatchSchema = z
  .object({
    areas: z.record(schemeElementIdSchema, projectSchemeAreaLayoutSchema).default({}),
    cards: z.record(schemeElementIdSchema, projectSchemeCardLayoutSchema).default({}),
    edges: z.record(schemeElementIdSchema, projectSchemeEdgeLayoutSchema).default({}),
  })
  .strict()
  .refine(
    (v) =>
      Object.keys(v.areas).length <= PROJECT_SCHEME_LIMITS.areas &&
      Object.keys(v.cards).length <= PROJECT_SCHEME_LIMITS.cards &&
      Object.keys(v.edges).length <= PROJECT_SCHEME_LIMITS.edges,
    { message: 'scheme layout patch too large' },
  );
export type ProjectSchemeLayoutPatch = z.infer<typeof projectSchemeLayoutPatchSchema>;

/** Ответ сохранения визуальной раскладки схемы проекта. */
export const saveProjectSchemeLayoutResultSchema = z.object({
  scheme: projectSchemeDocumentSchema,
});
export type SaveProjectSchemeLayoutResult = z.infer<typeof saveProjectSchemeLayoutResultSchema>;

/** Каноническая сериализация с сортировкой ключей (защита от перестановки ключей JSONB). */
function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v as Record<string, unknown>)
          .sort()
          .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

/**
 * Канонический отпечаток бизнес-структуры схемы проекта без визуальной раскладки (#1376).
 * Изменение `card.areaId`, состава элементов, условий, режимов, связей или вех меняет
 * отпечаток (`dirty = true`); чистое перемещение/размеры/сворачивание/изломы — нет.
 */
export function projectSchemeStructureKey(scheme: ProjectSchemeDocument): string {
  return canonicalJson({
    areas: scheme.areas.map(({ id, treeNodeId, condition }) => ({ id, treeNodeId, condition })),
    cards: scheme.cards.map(({ position: _p, portsCollapsed: _pc, ...rest }) => {
      void _p;
      void _pc;
      return rest;
    }),
    edges: scheme.edges.map(({ id, mode, source, target, enabled }) => ({
      id,
      mode,
      source,
      target,
      enabled,
    })),
    milestones: scheme.milestones,
  });
}

/**
 * Выделяет визуальный патч раскладки для уже существующих на сервере элементов схемы.
 * Новые элементы, а также карточки со сменённым `areaId` и переподключённые связи
 * пропускаются — их координаты уходят атомарно вместе с сохранением бизнес-структуры.
 */
export function extractProjectSchemeLayoutPatch(
  draft: ProjectSchemeDocument,
  baseline: ProjectSchemeDocument,
): ProjectSchemeLayoutPatch | null {
  const baseAreas = new Map(baseline.areas.map((a) => [a.id, a] as const));
  const baseCards = new Map(baseline.cards.map((c) => [c.id, c] as const));
  const baseEdges = new Map(baseline.edges.map((e) => [e.id, e] as const));

  const areas: Record<string, ProjectSchemeAreaLayout> = {};
  for (const area of draft.areas) {
    const base = baseAreas.get(area.id);
    if (!base) continue;
    const patch: ProjectSchemeAreaLayout = {};
    if (area.position.x !== base.position.x || area.position.y !== base.position.y) {
      patch.position = area.position;
    }
    if (area.width !== base.width) patch.width = area.width;
    if (area.height !== base.height) patch.height = area.height;
    if (area.collapsed !== base.collapsed) patch.collapsed = area.collapsed;
    if (Object.keys(patch).length > 0) areas[area.id] = patch;
  }

  const cards: Record<string, ProjectSchemeCardLayout> = {};
  for (const card of draft.cards) {
    const base = baseCards.get(card.id);
    // Карточка с новым `areaId` сменила систему координат (локальные ↔ абсолютные):
    // её позиция должна сохраняться вместе со сменой `areaId`, а не отдельным layout-патчем.
    if (!base || card.areaId !== base.areaId) continue;
    const patch: ProjectSchemeCardLayout = {};
    if (card.position.x !== base.position.x || card.position.y !== base.position.y) {
      patch.position = card.position;
    }
    if (card.portsCollapsed !== base.portsCollapsed) patch.portsCollapsed = card.portsCollapsed;
    if (Object.keys(patch).length > 0) cards[card.id] = patch;
  }

  const edges: Record<string, ProjectSchemeEdgeLayout> = {};
  for (const edge of draft.edges) {
    const base = baseEdges.get(edge.id);
    if (
      !base ||
      canonicalJson(edge.source) !== canonicalJson(base.source) ||
      canonicalJson(edge.target) !== canonicalJson(base.target)
    ) {
      continue;
    }
    const patch: ProjectSchemeEdgeLayout = {};
    if ((edge.sourceHandle ?? null) !== (base.sourceHandle ?? null)) {
      patch.sourceHandle = edge.sourceHandle ?? null;
    }
    if ((edge.targetHandle ?? null) !== (base.targetHandle ?? null)) {
      patch.targetHandle = edge.targetHandle ?? null;
    }
    if ((edge.labelT ?? null) !== (base.labelT ?? null)) patch.labelT = edge.labelT ?? null;
    if ((edge.offset ?? null) !== (base.offset ?? null)) patch.offset = edge.offset ?? null;
    if ((edge.shift ?? null) !== (base.shift ?? null)) patch.shift = edge.shift ?? null;
    if (canonicalJson(edge.waypoints ?? null) !== canonicalJson(base.waypoints ?? null)) {
      patch.waypoints = edge.waypoints ?? null;
    }
    if ((edge.curve ?? null) !== (base.curve ?? null)) patch.curve = edge.curve ?? null;
    if (Object.keys(patch).length > 0) edges[edge.id] = patch;
  }

  if (
    Object.keys(areas).length === 0 &&
    Object.keys(cards).length === 0 &&
    Object.keys(edges).length === 0
  ) {
    return null;
  }
  return { areas, cards, edges };
}

/**
 * Применяет визуальный патч раскладки к сохранённой схеме (на сервере и клиенте):
 * обновляет только визуальные поля существующих ID, не затрагивая ни одного бизнес-поля.
 */
export function mergeProjectSchemeLayout(
  current: ProjectSchemeDocument,
  patch: ProjectSchemeLayoutPatch,
): ProjectSchemeDocument {
  const areas = current.areas.map((area) => {
    const p = patch.areas[area.id];
    if (!p) return area;
    return {
      ...area,
      ...(p.position !== undefined ? { position: p.position } : {}),
      ...(p.width !== undefined ? { width: p.width } : {}),
      ...(p.height !== undefined ? { height: p.height } : {}),
      ...(p.collapsed !== undefined ? { collapsed: p.collapsed } : {}),
    };
  });

  const cards = current.cards.map((card) => {
    const p = patch.cards[card.id];
    if (!p) return card;
    return {
      ...card,
      ...(p.position !== undefined ? { position: p.position } : {}),
      ...(p.portsCollapsed !== undefined ? { portsCollapsed: p.portsCollapsed } : {}),
    };
  });

  const edges = current.edges.map((edge) => {
    const p = patch.edges[edge.id];
    if (!p) return edge;
    const next = { ...edge };
    if (p.sourceHandle !== undefined) {
      if (p.sourceHandle === null) delete next.sourceHandle;
      else next.sourceHandle = p.sourceHandle;
    }
    if (p.targetHandle !== undefined) {
      if (p.targetHandle === null) delete next.targetHandle;
      else next.targetHandle = p.targetHandle;
    }
    if (p.labelT !== undefined) {
      if (p.labelT === null) delete next.labelT;
      else next.labelT = p.labelT;
    }
    if (p.offset !== undefined) {
      if (p.offset === null) delete next.offset;
      else next.offset = p.offset;
    }
    if (p.shift !== undefined) {
      if (p.shift === null) delete next.shift;
      else next.shift = p.shift;
    }
    if (p.waypoints !== undefined) {
      if (p.waypoints === null || p.waypoints.length === 0) delete next.waypoints;
      else next.waypoints = p.waypoints;
    }
    if (p.curve !== undefined) {
      if (p.curve === null || p.curve === 'orthogonal') delete next.curve;
      else next.curve = p.curve;
    }
    return next;
  });

  return { ...current, areas, cards, edges };
}
